import { useState } from "react";
import type { Delivery, Policy, Probe, Settings } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api, isDemo } from "../api.js";
import { Link } from "../router.js";
import { act, ago, Dot, Empty, Field, Loading, toast, useData, useSubmit } from "../ui.js";

const TABS = [
  ["general", "General"],
  ["discovery", "Discovery"],
  ["probes", "Probes"],
  ["deliveries", "Delivery log"],
  ["account", "Your account"],
] as const;

export function SettingsPage({ ctx, tab }: { ctx: Ctx; tab: string }) {
  return (
    <>
      <div className="page-head">
        <h1>Settings</h1>
      </div>
      <div className="tabs">
        {TABS.map(([k, label]) => (
          <Link key={k} to={`/settings/${k}`} className={tab === k ? "on" : ""}>
            {label}
          </Link>
        ))}
      </div>
      {tab === "general" && <General ctx={ctx} />}
      {tab === "discovery" && <Discovery ctx={ctx} />}
      {tab === "probes" && <Probes ctx={ctx} />}
      {tab === "deliveries" && <Deliveries />}
      {tab === "account" && <Account />}
    </>
  );
}

function General({ ctx }: { ctx: Ctx }) {
  const { data, error } = useData(async () => {
    const [settings, policies, about] = await Promise.all([
      api.get<Settings>("/api/settings"),
      api.get<Policy[]>("/api/policies"),
      api.get<Record<string, unknown>>("/api/about"),
    ]);
    return { settings, policies, about };
  }, []);
  const [s, setS] = useState<Settings | null>(null);
  const sub = useSubmit();
  if (!data) return <Loading error={error} />;
  const v = s ?? data.settings;
  const set = (p: Partial<Settings>) => setS({ ...v, ...p });
  const admin = ctx.can("admin");
  return (
    <div className="grid side">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void sub.run(() => api.put("/api/settings", v)).then((r) => r && toast("Saved"));
        }}
      >
        {sub.general && <div className="form-error">{sub.general}</div>}
        <Field label="Name" hint="Shown in the sidebar, the tab and alerts.">
          <input value={v.name} onChange={(e) => set({ name: e.target.value })} disabled={!admin} />
        </Field>
        <Field label="Default escalation policy" hint="For monitors without one of their own.">
          <select
            value={v.defaultPolicyId ?? ""}
            onChange={(e) => set({ defaultPolicyId: e.target.value || null })}
            disabled={!admin}
          >
            <option value="">None</option>
            {data.policies.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="row">
          <Field label="Keep raw check results" hint="Hourly summaries are kept 400 days for reports.">
            <select
              value={v.retentionDays}
              onChange={(e) => set({ retentionDays: Number(e.target.value) })}
              disabled={!admin}
            >
              {[7, 14, 30, 60, 90].map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Flapping after"
            hint="Status changes within 30 minutes. A flapping monitor stays in one incident."
          >
            <select
              value={v.flapThreshold}
              onChange={(e) => set({ flapThreshold: Number(e.target.value) })}
              disabled={!admin}
            >
              {[4, 6, 8, 10].map((d) => (
                <option key={d} value={d}>
                  {d} changes
                </option>
              ))}
            </select>
          </Field>
        </div>
        {admin && <button className="btn primary">Save</button>}
      </form>
      <div className="card">
        <h2>About</h2>
        <dl className="kv">
          {Object.entries(data.about)
            .filter(([, x]) => typeof x !== "object")
            .map(([k, x]) => (
              <div key={k} style={{ display: "contents" }}>
                <dt>{k}</dt>
                <dd>{String(x)}</dd>
              </div>
            ))}
        </dl>
      </div>
    </div>
  );
}

interface Discovered {
  available: boolean;
  proposals: {
    ref: string;
    system: string;
    name: string;
    type: string;
    target: string;
    group?: string;
    dependsOnRefs: string[];
    monitorId: string | null;
  }[];
  gone?: { id: string; name: string }[];
}

function Discovery({ ctx }: { ctx: Ctx }) {
  const { data, error, reload } = useData(() => api.get<Discovered>("/api/discovery"), []);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  if (!ctx.can("admin")) return <p className="muted">Only an administrator can add monitors.</p>;
  if (!data) return <Loading error={error} />;
  if (!data.available)
    return (
      <div className="card">
        <Empty title="Nothing to discover from">
          <p>
            Connect Watchkeeper to Atrium. When a system there offers inventory.services@1 (archlens does),
            its services show up here, with their dependencies, ready to watch.
          </p>
        </Empty>
      </div>
    );
  const fresh = data.proposals.filter((p) => !p.monitorId);
  return (
    <div className="card" style={{ padding: 0 }}>
      <div className="toolbar" style={{ padding: "14px 16px 0" }}>
        <h2 style={{ margin: 0 }}>Services found</h2>
        <span className="faint small">
          {fresh.length} not watched yet, of {data.proposals.length}
        </span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          <button className="btn small" onClick={() => setPicked(new Set(fresh.map((p) => p.ref)))}>
            Pick all new
          </button>
          <button
            className="btn small primary"
            disabled={!picked.size}
            onClick={() =>
              void act(() =>
                api.post<{ created: number }>("/api/discovery/accept", { refs: [...picked] }),
              ).then((r) => {
                if (r) toast(`${r.created} monitor${r.created === 1 ? "" : "s"} added`);
                setPicked(new Set());
                void reload();
              })
            }
          >
            Watch {picked.size || ""} selected
          </button>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th />
            <th>Service</th>
            <th>Check</th>
            <th className="hide-sm">Depends on</th>
          </tr>
        </thead>
        <tbody>
          {data.proposals.map((p) => (
            <tr key={p.ref}>
              <td style={{ width: 30 }}>
                {p.monitorId ? (
                  <Dot status="up" title="Watched" />
                ) : (
                  <input
                    type="checkbox"
                    checked={picked.has(p.ref)}
                    onChange={(e) =>
                      setPicked((s) =>
                        e.target.checked
                          ? new Set([...s, p.ref])
                          : new Set([...s].filter((x) => x !== p.ref)),
                      )
                    }
                    aria-label={`Watch ${p.name}`}
                  />
                )}
              </td>
              <td>
                {p.monitorId ? (
                  <Link to={`/monitors/${p.monitorId}`}>{p.name}</Link>
                ) : (
                  <strong>{p.name}</strong>
                )}
                <div className="small faint">
                  {p.system}
                  {p.group ? ` · ${p.group}` : ""}
                </div>
              </td>
              <td className="small mono">
                {p.type} {p.target}
              </td>
              <td className="small hide-sm">
                {p.dependsOnRefs.map((r) => data.proposals.find((x) => x.ref === r)?.name ?? r).join(", ") ||
                  "–"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!!data.gone?.length && (
        <div className="callout info" style={{ margin: 16 }}>
          No longer in the inventory: {data.gone.map((g) => g.name).join(", ")}. Delete their monitors if they
          are retired.
        </div>
      )}
    </div>
  );
}

function Probes({ ctx }: { ctx: Ctx }) {
  const { data, error, reload } = useData(() => api.get<Probe[]>("/api/probes"), []);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const sub = useSubmit();
  if (!ctx.can("admin")) return <p className="muted">Only an administrator can manage probes.</p>;
  if (!data) return <Loading error={error} />;
  const url = isDemo ? "https://watchkeeper.example.com" : window.location.origin;
  return (
    <div className="grid side">
      <div className="card" style={{ padding: 0 }}>
        <h2 style={{ padding: "14px 16px 0" }}>Probes</h2>
        <p className="muted small" style={{ padding: "0 16px" }}>
          A probe checks from somewhere else: another region, or inside a private network. With two or more
          locations on a monitor, a majority must agree before it is down, so one bad network path doesn't
          page anyone.
        </p>
        {data.length ? (
          <table>
            <tbody>
              {data.map((p) => {
                const live = p.lastSeenAt && Date.now() - Date.parse(p.lastSeenAt) < 120_000;
                return (
                  <tr key={p.id}>
                    <td>
                      <Dot status={live ? "up" : p.lastSeenAt ? "down" : "pending"} />{" "}
                      <strong>{p.name}</strong>
                      <div className="small faint">
                        {p.location} · {p.lastSeenAt ? `seen ${ago(p.lastSeenAt)}` : "never connected"}
                        {p.version ? ` · ${p.version}` : ""}
                      </div>
                    </td>
                    <td className="num">
                      <button
                        className="btn small danger"
                        onClick={() =>
                          confirm(`Delete ${p.name}?`) &&
                          void act(() => api.del(`/api/probes/${p.id}`), "Deleted").then(reload)
                        }
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <Empty title="No probes">Only this server checks.</Empty>
        )}
      </div>
      <div className="card">
        <h2>Add a probe</h2>
        {token ? (
          <>
            <p className="small">Run this where the probe should check from. The token is shown once.</p>
            <pre
              className="small"
              style={{ whiteSpace: "pre-wrap", background: "#f3f6f8", padding: 10, borderRadius: 8 }}
            >{`docker run -d --restart unless-stopped \\
  -e WATCHKEEPER_URL=${url} \\
  -e WATCHKEEPER_PROBE_TOKEN=${token} \\
  ghcr.io/wufferman/watchkeeper probe`}</pre>
            <button className="btn small" onClick={() => setToken(null)}>
              Done
            </button>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sub
                .run(() => api.post<{ token: string }>("/api/probes", { name, location }))
                .then((r) => {
                  if (!r) return;
                  setToken(r.token);
                  setName("");
                  setLocation("");
                  void reload();
                });
            }}
          >
            {sub.general && <div className="form-error">{sub.general}</div>}
            <Field label="Name">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                placeholder="Frankfurt"
              />
            </Field>
            <Field label="Location" hint="Shown with its results.">
              <input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                required
                placeholder="eu-central"
              />
            </Field>
            <button className="btn primary" disabled={sub.busy}>
              Create
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function Deliveries() {
  const { data, error } = useData(() => api.quiet<Delivery[]>("/api/deliveries?limit=100"), [], 15_000);
  if (!data) return <Loading error={error} />;
  return (
    <div className="card" style={{ padding: 0 }}>
      <p className="muted small" style={{ padding: "14px 16px 0" }}>
        Every alert, page and status update sent, and whether it got there.
      </p>
      {data.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>To</th>
                <th>What</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.id}>
                  <td className="nowrap faint small">{ago(d.at)}</td>
                  <td className="small">
                    <strong>{d.channel}</strong>
                    <div className="faint ellipsis" style={{ maxWidth: 220 }}>
                      {d.to}
                    </div>
                  </td>
                  <td className="small">
                    {d.incidentId ? <Link to={`/incidents/${d.incidentId}`}>{d.subject}</Link> : d.subject}
                  </td>
                  <td className="small">
                    {d.ok ? (
                      <span className="pill up">Sent</span>
                    ) : (
                      <span className="pill down" title={d.error ?? ""}>
                        Failed: {d.error}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty title="Nothing sent yet" />
      )}
    </div>
  );
}

function Account() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const sub = useSubmit();
  if (isDemo)
    return <p className="muted">In the demo you are signed in as the administrator, without a password.</p>;
  return (
    <form
      className="card"
      style={{ maxWidth: 460 }}
      onSubmit={(e) => {
        e.preventDefault();
        void sub
          .run(() => api.post("/api/me/password", { current, password: next }))
          .then((r) => {
            if (r === undefined) return;
            toast("Password changed");
            setCurrent("");
            setNext("");
          });
      }}
    >
      <h2>Change your password</h2>
      {sub.general && <div className="form-error">{sub.general}</div>}
      <Field label="Current password">
        <input
          type="password"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          autoComplete="current-password"
        />
      </Field>
      <Field label="New password" hint="At least 10 characters.">
        <input
          type="password"
          value={next}
          onChange={(e) => setNext(e.target.value)}
          autoComplete="new-password"
          required
          minLength={10}
        />
      </Field>
      <button className="btn primary" disabled={sub.busy}>
        Change it
      </button>
    </form>
  );
}
