import { useEffect, useMemo, useState } from "react";
import { MONITOR_TYPE_LABELS } from "@watchkeeper/core/constants";
import type { MonitorStatus } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { incidentMenu, incidentRun, monitorActs, monitorMenu } from "../actions.js";
import { menuFor, More } from "../menu.js";
import { Link, navigate, useQuery } from "../router.js";
import type { IncidentSummary, Overview } from "../types.js";
import {
  ago,
  Avatar,
  Dot,
  duration,
  Empty,
  Icon,
  Loading,
  pct,
  Spark,
  STATUS_LABELS,
  StatusPill,
  useData,
} from "../ui.js";

const FILTERS: [string, (s: MonitorStatus) => boolean, string][] = [
  ["All", () => true, ""],
  ["Down", (s) => s === "down", "down"],
  ["Degraded", (s) => s === "degraded", "degraded"],
  ["Up", (s) => s === "up", "up"],
  ["Paused or in maintenance", (s) => s === "paused" || s === "maintenance", "paused"],
];

/** Problems come first, under a heading of their own, whatever group they are in. */
const PROBLEMS: MonitorStatus[] = ["down", "degraded"];
const ATTENTION = "Needs attention";
const rank = (s: MonitorStatus) => (PROBLEMS.includes(s) ? PROBLEMS.indexOf(s) : PROBLEMS.length);

/** The page's one status line: what is wrong, else that nothing is. */
function summary(counts: Overview["counts"], total: number): string {
  const idle = counts.paused + counts.maintenance;
  const rest = idle ? `; ${idle} paused or in maintenance` : "";
  if (counts.down)
    return `${counts.down} of ${total} monitors down${counts.degraded ? `, ${counts.degraded} degraded` : ""}${rest}`;
  if (counts.degraded) return `Nothing is down; ${counts.degraded} of ${total} degraded${rest}`;
  if (counts.up < total - idle)
    return `Nothing is down; ${total - idle - counts.up} waiting for a first check${rest}`;
  return `${total === 1 ? "The monitor is" : `All ${counts.up} monitors are`} up${rest}`;
}

export function OverviewPage({ ctx }: { ctx: Ctx }) {
  const { data, error } = useData(() => api.quiet<Overview>("/api/overview"), [], 10_000);
  const [q, setQ] = useState("");
  // The watch bar's counts link here with ?status=down and so on.
  const wanted = useQuery("status");
  const [filter, setFilter] = useState(0);
  useEffect(() => {
    const i = FILTERS.findIndex((f) => f[2] === wanted);
    setFilter(i < 0 ? 0 : i);
  }, [wanted]);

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
      .map((m) => ({
        ...m,
        heading: PROBLEMS.includes(m.state.status) ? ATTENTION : (m.group ?? "Ungrouped"),
      }))
      .sort(
        (a, b) =>
          rank(a.state.status) - rank(b.state.status) ||
          (a.group ?? "~").localeCompare(b.group ?? "~") ||
          a.name.localeCompare(b.name),
      );
  }, [data, q, filter]);

  if (!data) return <Loading error={error} />;
  const { counts } = data;
  const total = data.monitors.length;
  const active = data.incidents.filter((i) => !i.mergedInto);
  let lastGroup: string | undefined;

  return (
    <>
      <div className="page-head">
        <h1>Overview</h1>
        <div className="actions">
          {ctx.can("responder") && (
            <Link to="/incidents?new=1" className="btn">
              <Icon name="incidents" />
              Open an incident
            </Link>
          )}
          {ctx.can("admin") && (
            <Link to="/monitors/new" className="btn primary">
              <Icon name="plus" />
              Add a monitor
            </Link>
          )}
        </div>
      </div>

      {total > 0 && (
        <div className={`callout ${counts.down ? "down" : counts.degraded ? "maint" : "ok"}`}>
          <Dot status={counts.down ? "down" : counts.degraded ? "degraded" : "up"} />
          <strong>{summary(counts, total)}</strong>
        </div>
      )}

      <div className="grid side">
        <div className="card flush">
          <div className="toolbar" style={{ padding: "12px 14px 0" }}>
            <input
              type="search"
              placeholder="Search monitors, targets, tags"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search monitors"
            />
            <div className="choices">
              {/* Only the states some monitor is in: a filter that would show nothing is no choice. */}
              {FILTERS.map(([label, has], i) => {
                const n = data.monitors.filter((m) => has(m.state.status)).length;
                return (
                  (n > 0 || i === 0 || filter === i) && (
                    <button
                      key={label}
                      className={filter === i ? "on" : ""}
                      aria-pressed={filter === i}
                      onClick={() => setFilter(i)}
                    >
                      {label} {n}
                    </button>
                  )
                );
              })}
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
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => {
                    const head =
                      m.heading !== lastGroup ? (
                        <tr className="group-row" key={`g-${m.heading}`}>
                          <td colSpan={6}>{m.heading}</td>
                        </tr>
                      ) : null;
                    lastGroup = m.heading;
                    return [
                      head,
                      <tr
                        key={m.id}
                        className="click"
                        data-s={m.state.status}
                        onClick={() => navigate(`/monitors/${m.id}`)}
                        {...menuFor(() => monitorMenu(m, ctx), m.name)}
                      >
                        <td className="fill" style={{ maxWidth: 320 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <Dot
                              status={m.state.status}
                              title={`${STATUS_LABELS[m.state.status]} for ${duration(Date.now() - Date.parse(m.state.since))}`}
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
                        <td className="act-cell">
                          <QuickActions m={m} ctx={ctx} />
                        </td>
                      </tr>,
                    ];
                  })}
                  {!rows.length && (
                    <tr>
                      <td colSpan={6} className="empty">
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
          {active.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h2>Open incidents</h2>
                <Link to="/incidents" className="small">
                  All
                </Link>
              </div>
              <div className="lines">
                {active.map((i) => (
                  <IncidentCard key={i.id} i={i} ctx={ctx} />
                ))}
              </div>
            </div>
          )}
          <div className="card">
            <div className="card-head">
              <h2>On call now</h2>
              <Link to="/oncall" className="small">
                Schedules
              </Link>
            </div>
            {data.onCall.length ? (
              <div className="lines">
                {data.onCall.map((o) => (
                  <div
                    key={o.scheduleId}
                    className="click"
                    onClick={() => navigate("/oncall")}
                    style={{ cursor: "pointer" }}
                  >
                    {o.user ? (
                      <Avatar id={o.user.id} name={o.user.name} />
                    ) : (
                      <span className="avatar" style={{ background: "var(--idle)" }}>
                        ?
                      </span>
                    )}
                    <div className="grow">
                      <strong>{o.user?.name ?? "Nobody"}</strong>
                      <div className="faint small">{o.schedule}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">
                No schedules yet. <Link to="/oncall">Set up on-call</Link>
              </p>
            )}
          </div>
          {data.maintenance.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h2>Maintenance</h2>
                <Link to="/maintenance" className="small">
                  All
                </Link>
              </div>
              <div className="lines">
                {data.maintenance.slice(0, 3).map((w) => (
                  <div
                    key={w.id}
                    style={{ display: "block", cursor: "pointer" }}
                    onClick={() => navigate("/maintenance")}
                  >
                    <strong>{w.title}</strong>
                    <div className="faint small">
                      {Date.parse(w.startsAt) <= Date.now()
                        ? `Now, until ${new Date(w.endsAt).toLocaleString()}`
                        : `Starts ${ago(w.startsAt)}`}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** Check now, pause and edit, on the row itself; everything else is in its menu. */
function QuickActions({ m, ctx }: { m: Overview["monitors"][number]; ctx: Ctx }) {
  const a = monitorActs(m, ctx);
  const stop = (fn: () => unknown) => (e: React.MouseEvent) => {
    e.stopPropagation();
    void fn();
  };
  return (
    <span className="acts">
      {a.canCheck && (
        <button className="q" aria-label={`Check ${m.name} now`} data-tip="Check now" onClick={stop(a.check)}>
          <Icon name="refresh" />
        </button>
      )}
      {a.canPause && (
        <button
          className="q"
          aria-label={`${m.paused ? "Resume" : "Pause"} ${m.name}`}
          data-tip={m.paused ? "Resume checks" : "Pause checks"}
          onClick={stop(a.pause)}
        >
          <Icon name={m.paused ? "play" : "pause"} />
        </button>
      )}
      {a.canEdit && (
        <button
          className="q"
          aria-label={`Edit ${m.name}`}
          data-tip="Edit"
          onClick={stop(() => navigate(`/monitors/${m.id}/edit`))}
        >
          <Icon name="edit" />
        </button>
      )}
      <More items={() => monitorMenu(m, ctx)} title={m.name} />
    </span>
  );
}

export function IncidentCard({ i, ctx }: { i: IncidentSummary; ctx: Ctx }) {
  return (
    <div
      className={`inc-line ${i.status}`}
      style={{ cursor: "pointer" }}
      onClick={() => navigate(`/incidents/${i.id}`)}
      {...menuFor(() => incidentMenu(i, ctx), `#${i.number} ${i.title}`)}
    >
      <div className="grow">
        <Link to={`/incidents/${i.id}`}>
          <strong>
            #{i.number} {i.title}
          </strong>
        </Link>
        <div className="small faint">
          <StatusPill status={i.status} /> {ago(i.openedAt)}
          {i.acknowledgedBy ? ` · ${i.acknowledgedBy} is on it` : ""}
        </div>
      </div>
      {i.status === "open" && ctx.can("responder") && (
        <button
          className="btn small"
          data-tip="Stops the escalation: you are on it"
          onClick={(e) => {
            e.stopPropagation();
            void incidentRun(i, "acknowledge");
          }}
        >
          <Icon name="ack" />
          Ack
        </button>
      )}
      <More items={() => incidentMenu(i, ctx)} title={`#${i.number} ${i.title}`} />
    </div>
  );
}
