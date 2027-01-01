import { useState } from "react";
import { MONITOR_TYPE_LABELS } from "@watchkeeper/core/constants";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { monitorActs, monitorMenu } from "../actions.js";
import { copy, menuFor, More, useKeys } from "../menu.js";
import { Link, navigate } from "../router.js";
import type { MonitorDetail } from "../types.js";
import {
  ago,
  allowance,
  inWords,
  Icon,
  DayBars,
  Dot,
  duration,
  LatencyChart,
  Loading,
  pct,
  StatusPill,
  STATUS_LABELS,
  time,
  useData,
} from "../ui.js";

const PERIODS = {
  "24h": "last 24 hours",
  "7d": "last 7 days",
  "30d": "last 30 days",
  "90d": "last 90 days",
} as const;
const RANGES = ["1h", "24h", "7d", "30d"] as const;

export function MonitorPage({ ctx, id }: { ctx: Ctx; id: string }) {
  const [range, setRange] = useState<(typeof RANGES)[number]>("24h");
  const [period, setPeriod] = useState<keyof typeof PERIODS>("30d");
  const { data, error, reload } = useData(
    () => api.quiet<MonitorDetail>(`/api/monitors/${id}?range=${range}`),
    [id, range],
    10_000,
  );
  const m0 = data?.monitor;
  const a = m0 ? monitorActs(m0, ctx) : null;
  useKeys({
    e: a?.canEdit && (() => navigate(`/monitors/${id}/edit`)),
    c: a?.canCheck && (() => void a.check()),
    p: a?.canPause && (() => void a.pause()),
  });
  if (!data || !a) return <Loading error={error} />;
  const { monitor: m, uptime, slo } = data;
  const s = m.state;
  const menu = () => monitorMenu(m, ctx, true);

  return (
    <>
      <div className="crumbs">
        <Link to="/">Overview</Link>
        {m.group ? ` / ${m.group}` : ""}
      </div>
      <div className="page-head" {...menuFor(menu, m.name)}>
        <h1>{m.name}</h1>
        <StatusPill status={s.status} />
        {s.flapping && <StatusPill status="degraded" label="Flapping" />}
        <div className="actions">
          {a.canCheck && (
            <button
              className="btn"
              data-tip="Run a check from every location now  (C)"
              onClick={() => void a.check().then(reload)}
            >
              <Icon name="refresh" />
              Check now
            </button>
          )}
          {a.canPause && m.paused && (
            <button
              className="btn"
              data-tip="Start checking again  (P)"
              onClick={() => void a.pause().then(reload)}
            >
              <Icon name="play" />
              Resume
            </button>
          )}
          {a.canEdit && (
            <Link to={`/monitors/${id}/edit`} className="btn" data-tip="Edit  (E)">
              <Icon name="edit" />
              Edit
            </Link>
          )}
          <More items={menu} title={m.name} label="More actions" />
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
        <div className="stat">
          <div className="value">{pct(uptime[period].percent, 3)}</div>
          <div className="label">
            Uptime,{" "}
            <select
              className="inline"
              value={period}
              onChange={(e) => setPeriod(e.target.value as keyof typeof PERIODS)}
              aria-label="Uptime over"
            >
              {Object.entries(PERIODS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="stat">
          <div className="value">
            {uptime[period].avgLatencyMs ?? "–"}
            {uptime[period].avgLatencyMs !== null ? " ms" : ""}
          </div>
          <div className="label">Average response, {PERIODS[period]}</div>
        </div>
        <div className={`stat words ${slo.met === false ? "down" : slo.met ? "up" : ""}`}>
          <div className="value">{allowance(slo.budgetLeftSeconds)}</div>
          <div className="label">
            Goal: up {slo.target}% of the last 30 days, so {inWords(slo.budgetSeconds * 1000)} down at most
          </div>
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
                    <tr
                      key={`${r.at}-${r.location}`}
                      {...menuFor(
                        () => [
                          {
                            label: "Copy the result",
                            icon: "copy",
                            onSelect: () =>
                              void copy(
                                `${r.at} ${r.location} ${r.ok ? "ok" : "failed"}: ${r.message}${r.latencyMs !== null ? ` (${r.latencyMs} ms)` : ""}`,
                                "Result copied",
                              ),
                          },
                          a.canCheck && {
                            label: "Check again now",
                            icon: "refresh",
                            onSelect: () => void a.check(),
                          },
                        ],
                        `${time(r.at)} · ${r.location === "local" ? "This server" : r.location}`,
                      )}
                    >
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
          {m.type === "heartbeat" && !m.heartbeatUrl && (
            <div className="card">
              <h2>Heartbeat</h2>
              <p className="small muted" style={{ marginBottom: 0 }}>
                A job calls in when it finishes. If nothing arrives for {duration(m.intervalSeconds * 1000)}{" "}
                plus {duration(m.graceSeconds * 1000)}, it is down. Administrators can see the address it
                calls.
              </p>
            </div>
          )}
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
                  onClick={() => void copy(m.heartbeatUrl!, "Heartbeat URL copied")}
                >
                  <Icon name="copy" />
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
                  <div className="lines">
                    {data.dependsOn.map((d) => (
                      <Link key={d.id} to={`/monitors/${d.id}`}>
                        <Dot status={d.status ?? "pending"} /> {d.name}
                      </Link>
                    ))}
                  </div>
                </>
              )}
              {data.dependents.length > 0 && (
                <>
                  <h3 style={{ marginTop: 12 }}>Needed by</h3>
                  <div className="lines">
                    {data.dependents.map((d) => (
                      <Link key={d.id} to={`/monitors/${d.id}`}>
                        <Dot status={d.status} /> {d.name}
                      </Link>
                    ))}
                  </div>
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
              <div className="lines">
                {data.incidents.slice(0, 8).map((i) => (
                  <div
                    key={i.id}
                    style={{ display: "block", cursor: "pointer" }}
                    onClick={() => navigate(`/incidents/${i.id}`)}
                  >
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
                ))}
              </div>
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
