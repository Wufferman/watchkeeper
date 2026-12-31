import { useEffect, useState } from "react";
import { DNS_RECORD_TYPES, MONITOR_TYPE_LABELS, MONITOR_TYPES } from "@watchkeeper/core/constants";
import type { Monitor, MonitorType, Policy, Probe } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { Link, navigate } from "../router.js";
import type { MonitorRow } from "../types.js";
import { Field, Loading, toast, useSubmit } from "../ui.js";

const PLACEHOLDER: Record<MonitorType, string> = {
  http: "https://example.com/health",
  tcp: "db.internal:5432",
  dns: "example.com",
  ping: "router.internal",
  heartbeat: "",
};
const HINT: Record<MonitorType, string> = {
  http: "Watchkeeper requests this address and checks the status code, and optionally the body.",
  tcp: "Watchkeeper opens a connection to this port: a database, a mail server, anything that listens.",
  dns: "Watchkeeper resolves this name and can require an answer.",
  ping: "Watchkeeper sends ICMP echo requests.",
  heartbeat:
    "The job calls a URL Watchkeeper gives you. If it stops calling, the monitor is down: backups, cron jobs, queues.",
};
const INTERVALS = [30, 60, 120, 300, 600, 1800, 3600, 86400];
const label = (s: number) =>
  s < 60
    ? `${s} seconds`
    : s < 3600
      ? `${s / 60} minute${s === 60 ? "" : "s"}`
      : s < 86400
        ? `${s / 3600} hour${s === 3600 ? "" : "s"}`
        : "1 day";

type Form = {
  name: string;
  type: MonitorType;
  target: string;
  intervalSeconds: number;
  timeoutSeconds: number;
  confirmations: number;
  degradedMs: number;
  graceSeconds: number;
  group: string;
  tags: string;
  dependsOn: string[];
  policyId: string;
  locations: string[];
  sloTarget: number;
  method: "GET" | "HEAD" | "POST";
  expectStatus: string;
  keyword: string;
  keywordAbsent: string;
  health: boolean;
  followRedirects: boolean;
  certificateDays: number;
  headers: string;
  body: string;
  recordType: (typeof DNS_RECORD_TYPES)[number];
  expected: string;
};

const blank: Form = {
  name: "",
  type: "http",
  target: "",
  intervalSeconds: 60,
  timeoutSeconds: 10,
  confirmations: 3,
  degradedMs: 0,
  graceSeconds: 300,
  group: "",
  tags: "",
  dependsOn: [],
  policyId: "",
  locations: ["local"],
  sloTarget: 99.9,
  method: "GET",
  expectStatus: "200-399",
  keyword: "",
  keywordAbsent: "",
  health: false,
  followRedirects: true,
  certificateDays: 14,
  headers: "",
  body: "",
  recordType: "A",
  expected: "",
};

const fromMonitor = (m: Monitor): Form => ({
  ...blank,
  name: m.name,
  type: m.type,
  target: m.target,
  intervalSeconds: m.intervalSeconds,
  timeoutSeconds: m.timeoutSeconds,
  confirmations: m.confirmations,
  degradedMs: m.degradedMs,
  graceSeconds: m.graceSeconds,
  group: m.group ?? "",
  tags: m.tags.join(", "),
  dependsOn: m.dependsOn,
  policyId: m.policyId ?? "",
  locations: m.locations,
  sloTarget: m.sloTarget,
  method: m.http?.method ?? "GET",
  expectStatus: m.http?.expectStatus ?? "200-399",
  keyword: m.http?.keyword ?? "",
  keywordAbsent: m.http?.keywordAbsent ?? "",
  health: m.http?.health ?? false,
  followRedirects: m.http?.followRedirects ?? true,
  certificateDays: m.http?.certificateDays ?? 14,
  headers: Object.entries(m.http?.headers ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n"),
  body: m.http?.body ?? "",
  recordType: m.dns?.recordType ?? "A",
  expected: m.dns?.expected ?? "",
});

function toInput(f: Form, paused: boolean) {
  const headers = Object.fromEntries(
    f.headers
      .split("\n")
      .map((l) => l.match(/^\s*([^:]+):\s*(.*)$/))
      .filter((m): m is RegExpMatchArray => !!m)
      .map((m) => [m[1]!.trim(), m[2]!.trim()]),
  );
  return {
    name: f.name,
    type: f.type,
    target: f.type === "heartbeat" ? "" : f.target,
    intervalSeconds: f.intervalSeconds,
    timeoutSeconds: Math.min(f.timeoutSeconds, f.intervalSeconds - 1),
    confirmations: f.confirmations,
    degradedMs: f.degradedMs,
    graceSeconds: f.graceSeconds,
    group: f.group.trim() || undefined,
    tags: f.tags
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
    dependsOn: f.dependsOn,
    policyId: f.policyId || undefined,
    locations: f.locations.length ? f.locations : ["local"],
    sloTarget: f.sloTarget,
    paused,
    http:
      f.type === "http"
        ? {
            method: f.method,
            expectStatus: f.expectStatus,
            keyword: f.keyword || undefined,
            keywordAbsent: f.keywordAbsent || undefined,
            health: f.health,
            followRedirects: f.followRedirects,
            certificateDays: f.certificateDays,
            headers,
            body: f.method === "POST" && f.body ? f.body : undefined,
          }
        : undefined,
    dns: f.type === "dns" ? { recordType: f.recordType, expected: f.expected || undefined } : undefined,
  };
}

export function MonitorForm({ ctx, id }: { ctx: Ctx; id?: string }) {
  // "Duplicate" in a monitor's menu opens this form filled in from that monitor (?from=its id).
  const from = id ? null : new URLSearchParams(location.search).get("from");
  const [f, setF] = useState<Form | null>(id || from ? null : blank);
  const [paused, setPaused] = useState(false);
  const [others, setOthers] = useState<MonitorRow[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [probes, setProbes] = useState<Probe[]>([]);
  const [more, setMore] = useState(false);
  const s = useSubmit();

  useEffect(() => {
    void api.get<MonitorRow[]>("/api/monitors").then((l) => setOthers(l.filter((m) => m.id !== id)));
    void api.get<Policy[]>("/api/policies").then(setPolicies);
    void api
      .get<Probe[]>("/api/probes")
      .then(setProbes)
      .catch(() => {});
    if (id)
      void api.get<{ monitor: Monitor }>(`/api/monitors/${id}?range=1h`).then((d) => {
        setF(fromMonitor(d.monitor));
        setPaused(d.monitor.paused);
      });
    else if (from)
      void api.get<{ monitor: Monitor }>(`/api/monitors/${from}?range=1h`).then(
        (d) => setF({ ...fromMonitor(d.monitor), name: `${d.monitor.name} (copy)` }),
        () => setF(blank),
      );
  }, [id, from]);

  if (!ctx.can("admin")) return <div className="form-error">Only an administrator can change monitors.</div>;
  if (!f) return <Loading />;
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF({ ...f, [k]: v });
  const groups = [...new Set(others.map((m) => m.group).filter((g): g is string => !!g))];

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = toInput(f, paused);
    const m = await s.run(() =>
      id ? api.put<Monitor>(`/api/monitors/${id}`, body) : api.post<Monitor>("/api/monitors", body),
    );
    if (m) {
      toast(id ? "Saved" : `${m.name} is being watched`);
      navigate(`/monitors/${m.id}`);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} style={{ maxWidth: 760 }}>
      <div className="crumbs">
        <Link to="/">Overview</Link>
      </div>
      <div className="page-head">
        <h1>{id ? `Edit ${f.name}` : "Add a monitor"}</h1>
      </div>
      {s.general && <div className="form-error">{s.general}</div>}

      <div className="card">
        <Field label="What to watch">
          <div className="choices" role="radiogroup">
            {MONITOR_TYPES.map((t) => (
              <button
                type="button"
                key={t}
                className={f.type === t ? "on" : ""}
                onClick={() =>
                  setF({
                    ...f,
                    type: t,
                    graceSeconds: t === "heartbeat" ? 300 : f.graceSeconds,
                    intervalSeconds: t === "heartbeat" && f.intervalSeconds < 300 ? 3600 : f.intervalSeconds,
                  })
                }
                role="radio"
                aria-checked={f.type === t}
              >
                {MONITOR_TYPE_LABELS[t]}
              </button>
            ))}
          </div>
          <small>{HINT[f.type]}</small>
        </Field>
        {f.type !== "heartbeat" && (
          <Field
            label={f.type === "http" ? "URL" : f.type === "tcp" ? "Host and port" : "Host name"}
            error={s.field("target")}
          >
            <input
              value={f.target}
              onChange={(e) => {
                const target = e.target.value;
                // Suggest a name from the target while the name is untouched.
                const auto = !f.name || f.name === guessName(f.target);
                setF({ ...f, target, name: auto ? guessName(target) : f.name });
              }}
              placeholder={PLACEHOLDER[f.type]}
              required
              autoFocus={!id}
            />
          </Field>
        )}
        <div className="row">
          <Field label="Name" error={s.field("name")}>
            <input
              value={f.name}
              onChange={(e) => set("name", e.target.value)}
              required
              placeholder="Customer API"
            />
          </Field>
          <Field label="Group" hint="Monitors are grouped by this on the overview.">
            <input
              value={f.group}
              onChange={(e) => set("group", e.target.value)}
              list="groups"
              placeholder="Production"
            />
            <datalist id="groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
        </div>
        <div className="row">
          <Field label={f.type === "heartbeat" ? "Expected every" : "Check every"}>
            <select
              value={f.intervalSeconds}
              onChange={(e) => set("intervalSeconds", Number(e.target.value))}
            >
              {INTERVALS.filter((s) => f.type === "heartbeat" || s <= 3600).map((s) => (
                <option key={s} value={s}>
                  {label(s)}
                </option>
              ))}
            </select>
          </Field>
          {f.type === "heartbeat" ? (
            <Field label="Grace period" hint="How late a heartbeat may be." error={s.field("graceSeconds")}>
              <select value={f.graceSeconds} onChange={(e) => set("graceSeconds", Number(e.target.value))}>
                {[60, 300, 900, 1800, 3600, 7200].map((s) => (
                  <option key={s} value={s}>
                    {label(s)}
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="Down after" hint="Failed checks in a row, so one blip doesn't wake anyone.">
              <select value={f.confirmations} onChange={(e) => set("confirmations", Number(e.target.value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} failed check{n === 1 ? "" : "s"}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>
      </div>

      {f.type === "http" && (
        <div className="card">
          <h2>HTTP</h2>
          <div className="row">
            <Field label="Expected status" hint="Such as 200-299 or 200,301." error={s.field("http")}>
              <input value={f.expectStatus} onChange={(e) => set("expectStatus", e.target.value)} />
            </Field>
            <Field label="Body must contain" hint="Optional text, such as a version or OK.">
              <input value={f.keyword} onChange={(e) => set("keyword", e.target.value)} />
            </Field>
          </div>
          <label className="check">
            <input type="checkbox" checked={f.health} onChange={(e) => set("health", e.target.checked)} />
            <span>
              Read the body as a health report{" "}
              <span className="faint small">(Atrium's health@1: "degraded" and "down" count)</span>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={f.certificateDays > 0}
              onChange={(e) => set("certificateDays", e.target.checked ? 14 : 0)}
            />
            <span>Warn 14 days before the TLS certificate expires</span>
          </label>
        </div>
      )}
      {f.type === "dns" && (
        <div className="card">
          <h2>DNS</h2>
          <div className="row">
            <Field label="Record type">
              <select
                value={f.recordType}
                onChange={(e) => set("recordType", e.target.value as Form["recordType"])}
              >
                {DNS_RECORD_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Expected answer" hint="Empty: any answer is up.">
              <input
                value={f.expected}
                onChange={(e) => set("expected", e.target.value)}
                placeholder="203.0.113.10"
              />
            </Field>
          </div>
        </div>
      )}

      <div className="card">
        <button type="button" className="link" onClick={() => setMore(!more)} aria-expanded={more}>
          {more ? "Hide" : "Show"} more options: dependencies, escalation, locations, availability goal
        </button>
        {more && (
          <div style={{ marginTop: 14 }}>
            <Field
              label="Depends on"
              hint="While one of these is down, this monitor joins its incident instead of alerting again."
            >
              <select
                multiple
                value={f.dependsOn}
                onChange={(e) =>
                  set(
                    "dependsOn",
                    [...e.target.selectedOptions].map((o) => o.value),
                  )
                }
                style={{ minHeight: 100 }}
              >
                {others.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.group ? `${m.group} / ` : ""}
                    {m.name}
                  </option>
                ))}
              </select>
            </Field>
            <div className="row">
              <Field label="Escalation policy">
                <select value={f.policyId} onChange={(e) => set("policyId", e.target.value)}>
                  <option value="">The default policy</option>
                  {policies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label="Availability goal (SLO)"
                hint="How much downtime is allowed; shown on the monitor and in reports."
              >
                <select value={f.sloTarget} onChange={(e) => set("sloTarget", Number(e.target.value))}>
                  {[99, 99.5, 99.9, 99.95, 99.99].map((t) => (
                    <option key={t} value={t}>
                      {t}%
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {f.type !== "heartbeat" && (
              <>
                <Field
                  label="Check from"
                  hint="With more than one location, a majority must agree before it is down."
                >
                  <div className="choices">
                    {[
                      { id: "local", name: "This server" },
                      ...probes.map((p) => ({ id: p.id, name: `${p.name} (${p.location})` })),
                    ].map((l) => (
                      <button
                        type="button"
                        key={l.id}
                        className={f.locations.includes(l.id) ? "on" : ""}
                        onClick={() =>
                          set(
                            "locations",
                            f.locations.includes(l.id)
                              ? f.locations.filter((x) => x !== l.id)
                              : [...f.locations, l.id],
                          )
                        }
                      >
                        {l.name}
                      </button>
                    ))}
                  </div>
                </Field>
                <div className="row">
                  <Field label="Timeout (seconds)" error={s.field("timeoutSeconds")}>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={f.timeoutSeconds}
                      onChange={(e) => set("timeoutSeconds", Number(e.target.value))}
                    />
                  </Field>
                  <Field label="Degraded when slower than (ms)" hint="0: never.">
                    <input
                      type="number"
                      min={0}
                      step={100}
                      value={f.degradedMs}
                      onChange={(e) => set("degradedMs", Number(e.target.value))}
                    />
                  </Field>
                </div>
              </>
            )}
            {f.type === "http" && (
              <>
                <div className="row">
                  <Field label="Method">
                    <select
                      value={f.method}
                      onChange={(e) => set("method", e.target.value as Form["method"])}
                    >
                      <option>GET</option>
                      <option>HEAD</option>
                      <option>POST</option>
                    </select>
                  </Field>
                  <Field label="Body must not contain">
                    <input
                      value={f.keywordAbsent}
                      onChange={(e) => set("keywordAbsent", e.target.value)}
                      placeholder="error"
                    />
                  </Field>
                </div>
                <Field label="Headers" hint="One per line: Name: value">
                  <textarea
                    value={f.headers}
                    onChange={(e) => set("headers", e.target.value)}
                    placeholder="Authorization: Bearer …"
                    style={{ minHeight: 60 }}
                  />
                </Field>
                {f.method === "POST" && (
                  <Field label="Request body">
                    <textarea value={f.body} onChange={(e) => set("body", e.target.value)} />
                  </Field>
                )}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={f.followRedirects}
                    onChange={(e) => set("followRedirects", e.target.checked)}
                  />
                  <span>Follow redirects</span>
                </label>
              </>
            )}
            <Field label="Tags" hint="Comma separated.">
              <input
                value={f.tags}
                onChange={(e) => set("tags", e.target.value)}
                placeholder="customer-facing, eu"
              />
            </Field>
          </div>
        )}
      </div>

      <div className="card" style={{ display: "flex", gap: 8 }}>
        <button className="btn primary" disabled={s.busy}>
          {id ? "Save" : "Start watching"}
        </button>
        <Link to={id ? `/monitors/${id}` : "/"} className="btn">
          Cancel
        </Link>
      </div>
    </form>
  );
}

function guessName(target: string) {
  try {
    const u = new URL(target);
    return u.hostname + (u.pathname !== "/" ? u.pathname : "");
  } catch {
    return target.split(":")[0] ?? "";
  }
}
