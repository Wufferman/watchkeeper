import { useState } from "react";
import type { IncidentStats, Slo, Uptime } from "@watchkeeper/core";
import { api, download } from "../api.js";
import { copy, menuFor } from "../menu.js";
import { Link, navigate } from "../router.js";
import { duration, Icon, Loading, pct, useData } from "../ui.js";

interface Report {
  from: string;
  to: string;
  monitors: (Uptime & { id: string; name: string; group: string | null; slo: Slo; incidents: number })[];
  incidents: IncidentStats;
  sloMet: number;
  sloMissed: number;
  generatedAt: string;
}

const month = (offset: number) => {
  const d = new Date();
  const from = new Date(d.getFullYear(), d.getMonth() + offset, 1);
  const to = offset === 0 ? d : new Date(d.getFullYear(), d.getMonth() + offset + 1, 1);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    label: from.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
  };
};
const PERIODS = [
  {
    key: "30d",
    label: "Last 30 days",
    get: () => ({ from: new Date(Date.now() - 30 * 86_400_000).toISOString(), to: new Date().toISOString() }),
  },
  { key: "m0", label: month(0).label, get: () => month(0) },
  { key: "m1", label: month(-1).label, get: () => month(-1) },
  { key: "m2", label: month(-2).label, get: () => month(-2) },
];

export function Reports() {
  const [period, setPeriod] = useState(PERIODS[0]!);
  const range = period.get();
  const q = `from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
  const { data, error } = useData(() => api.get<Report>(`/api/reports?${q}`), [period.key]);
  return (
    <>
      <div className="page-head">
        <h1>Reports</h1>
        <div className="choices noprint">
          {PERIODS.map((p) => (
            <button key={p.key} className={p.key === period.key ? "on" : ""} onClick={() => setPeriod(p)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="actions">
          <button
            className="btn"
            data-tip="One row per monitor, for a spreadsheet"
            onClick={() => void download(`/api/reports/csv?${q}`, `watchkeeper-${period.key}.csv`)}
          >
            <Icon name="download" />
            Download CSV
          </button>
          <button
            className="btn"
            onClick={() => window.print()}
            data-tip="Prints in light colours, without the menus"
          >
            <Icon name="print" />
            Print or save as PDF
          </button>
        </div>
      </div>
      {!data ? (
        <Loading error={error} />
      ) : (
        <>
          <p className="muted" style={{ marginTop: -8 }}>
            {new Date(data.from).toLocaleDateString()} – {new Date(data.to).toLocaleDateString()}. Maintenance
            windows don't count as down time. Generated {new Date(data.generatedAt).toLocaleString()}.
          </p>
          <div className="stats">
            <div className={`stat ${data.sloMissed ? "down" : "up"}`}>
              <div className="value">
                {data.sloMet}/{data.sloMet + data.sloMissed}
              </div>
              <div className="label">Monitors meeting their SLO</div>
            </div>
            <div className="stat">
              <div className="value">{data.incidents.count}</div>
              <div className="label">Incidents</div>
            </div>
            <div className="stat">
              <div className="value">
                {data.incidents.mttaSeconds !== null ? duration(data.incidents.mttaSeconds * 1000) : "–"}
              </div>
              <div className="label">Mean time to acknowledge</div>
            </div>
            <div className="stat">
              <div className="value">
                {data.incidents.mttrSeconds !== null ? duration(data.incidents.mttrSeconds * 1000) : "–"}
              </div>
              <div className="label">Mean time to resolve</div>
            </div>
          </div>
          <div className="card flush">
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Monitor</th>
                    <th className="num">Uptime</th>
                    <th className="num">SLO</th>
                    <th className="num">Error budget left</th>
                    <th className="num hide-sm">Down</th>
                    <th className="num hide-sm">Incidents</th>
                    <th className="num hide-sm">Avg response</th>
                  </tr>
                </thead>
                <tbody>
                  {[...data.monitors]
                    .sort((a, b) => (a.percent ?? 101) - (b.percent ?? 101))
                    .map((m) => {
                      const used = m.slo.budgetSeconds
                        ? Math.min(1, Math.max(0, 1 - m.slo.budgetLeftSeconds / m.slo.budgetSeconds))
                        : 0;
                      return (
                        <tr
                          key={m.id}
                          className="click"
                          data-s={m.slo.met === false ? "down" : undefined}
                          onClick={() => navigate(`/monitors/${m.id}`)}
                          {...menuFor(
                            () => [
                              { label: "Open the monitor", icon: "open", to: `/monitors/${m.id}` },
                              {
                                label: "Copy this row",
                                icon: "copy",
                                onSelect: () =>
                                  void copy(
                                    `${m.name}\t${pct(m.percent, 3)}\tSLO ${m.slo.target}%\t${m.incidents} incidents`,
                                    "Row copied",
                                  ),
                              },
                            ],
                            m.name,
                          )}
                        >
                          <td>
                            <Link to={`/monitors/${m.id}`}>{m.name}</Link>
                            {m.group && <div className="small faint">{m.group}</div>}
                          </td>
                          <td
                            className="num"
                            style={{
                              color: m.slo.met === false ? "var(--down)" : undefined,
                              fontWeight: 600,
                            }}
                          >
                            {pct(m.percent, 3)}
                          </td>
                          <td className="num faint">{m.slo.target}%</td>
                          <td className="num" style={{ minWidth: 150 }}>
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                justifyContent: "flex-end",
                              }}
                            >
                              <span className="small">
                                {m.slo.budgetLeftSeconds >= 0
                                  ? duration(m.slo.budgetLeftSeconds * 1000)
                                  : `−${duration(-m.slo.budgetLeftSeconds * 1000)}`}
                              </span>
                              <span
                                style={{
                                  width: 60,
                                  height: 6,
                                  background: "var(--line-strong)",
                                  borderRadius: 3,
                                  overflow: "hidden",
                                }}
                                data-tip={`${Math.round(used * 100)}% of the error budget used`}
                              >
                                <span
                                  style={{
                                    display: "block",
                                    height: "100%",
                                    width: `${used * 100}%`,
                                    background:
                                      used >= 1
                                        ? "var(--down)"
                                        : used > 0.7
                                          ? "var(--degraded)"
                                          : "var(--up)",
                                  }}
                                />
                              </span>
                            </div>
                          </td>
                          <td className="num hide-sm">
                            {m.downSeconds ? duration(m.downSeconds * 1000) : "–"}
                          </td>
                          <td className="num hide-sm">{m.incidents || "–"}</td>
                          <td className="num hide-sm faint">
                            {m.avgLatencyMs !== null ? `${m.avgLatencyMs} ms` : "–"}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </>
  );
}
