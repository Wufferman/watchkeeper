import { useState } from "react";
import {
  DEFAULT_BRANDING,
  MAX_LOGO_BYTES,
  type Branding,
  type BrandingView,
} from "@watchkeeper/core/constants";
import { accentVars, setBranding, useBranding } from "../brand.js";
import type { Delivery, Policy, Probe, Settings } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api, isDemo } from "../api.js";
import { confirmDelete } from "../actions.js";
import { copy, menuFor, More, type Items } from "../menu.js";
import { Link, navigate } from "../router.js";
import { act, ago, Dot, Empty, Field, Loading, toast, useData, useSubmit } from "../ui.js";

const TABS = [
  ["general", "General"],
  ["branding", "Branding"],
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
      {tab === "branding" && <BrandingTab ctx={ctx} />}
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
  const toggle = (ref: string) =>
    setPicked((s) => (s.has(ref) ? new Set([...s].filter((x) => x !== ref)) : new Set([...s, ref])));
  const accept = (refs: string[]) =>
    act(() => api.post<{ created: number }>("/api/discovery/accept", { refs })).then((r) => {
      if (r) toast(`${r.created} monitor${r.created === 1 ? "" : "s"} added`);
      setPicked(new Set());
      void reload();
    });
  return (
    <div className="card flush">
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
            onClick={() => void accept([...picked])}
          >
            Watch {picked.size || ""} selected
          </button>
        </div>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th />
              <th>Service</th>
              <th className="hide-sm">Check</th>
              <th className="hide-sm">Depends on</th>
            </tr>
          </thead>
          <tbody>
            {data.proposals.map((p) => (
              <tr
                key={p.ref}
                className={p.monitorId ? "click" : undefined}
                onClick={(e) => {
                  // A click anywhere on a new service's row picks it; a watched one opens its monitor.
                  if ((e.target as HTMLElement).closest("a, input, button")) return;
                  if (p.monitorId) navigate(`/monitors/${p.monitorId}`);
                  else toggle(p.ref);
                }}
                style={p.monitorId ? undefined : { cursor: "pointer" }}
                {...menuFor(
                  () => [
                    p.monitorId && {
                      label: "Open its monitor",
                      icon: "open",
                      to: `/monitors/${p.monitorId}`,
                    },
                    !p.monitorId && {
                      label: "Watch it now",
                      icon: "eye",
                      onSelect: () => void accept([p.ref]),
                    },
                    !p.monitorId && {
                      label: picked.has(p.ref) ? "Unpick" : "Pick",
                      icon: "check",
                      onSelect: () => toggle(p.ref),
                    },
                    "-",
                    {
                      label: "Copy the target",
                      icon: "copy",
                      onSelect: () => void copy(p.target, "Target copied"),
                    },
                  ],
                  p.name,
                )}
              >
                <td style={{ width: 30 }}>
                  {p.monitorId ? (
                    <Dot status="up" title="Watched" />
                  ) : (
                    <input
                      type="checkbox"
                      checked={picked.has(p.ref)}
                      onChange={() => toggle(p.ref)}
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
                  <div className="small faint mono show-sm" style={{ overflowWrap: "anywhere" }}>
                    {p.type} {p.target}
                  </div>
                </td>
                <td className="small mono hide-sm" style={{ overflowWrap: "anywhere" }}>
                  {p.type} {p.target}
                </td>
                <td className="small hide-sm">
                  {p.dependsOnRefs
                    .map((r) => data.proposals.find((x) => x.ref === r)?.name ?? r)
                    .join(", ") || "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
      <div className="card flush">
        <h2>Probes</h2>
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
                const menu = (): Items => [
                  {
                    label: "Copy its location",
                    icon: "copy",
                    onSelect: () => void copy(p.location, "Location copied"),
                  },
                  "-",
                  {
                    label: "Delete",
                    icon: "delete",
                    danger: true,
                    onSelect: confirmDelete(
                      p.name,
                      `/api/probes/${p.id}`,
                      undefined,
                      "Monitors stop checking from it.",
                    ),
                  },
                ];
                return (
                  <tr key={p.id} {...menuFor(menu, p.name)}>
                    <td className="fill">
                      <Dot
                        status={live ? "up" : p.lastSeenAt ? "down" : "pending"}
                        title={
                          live
                            ? "Connected"
                            : p.lastSeenAt
                              ? "Not heard from for two minutes"
                              : "Never connected"
                        }
                      />{" "}
                      <strong>{p.name}</strong>
                      <div className="small faint">
                        {p.location} · {p.lastSeenAt ? `seen ${ago(p.lastSeenAt)}` : "never connected"}
                        {p.version ? ` · ${p.version}` : ""}
                      </div>
                    </td>
                    <td className="act-cell">
                      <More items={menu} title={p.name} />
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
    <div className="card flush">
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
                <tr
                  key={d.id}
                  {...menuFor(
                    () => [
                      d.incidentId && {
                        label: "Open the incident",
                        icon: "incidents",
                        to: `/incidents/${d.incidentId}`,
                      },
                      d.to && {
                        label: "Copy the recipient",
                        icon: "copy",
                        onSelect: () => void copy(d.to, "Copied"),
                      },
                      d.error && {
                        label: "Copy the error",
                        icon: "copy",
                        onSelect: () => void copy(d.error ?? "", "Error copied"),
                      },
                    ],
                    `${d.channel} · ${ago(d.at)}`,
                  )}
                >
                  <td className="nowrap faint small" data-tip={new Date(d.at).toLocaleString()}>
                    {ago(d.at)}
                  </td>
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
                      <>
                        <span className="pill down">Failed</span>
                        <div
                          className="faint ellipsis"
                          style={{ maxWidth: 240 }}
                          data-tip={d.error ?? undefined}
                        >
                          {d.error}
                        </div>
                      </>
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

/** White label: the name, tagline, colour and logos people see, with a preview in both themes. */
function BrandingTab({ ctx }: { ctx: Ctx }) {
  const saved = useBranding();
  const [v, setV] = useState<Branding | null>(null);
  const sub = useSubmit();
  const b = v ?? saved;
  const set = (p: Partial<Branding>) => setV({ ...b, ...p });
  const edit = ctx.can("admin") && !saved.locked;
  const save = (body: Partial<Branding> | { reset: true }) =>
    sub
      .run(() => api.put<BrandingView>("/api/branding", body))
      .then((r) => {
        if (!r) return;
        setBranding(r);
        setV(null);
        toast("reset" in body ? "Back to the installation's branding" : "Branding saved");
      });
  return (
    <div className="grid side">
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          const { name, tagline, accent, logo, logoDark, hidePoweredBy } = b;
          void save({ name, tagline, accent, logo, logoDark, hidePoweredBy });
        }}
      >
        {saved.locked && (
          <div className="callout">
            This installation sets its branding (<code>BRAND_LOCKED</code>), so it cannot be changed here.
          </div>
        )}
        {!saved.locked && !ctx.can("admin") && (
          <div className="callout">Only administrators can change the branding.</div>
        )}
        {sub.general && <div className="form-error">{sub.general}</div>}
        <Field
          label="Name"
          hint="In the bar, the browser tab, sign-in, alerts and emails."
          error={sub.field("name")}
        >
          <input
            value={b.name}
            maxLength={40}
            onChange={(e) => set({ name: e.target.value })}
            disabled={!edit}
          />
        </Field>
        <Field
          label="Tagline"
          hint="Under the name on the sign-in page. Leave it empty for none."
          error={sub.field("tagline")}
        >
          <input
            value={b.tagline}
            maxLength={80}
            onChange={(e) => set({ tagline: e.target.value })}
            disabled={!edit}
          />
        </Field>
        <Field
          label="Accent colour"
          hint="Buttons, the chosen tab, links and focus. Each theme gets a shade of it that stays readable."
          error={sub.field("accent")}
        >
          <span className="colour">
            <input
              type="color"
              value={b.accent}
              onChange={(e) => set({ accent: e.target.value })}
              disabled={!edit}
              aria-label="Pick the accent colour"
            />
            <input
              className="mono"
              value={b.accent}
              onChange={(e) => set({ accent: e.target.value.trim() })}
              pattern="#[0-9a-fA-F]{6}"
              disabled={!edit}
              aria-label="Accent colour as #rrggbb"
            />
          </span>
        </Field>
        <div className="row">
          <LogoField
            label="Logo"
            hint="Square works best; also the browser tab's icon."
            value={b.logo}
            onChange={(logo) => set({ logo })}
            disabled={!edit}
            error={sub.field("logo")}
          />
          <LogoField
            label="Logo for the dark theme"
            hint="Optional: a light version, when the logo is dark."
            value={b.logoDark}
            onChange={(logoDark) => set({ logoDark })}
            disabled={!edit}
            error={sub.field("logoDark")}
          />
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={b.hidePoweredBy}
            onChange={(e) => set({ hidePoweredBy: e.target.checked })}
            disabled={!edit}
          />
          Hide the "Powered by" line on the sign-in and public status pages
        </label>
        {edit && (
          <div className="form-actions">
            <button className="btn primary" disabled={sub.busy || !v}>
              Save
            </button>
            {v && (
              <button type="button" className="btn" onClick={() => setV(null)}>
                Undo changes
              </button>
            )}
            {saved.customised && !v && (
              <button type="button" className="btn" onClick={() => void save({ reset: true })}>
                Reset to the installation's branding
              </button>
            )}
          </div>
        )}
        <p className="faint small">
          An installation can set these with <code>BRAND_NAME</code>, <code>BRAND_TAGLINE</code>,{" "}
          <code>BRAND_ACCENT</code>, <code>BRAND_LOGO_FILE</code> and <code>BRAND_LOGO_DARK_FILE</code>, and
          fix them with <code>BRAND_LOCKED=true</code>.
        </p>
      </form>
      <div className="brand-previews" aria-label="Preview">
        {(["dark", "light"] as const).map((t) => (
          <div
            key={t}
            className="brand-preview"
            data-theme={t}
            style={accentVars(b.accent, t) as React.CSSProperties}
          >
            <div className="bp-bar">
              <img
                src={(t === "dark" && b.logoDark) || b.logo || `${import.meta.env.BASE_URL}favicon.svg`}
                alt=""
              />
              <strong>{b.name || DEFAULT_BRANDING.name}</strong>
              <span className="bp-tab on">Overview</span>
              <span className="bp-tab">Incidents</span>
            </div>
            <div className="bp-body">
              {b.tagline && <p className="muted small">{b.tagline}</p>}
              <p className="small">
                Checkout API is{" "}
                <a href="#preview" onClick={(e) => e.preventDefault()}>
                  down for 4 minutes
                </a>
                .
              </p>
              <span className="btn primary small">Acknowledge</span> <span className="btn small">Snooze</span>
            </div>
            <span className="bp-label">{t === "dark" ? "Dark theme" : "Light theme"}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function LogoField(p: {
  label: string;
  hint: string;
  value: string | null;
  onChange: (v: string | null) => void;
  disabled: boolean;
  error?: string;
}) {
  return (
    <Field label={p.label} hint={p.hint} error={p.error}>
      <span className="logo-pick">
        <span className="logo-box">
          {p.value ? <img src={p.value} alt="" /> : <span className="faint small">None</span>}
        </span>
        {!p.disabled && (
          <>
            <input
              type="file"
              accept="image/png,image/svg+xml,image/jpeg,image/webp"
              aria-label={`Choose ${p.label.toLowerCase()}`}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                if (f.size > MAX_LOGO_BYTES) return toast(`${f.name} is larger than 256 KB`, true);
                const r = new FileReader();
                r.onload = () => p.onChange(String(r.result));
                r.readAsDataURL(f);
              }}
            />
            {p.value && (
              <button type="button" className="btn small" onClick={() => p.onChange(null)}>
                Remove
              </button>
            )}
          </>
        )}
      </span>
    </Field>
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
