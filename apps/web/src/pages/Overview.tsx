import { useMemo, useState } from "react";
import { MONITOR_TYPE_LABELS } from "@watchkeeper/core/constants";
import type { MonitorStatus } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { Link, navigate } from "../router.js";
import type { IncidentSummary, Overview } from "../types.js";
import { act, ago, Avatar, Dot, duration, Empty, Loading, pct, Spark, StatusPill, useData } from "../ui.js";

const FILTERS: [string, (s: MonitorStatus) => boolean][] = [
  ["All", () => true],
  ["Down", (s) => s === "down"],
  ["Degraded", (s) => s === "degraded"],
  ["Up", (s) => s === "up"],
  ["Paused or in maintenance", (s) => s === "paused" || s === "maintenance"],
];

export function OverviewPage({ ctx }: { ctx: Ctx }) {
  const { data, error, reload } = useData(() => api.quiet<Overview>("/api/overview"), [], 10_000);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState(0);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.monitors
      .filter((m) => FILTERS[filter]![1](m.state.status))
      .filter(
        (m) =>
          !needle ||
          [m.name, m.target, m.group ?? "", ...m.tags].some((s) => s.toLowerCase().includes(needle)),
      )
      .sort((a, b) => (a.group ?? "~").localeCompare(b.group ?? "~") || a.name.localeCompare(b.name));
  }, [data, q, filter]);

  if (!data) return <Loading error={error} />;
  const { counts } = data;
  const total = data.monitors.length;
  const active = data.incidents.filter((i) => !i.mergedInto);
  let lastGroup: string | null | undefined = undefined;

  return (
    <>
      <div className="page-head">
        <h1>Overview</h1>
        <div className="actions">
          {ctx.can("responder") && (
            <Link to="/incidents?new=1" className="btn">
              Open an incident
            </Link>
          )}
          {ctx.can("admin") && (
            <Link to="/monitors/new" className="btn primary">
              Add a monitor
            </Link>
          )}
        </div>
      </div>

      {total > 0 &&
        (counts.down ? (
          <div className="callout down">
            <Dot status="down" />
            <strong>
              {counts.down} of {total} monitor{total === 1 ? "" : "s"} down
            </strong>
          </div>
        ) : (
          <div className="callout ok">
            <Dot status="up" />
            <strong>{counts.degraded ? `All up; ${counts.degraded} degraded` : "Everything is up"}</strong>
            <span className="muted small">Checked continuously; this page refreshes by itself.</span>
          </div>
        ))}

      <div className="stats">
        {(
          [
            ["Up", counts.up, "up", 3],
            ["Degraded", counts.degraded, "degraded", 2],
            ["Down", counts.down, "down", 1],
            ["Paused or in maintenance", counts.paused + counts.maintenance, "", 4],
          ] as const
        ).map(([label, n, cls, f]) => (
          <button
            key={label}
            className={`stat ${n ? cls : ""}`}
            style={{ textAlign: "left", cursor: "pointer", font: "inherit" }}
            onClick={() => setFilter(filter === f ? 0 : f)}
            aria-pressed={filter === f}
          >
            <div className="value">{n}</div>
            <div className="label">{label}</div>
          </button>
        ))}
      </div>

      <div className="grid side">
        <div className="card" style={{ padding: 0 }}>
          <div className="toolbar" style={{ padding: "12px 14px 0" }}>
            <input
              type="search"
              placeholder="Search monitors, targets, tags"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search monitors"
            />
            <div className="choices">
              {FILTERS.map(([label], i) => (
                <button key={label} className={filter === i ? "on" : ""} onClick={() => setFilter(i)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {total === 0 ? (
            <Empty title="Nothing is watched yet">
              <p>Add a website, an API, a database port or a cron job's heartbeat.</p>
              {ctx.can("admin") && (
                <Link to="/monitors/new" className="btn primary">
                  Add your first monitor
                </Link>
              )}
            </Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Monitor</th>
                    <th className="hide-sm">Last 24 hours</th>
                    <th className="num">24 h</th>
                    <th className="num hide-sm">30 days</th>
                    <th className="num hide-sm">Response</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => {
                    const head =
                      m.group !== lastGroup ? (
                        <tr className="group-row" key={`g-${m.group}`}>
                          <td colSpan={5}>{m.group ?? "Ungrouped"}</td>
                        </tr>
                      ) : null;
                    lastGroup = m.group;
                    return [
                      head,
                      <tr key={m.id} className="click" onClick={() => navigate(`/monitors/${m.id}`)}>
                        <td className="fill" style={{ maxWidth: 320 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <Dot
                              status={m.state.status}
                              title={`${m.state.status} for ${duration(Date.now() - Date.parse(m.state.since))}`}
                            />
                            <div style={{ minWidth: 0 }}>
                              <Link to={`/monitors/${m.id}`}>
                                <strong>{m.name}</strong>
                              </Link>
                              {m.state.flapping && (
                                <span className="pill degraded" style={{ marginLeft: 6 }}>
                                  flapping
                                </span>
                              )}
                              <div className="faint small ellipsis">
                                {MONITOR_TYPE_LABELS[m.type]} ·{" "}
                                {m.target || `every ${duration(m.intervalSeconds * 1000)}`}
                              </div>
                              {m.state.status === "down" && (
                                <div className="small" style={{ color: "var(--down)" }}>
                                  {m.state.message}
                                </div>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="hide-sm" style={{ width: 200 }}>
                          <Spark values={m.spark} />
                        </td>
                        <td className="num">{pct(m.uptime24h)}</td>
                        <td className="num hide-sm">{pct(m.uptime30d)}</td>
                        <td className="num hide-sm faint">
                          {m.state.latencyMs && m.type !== "heartbeat" && m.state.status !== "down"
                            ? `${m.state.latencyMs} ms`
                            : "–"}
                        </td>
                      </tr>,
                    ];
                  })}
                  {!rows.length && (
                    <tr>
                      <td colSpan={5} className="empty">
                        No monitor matches.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="stack">
          <div className="card">
            <h2>Open incidents</h2>
            {active.length ? (
              active.map((i) => <IncidentCard key={i.id} i={i} ctx={ctx} onChange={reload} />)
            ) : (
              <p className="muted">None. </p>
            )}
            <Link to="/incidents" className="small">
              All incidents
            </Link>
          </div>
          <div className="card">
            <h2>On call now</h2>
            {data.onCall.length ? (
              data.onCall.map((o) => (
                <div
                  key={o.scheduleId}
                  style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 8 }}
                >
                  {o.user ? (
                    <Avatar id={o.user.id} name={o.user.name} />
                  ) : (
                    <span className="avatar" style={{ background: "var(--idle)" }}>
                      ?
                    </span>
                  )}
                  <div>
                    <strong>{o.user?.name ?? "Nobody"}</strong>
                    <div className="faint small">{o.schedule}</div>
                  </div>
                </div>
              ))
            ) : (
              <p className="muted">
                No schedules yet. <Link to="/oncall">Set up on-call</Link>
              </p>
            )}
          </div>
          {data.maintenance.length > 0 && (
            <div className="card">
              <h2>Maintenance</h2>
              {data.maintenance.slice(0, 3).map((w) => (
                <div key={w.id} style={{ marginBottom: 8 }}>
                  <strong>{w.title}</strong>
                  <div className="faint small">
                    {Date.parse(w.startsAt) <= Date.now()
                      ? `Now, until ${new Date(w.endsAt).toLocaleString()}`
                      : `Starts ${ago(w.startsAt)}`}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export function IncidentCard({ i, ctx, onChange }: { i: IncidentSummary; ctx: Ctx; onChange: () => void }) {
  return (
    <div
      style={{
        borderLeft: `3px solid var(--${i.status === "open" ? "down" : "degraded"})`,
        paddingLeft: 10,
        marginBottom: 12,
      }}
    >
      <Link to={`/incidents/${i.id}`}>
        <strong>
          #{i.number} {i.title}
        </strong>
      </Link>
      <div className="small faint">
        <StatusPill status={i.status} /> opened {ago(i.openedAt)}
        {i.acknowledgedBy ? ` · ${i.acknowledgedBy} is on it` : ""}
      </div>
      {i.status === "open" && ctx.can("responder") && (
        <button
          className="btn small"
          style={{ marginTop: 6 }}
          onClick={() =>
            void act(() => api.post(`/api/incidents/${i.id}/acknowledge`), "Acknowledged").then(onChange)
          }
        >
          Acknowledge
        </button>
      )}
    </div>
  );
}
