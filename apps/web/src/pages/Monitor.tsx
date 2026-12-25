import { useState } from "react";
import { MONITOR_TYPE_LABELS } from "@watchkeeper/core/constants";
import type { Ctx } from "../App.js";
import { api, isDemo } from "../api.js";
import { Link, navigate } from "../router.js";
import type { MonitorDetail } from "../types.js";
import {
  act,
  ago,
  DayBars,
  Dot,
  duration,
  LatencyChart,
  Loading,
  pct,
  StatusPill,
  STATUS_LABELS,
  time,
  toast,
  useData,
} from "../ui.js";

const RANGES = ["1h", "24h", "7d", "30d"] as const;

export function MonitorPage({ ctx, id }: { ctx: Ctx; id: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number]>("24h");
  const { data, error, reload } = useData(
    () => api.quiet<MonitorDetail>(`/api/monitors/${id}?range=${range}`),
    [id, range],
    10_000,
  );
  if (!data) return <Loading error={error} />;
  const { monitor: m, uptime, slo } = data;
  const s = m.state;

  const remove = async () => {
    if (!confirm(`Delete ${m.name}? Its history goes too.`)) return;
    if ((await act(() => api.del(`/api/monitors/${id}`), `${m.name} deleted`)) !== undefined) navigate("/");
  };

  return (
    <>
      <div className="crumbs">
        <Link to="/">Overview</Link>
        {m.group ? ` / ${m.group}` : ""}
      </div>
      <div className="page-head">
        <h1>{m.name}</h1>
        <StatusPill status={s.status} />
        {s.flapping && <StatusPill status="degraded" label="Flapping" />}
        <div className="actions">
          {ctx.can("responder") && m.type !== "heartbeat" && !m.paused && (
            <button
              className="btn"
              onClick={() => void act(() => api.post(`/api/monitors/${id}/check`), "Checked").then(reload)}
            >
              Check now
            </button>
          )}
          {isDemo && !m.paused && (
            <button
              className="btn"
              onClick={() =>
                void act(
                  () => api.post(`/api/demo/outage/${id}`),
                  s.status === "down" ? "Recovering" : "Breaking it: watch the incident open",
                ).then(reload)
              }
            >
              {s.status === "down" ? "End the outage" : "Simulate an outage"}
            </button>
          )}
          {ctx.can("responder") && (
            <button
              className="btn"
              onClick={() =>
                void act(
                  () => api.post(`/api/monitors/${id}/${m.paused ? "resume" : "pause"}`),
                  m.paused ? "Resumed" : "Paused",
                ).then(reload)
              }
            >
              {m.paused ? "Resume" : "Pause"}
            </button>
          )}
          {ctx.can("admin") && (
            <>
              <Link to={`/monitors/${id}/edit`} className="btn">
                Edit
              </Link>
              <button className="btn danger" onClick={() => void remove()}>
                Delete
              </button>
            </>
          )}
        </div>
      </div>

      {s.status === "down" && (
        <div className="callout down">
          <Dot status="down" />
          <div>
            <strong>Down for {duration(Date.now() - Date.parse(s.since))}</strong>
            <div className="small">{s.message}</div>
          </div>
          {s.incidentId && (
            <div className="actions">
              <Link to={`/incidents/${s.incidentId}`} className="btn small">
                Open the incident
              </Link>
            </div>
          )}
        </div>
      )}
      {data.inMaintenance && (
        <div className="callout maint">
          <Dot status="maintenance" />
          <strong>In a maintenance window: failures do not alert anyone.</strong>
        </div>
      )}

      <div className="stats">
        {(["24h", "7d", "30d", "90d"] as const).map((k) => (
          <div className="stat" key={k}>
            <div className="value">{pct(uptime[k].percent, 3)}</div>
            <div className="label">Uptime, {k.replace("h", " hours").replace("d", " days")}</div>
          </div>
        ))}
        <div className="stat">
          <div className="value">
            {uptime["24h"].avgLatencyMs ?? "–"}
            {uptime["24h"].avgLatencyMs !== null ? " ms" : ""}
          </div>
          <div className="label">Average response, 24 hours</div>
        </div>
        <div className={`stat ${slo.met === false ? "down" : slo.met ? "up" : ""}`}>
          <div className="value">
            {slo.budgetLeftSeconds >= 0
              ? duration(slo.budgetLeftSeconds * 1000)
              : `−${duration(-slo.budgetLeftSeconds * 1000)}`}
          </div>
          <div className="label">Error budget left (SLO {slo.target}%, 30 days)</div>
        </div>
      </div>

      <div className="grid side">
        <div className="stack">
          <div className="card">
            <div className="toolbar">
              <h2 style={{ margin: 0 }}>Response time</h2>
              <div className="choices" style={{ marginLeft: "auto" }}>
                {RANGES.map((r) => (
                  <button key={r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>
                    {r}
                  </button>
                ))}
              </div>
            </div>
            {data.chart.some((p) => p.up !== null) ? (
              <LatencyChart points={data.chart} />
            ) : (
              <p className="muted">No checks in this period yet.</p>
            )}
          </div>
          <div className="card">
            <h2>Last 90 days</h2>
            <DayBars bars={data.bars} />
          </div>
          <div className="card" style={{ padding: 0 }}>
            <h2 style={{ padding: "14px 16px 0" }}>Recent checks</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Result</th>
                    <th className="hide-sm">From</th>
                    <th className="num">Response</th>
                  </tr>
                </thead>
                <tbody>
                  {data.recent.slice(0, 20).map((r) => (
                    <tr key={`${r.at}-${r.location}`}>
                      <td className="nowrap faint">{time(r.at)}</td>
                      <td>
                        <Dot status={r.ok ? (r.degraded ? "degraded" : "up") : "down"} />{" "}
                        <span className="small">{r.message}</span>
                      </td>
                      <td className="hide-sm small faint">
                        {r.location === "local" ? "This server" : r.location}
                      </td>
                      <td className="num">{r.latencyMs !== null ? `${r.latencyMs} ms` : "–"}</td>
                    </tr>
                  ))}
                  {!data.recent.length && (
                    <tr>
                      <td colSpan={4} className="empty">
                        No checks yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <h2>Details</h2>
            <dl className="kv">
              <dt>Type</dt>
              <dd>{MONITOR_TYPE_LABELS[m.type]}</dd>
              {m.target && (
                <>
                  <dt>Target</dt>
                  <dd className="mono">{m.target}</dd>
                </>
              )}
              <dt>Every</dt>
              <dd>{duration(m.intervalSeconds * 1000)}</dd>
              <dt>Down after</dt>
              <dd>
                {m.type === "heartbeat"
                  ? `${duration(m.graceSeconds * 1000)} late`
                  : `${m.confirmations} failed check${m.confirmations === 1 ? "" : "s"}`}
              </dd>
              <dt>Last check</dt>
              <dd>{ago(s.lastCheckAt)}</dd>
              <dt>Status since</dt>
              <dd>{ago(s.since)}</dd>
              <dt>From</dt>
              <dd>{m.locations.map((l) => (l === "local" ? "This server" : l)).join(", ")}</dd>
              {s.certificate && (
                <>
                  <dt>Certificate</dt>
                  <dd>
                    expires {new Date(s.certificate.expiresAt).toLocaleDateString()}
                    {s.certificate.issuer ? ` (${s.certificate.issuer})` : ""}
                  </dd>
                </>
              )}
              {m.source && (
                <>
                  <dt>From</dt>
                  <dd>
                    {m.source.system}: {m.source.ref}
                  </dd>
                </>
              )}
            </dl>
            {m.tags.length > 0 && (
              <p>
                {m.tags.map((t) => (
                  <span key={t} className="tag">
                    {t}
                  </span>
                ))}
              </p>
            )}
          </div>
          {m.heartbeatUrl && (
            <div className="card">
              <h2>Heartbeat URL</h2>
              <p className="small muted">
                Call this from the job when it finishes. If nothing arrives for{" "}
                {duration(m.intervalSeconds * 1000)} plus {duration(m.graceSeconds * 1000)}, it is down.
              </p>
              <div className="copy">
                <input
                  readOnly
                  value={m.heartbeatUrl}
                  onFocus={(e) => e.target.select()}
                  aria-label="Heartbeat URL"
                />
                <button
                  className="btn small"
                  onClick={() =>
                    void navigator.clipboard.writeText(m.heartbeatUrl!).then(() => toast("Copied"))
                  }
                >
                  Copy
                </button>
              </div>
              <pre
                className="small"
                style={{ whiteSpace: "pre-wrap", marginBottom: 0 }}
              >{`0 3 * * * /usr/local/bin/backup.sh && curl -fsS ${m.heartbeatUrl}`}</pre>
            </div>
          )}
          {(data.dependsOn.length > 0 || data.dependents.length > 0) && (
            <div className="card">
              <h2>Dependencies</h2>
              {data.dependsOn.length > 0 && (
                <>
                  <h3>Depends on</h3>
                  {data.dependsOn.map((d) => (
                    <div key={d.id}>
                      <Dot status={d.status ?? "pending"} /> <Link to={`/monitors/${d.id}`}>{d.name}</Link>
                    </div>
                  ))}
                </>
              )}
              {data.dependents.length > 0 && (
                <>
                  <h3 style={{ marginTop: 12 }}>Needed by</h3>
                  {data.dependents.map((d) => (
                    <div key={d.id}>
                      <Dot status={d.status} /> <Link to={`/monitors/${d.id}`}>{d.name}</Link>
                    </div>
                  ))}
                </>
              )}
              <p className="small faint" style={{ marginBottom: 0 }}>
                While a dependency is down, this monitor joins its incident instead of alerting again.
              </p>
            </div>
          )}
          <div className="card">
            <h2>Incidents</h2>
            {data.incidents.length ? (
              data.incidents.slice(0, 8).map((i) => (
                <div key={i.id} style={{ marginBottom: 8 }}>
                  <Link to={`/incidents/${i.id}`}>
                    #{i.number} {i.title}
                  </Link>
                  <div className="faint small">
                    <StatusPill status={i.status} /> {ago(i.openedAt)}
                    {i.resolvedAt
                      ? `, lasted ${duration(Date.parse(i.resolvedAt) - Date.parse(i.openedAt))}`
                      : ""}
                  </div>
                </div>
              ))
            ) : (
              <p className="muted">None.</p>
            )}
          </div>
        </div>
      </div>
      <p className="faint small">Status: {STATUS_LABELS[s.status]}. This page refreshes every 10 seconds.</p>
    </>
  );
}
