import type { CheckResult, Monitor, MonitorState, MonitorStatus } from "./model.js";

/** Status changes are counted over this window to tell whether a monitor is flapping. */
export const FLAP_WINDOW_MS = 30 * 60_000;

export const isUp = (s: MonitorStatus) => s === "up" || s === "degraded";

export function initialState(m: Monitor, now: Date, offsetMs = 0): MonitorState {
  return {
    id: m.id,
    status: m.paused ? "paused" : "pending",
    since: now.toISOString(),
    lastCheckAt: null,
    // Spread the first checks over the interval, so a restart does not fire every check at once.
    nextCheckAt: new Date(now.getTime() + offsetMs).toISOString(),
    latencyMs: null,
    message: "",
    locations: {},
    changes: [],
    flapping: false,
    lastPingAt: null,
    certificate: null,
    incidentId: null,
  };
}

/** Failed checks in a row before a location counts as down. Heartbeats are already late by their grace period. */
export const confirmationsOf = (m: Monitor) => (m.type === "heartbeat" ? 1 : m.confirmations);

export interface Evaluation {
  state: MonitorState;
  /** Set when the status changed. */
  change?: { from: MonitorStatus; to: MonitorStatus };
}

/**
 * The monitor's status from its locations: down when more than half of its locations have failed `confirmations`
 * times in a row, so one location's network trouble is not an outage.
 */
export function statusOf(m: Monitor, s: MonitorState, inMaintenance: boolean): MonitorStatus {
  if (m.paused) return "paused";
  const locs = m.locations.map((l) => s.locations[l]).filter((l) => !!l);
  if (!locs.length) return inMaintenance ? "maintenance" : "pending";
  if (inMaintenance) return "maintenance";
  const need = confirmationsOf(m);
  const down = locs.filter((l) => l.failures >= need).length;
  if (down > m.locations.length / 2) return "down";
  return s.latencyMs !== null && m.degradedMs > 0 && s.latencyMs > m.degradedMs
    ? "degraded"
    : s.degradedHint
      ? "degraded"
      : "up";
}

/** Applies one check result to a monitor's state. Pure: returns a new state. */
export function applyResult(
  m: Monitor,
  prev: MonitorState,
  r: CheckResult,
  opts: { now: Date; inMaintenance: boolean; flapThreshold: number },
): Evaluation {
  const s: MonitorState = structuredClone(prev);
  const loc = s.locations[r.location] ?? { ok: true, failures: 0, lastAt: r.at, message: "" };
  loc.ok = r.ok;
  loc.failures = r.ok ? 0 : loc.failures + 1;
  loc.lastAt = r.at;
  loc.message = r.message;
  s.locations[r.location] = loc;
  s.lastCheckAt = r.at;
  if (r.ok) {
    s.latencyMs = r.latencyMs;
    s.degradedHint = !!r.degraded;
  }
  s.message = r.message;
  if (r.certificate) s.certificate = { ...r.certificate, warnedAt: prev.certificate?.warnedAt ?? null };
  return settle(m, s, prev.status, opts);
}

/** Recomputes the status (after a result, a pause, or a maintenance window starting or ending). */
export function settle(
  m: Monitor,
  s: MonitorState,
  from: MonitorStatus,
  opts: { now: Date; inMaintenance: boolean; flapThreshold: number },
): Evaluation {
  const to = statusOf(m, s, opts.inMaintenance);
  const now = opts.now.getTime();
  s.changes = s.changes.filter((c) => now - Date.parse(c) < FLAP_WINDOW_MS);
  if (to === from) {
    if (s.flapping && s.changes.length < Math.ceil(opts.flapThreshold / 2)) s.flapping = false;
    return { state: s };
  }
  s.status = to;
  s.since = opts.now.toISOString();
  // Only real up/down changes count towards flapping.
  if ((to === "down" && isUp(from)) || (from === "down" && isUp(to))) s.changes.push(s.since);
  s.flapping = s.changes.length >= opts.flapThreshold;
  return { state: s, change: { from, to } };
}

/** Parses "200-299,301" into a matcher. */
export function statusMatcher(spec: string): (status: number) => boolean {
  const parts = spec
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [a, b] = p.split("-").map((n) => Number(n.trim()));
      return [a!, b ?? a!] as const;
    })
    .filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
  if (!parts.length) return (s) => s >= 200 && s < 400;
  return (s) => parts.some(([a, b]) => s >= a && s <= b);
}

/** Decides an HTTP check from the response. Shared by the server's checker and the tests. */
export function judgeHttp(
  m: Pick<Monitor, "http">,
  res: { status: number; body: string; latencyMs: number },
): { ok: boolean; degraded: boolean; message: string } {
  const h = m.http;
  const expect = statusMatcher(h?.expectStatus ?? "200-399");
  if (!expect(res.status))
    return {
      ok: false,
      degraded: false,
      message: `HTTP ${res.status}, expected ${h?.expectStatus ?? "200-399"}`,
    };
  if (h?.keyword && !res.body.includes(h.keyword))
    return {
      ok: false,
      degraded: false,
      message: `HTTP ${res.status}, but the page does not contain "${h.keyword}"`,
    };
  if (h?.keywordAbsent && res.body.includes(h.keywordAbsent))
    return {
      ok: false,
      degraded: false,
      message: `HTTP ${res.status}, but the page contains "${h.keywordAbsent}"`,
    };
  if (h?.health) {
    let status: unknown;
    try {
      status = (JSON.parse(res.body) as { status?: unknown }).status;
    } catch {
      return { ok: false, degraded: false, message: `HTTP ${res.status}, but the body is not health JSON` };
    }
    if (status === "down") return { ok: false, degraded: false, message: "The health endpoint says down" };
    if (status === "degraded")
      return { ok: true, degraded: true, message: "The health endpoint says degraded" };
  }
  return { ok: true, degraded: false, message: `HTTP ${res.status} in ${Math.round(res.latencyMs)} ms` };
}
