import type { Incident, Monitor, Rollup } from "./model.js";

export interface Uptime {
  /** Percent of the observed time it was not down; null with no data. */
  percent: number | null;
  downSeconds: number;
  observedSeconds: number;
  checks: number;
  avgLatencyMs: number | null;
  maxLatencyMs: number | null;
}

/** Uptime from hourly rollups. Hours without checks are not counted, so a new monitor is not "down" before it ran. */
export function uptimeOf(rollups: Rollup[], until = new Date(), ongoingDownSeconds = 0): Uptime {
  let down = ongoingDownSeconds;
  let observed = 0;
  let checks = 0;
  let upChecks = 0;
  let latency = 0;
  let max = 0;
  for (const r of rollups) {
    if (!r.total) continue;
    const start = Date.parse(r.hour);
    // The current hour counts only as far as it has gone.
    observed += Math.max(1, Math.min(3600, (until.getTime() - start) / 1000));
    down += r.downSeconds;
    checks += r.total;
    upChecks += r.up;
    latency += r.latencySum;
    max = Math.max(max, r.latencyMax);
  }
  return {
    percent: observed ? Math.max(0, Math.min(100, 100 * (1 - down / observed))) : null,
    downSeconds: Math.round(down),
    observedSeconds: Math.round(observed),
    checks,
    avgLatencyMs: upChecks ? Math.round(latency / upChecks) : null,
    maxLatencyMs: checks ? max : null,
  };
}

export interface DayBar {
  /** YYYY-MM-DD (UTC). */
  day: string;
  percent: number | null;
  downSeconds: number;
}

/** One bar per day, oldest first: the status page's uptime history. */
export function dailyBars(rollups: Rollup[], days: number, until = new Date()): DayBar[] {
  const byDay = new Map<string, Rollup[]>();
  for (const r of rollups) {
    const d = r.hour.slice(0, 10);
    const list = byDay.get(d);
    if (list) list.push(r);
    else byDay.set(d, [r]);
  }
  const out: DayBar[] = [];
  const end = new Date(Date.UTC(until.getUTCFullYear(), until.getUTCMonth(), until.getUTCDate()));
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(end.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    const u = uptimeOf(byDay.get(d) ?? [], until);
    out.push({ day: d, percent: u.percent, downSeconds: u.downSeconds });
  }
  return out;
}

export interface Slo {
  target: number;
  percent: number | null;
  /** Down time the target allows in the period, and how much of it is left (negative: missed). */
  budgetSeconds: number;
  budgetLeftSeconds: number;
  met: boolean | null;
}

export function sloOf(m: Pick<Monitor, "sloTarget">, u: Uptime, periodSeconds: number): Slo {
  const budget = ((100 - m.sloTarget) / 100) * periodSeconds;
  return {
    target: m.sloTarget,
    percent: u.percent,
    budgetSeconds: Math.round(budget),
    budgetLeftSeconds: Math.round(budget - u.downSeconds),
    met: u.percent === null ? null : u.percent >= m.sloTarget,
  };
}

export interface IncidentStats {
  count: number;
  /** Mean time to acknowledge and to resolve, in seconds. */
  mttaSeconds: number | null;
  mttrSeconds: number | null;
}

export function incidentStats(incidents: Incident[]): IncidentStats {
  const real = incidents.filter((i) => !i.mergedInto);
  const acked = real.filter((i) => i.acknowledgedAt);
  const resolved = real.filter((i) => i.resolvedAt);
  const mean = (xs: number[]) =>
    xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length / 1000) : null;
  return {
    count: real.length,
    mttaSeconds: mean(acked.map((i) => Date.parse(i.acknowledgedAt!) - Date.parse(i.openedAt))),
    mttrSeconds: mean(resolved.map((i) => Date.parse(i.resolvedAt!) - Date.parse(i.openedAt))),
  };
}

/** Buckets results into `count` slots for sparklines: share up and mean latency per slot. */
export function buckets(
  results: { at: string; ok: boolean; latencyMs: number | null }[],
  from: Date,
  to: Date,
  count: number,
): { at: string; up: number | null; latencyMs: number | null }[] {
  const span = (to.getTime() - from.getTime()) / count;
  const slots = Array.from({ length: count }, () => ({ n: 0, up: 0, lat: 0, latN: 0 }));
  for (const r of results) {
    const i = Math.floor((Date.parse(r.at) - from.getTime()) / span);
    const s = slots[i];
    if (!s) continue;
    s.n++;
    if (r.ok) s.up++;
    if (r.ok && r.latencyMs !== null) {
      s.lat += r.latencyMs;
      s.latN++;
    }
  }
  return slots.map((s, i) => ({
    at: new Date(from.getTime() + i * span).toISOString(),
    up: s.n ? s.up / s.n : null,
    latencyMs: s.latN ? Math.round(s.lat / s.latN) : null,
  }));
}

export const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Formula injection: a cell starting with = + - @ is text in spreadsheets.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
