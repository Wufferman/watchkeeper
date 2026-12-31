import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { MonitorStatus } from "@watchkeeper/core";
import { ApiError, watchPending } from "./api.js";

// ── Formatting ────────────────────────────────────────────────────────────────────────────────────────────────

export const STATUS_LABELS: Record<MonitorStatus, string> = {
  up: "Up",
  degraded: "Degraded",
  down: "Down",
  pending: "Pending",
  paused: "Paused",
  maintenance: "Maintenance",
};

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < -5) return `in ${duration(-s * 1000)}`;
  if (s < 10) return "just now";
  return `${duration(s * 1000)} ago`;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
  return `${Math.floor(h / 24)}d${h % 24 ? ` ${h % 24}h` : ""}`;
}

/** A length of time in words, for sentences: "56 minutes", "2 hours". */
export function inWords(ms: number): string {
  const m = Math.floor(ms / 60_000);
  const [n, unit] =
    m < 1 ? [Math.round(ms / 1000), "second"] : m < 120 ? [m, "minute"] : [Math.floor(m / 60), "hour"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** What is left of the downtime a target allows, as a sentence. */
export const allowance = (leftSeconds: number): string =>
  leftSeconds >= 0
    ? `${inWords(leftSeconds * 1000)} of allowed downtime left`
    : `${inWords(-leftSeconds * 1000)} over the allowed downtime`;

export const pct = (p: number | null | undefined, digits = 2) =>
  p === null || p === undefined ? "–" : `${p >= 99.995 && digits >= 2 ? "100" : p.toFixed(digits)}%`;

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "–";
export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
export const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

/** For datetime-local inputs. */
export const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
export const fromLocalInput = (v: string) => new Date(v).toISOString();

// ── Status ────────────────────────────────────────────────────────────────────────────────────────────────────

export const Dot = ({ status, title }: { status: string; title?: string }) => (
  <span
    className={`dot ${status}`}
    data-tip={title ?? STATUS_LABELS[status as MonitorStatus] ?? status}
    role="img"
    aria-label={title ?? status}
  />
);

export function StatusPill({ status, label }: { status: string; label?: string }) {
  return (
    <span className={`pill ${status}`}>
      {label ?? STATUS_LABELS[status as MonitorStatus] ?? status.charAt(0).toUpperCase() + status.slice(1)}
    </span>
  );
}

const shade = (v: number | null) => (v === null ? "none" : v >= 0.999 ? "" : v >= 0.95 ? "part" : "bad");

/** Hourly sparkline: the share of each hour a monitor was up. */
export function Spark({ values, label }: { values: (number | null)[]; label?: string }) {
  return (
    <div className="spark" role="img" aria-label={label ?? "Last 24 hours"}>
      {values.map((v, i) => (
        <i key={i} className={shade(v)} data-tip={v === null ? "No data" : `${(v * 100).toFixed(1)}% up`} />
      ))}
    </div>
  );
}

/** One bar per day: status page history. */
export function DayBars({
  bars,
  days = 90,
}: {
  bars: { day: string; percent: number | null; downSeconds: number }[];
  days?: number;
}) {
  const list = bars.slice(-days);
  return (
    <>
      <div className="bars" role="img" aria-label={`Uptime over the last ${days} days`}>
        {list.map((b) => (
          <i
            key={b.day}
            className={shade(b.percent === null ? null : b.percent / 100)}
            data-tip={`${new Date(b.day).toLocaleDateString(undefined, { dateStyle: "medium" })}: ${b.percent === null ? "no data" : `${pct(b.percent, 2)} up${b.downSeconds ? `, down ${duration(b.downSeconds * 1000)}` : ""}`}`}
          />
        ))}
      </div>
      <div className="bars-legend">
        <span>{days} days ago</span>
        <span>Today</span>
      </div>
    </>
  );
}

/** Response time with down periods shaded. */
export function LatencyChart({
  points,
}: {
  points: { at: string; up: number | null; latencyMs: number | null }[];
}) {
  const w = 800;
  const h = 180;
  const pad = { l: 40, r: 8, t: 10, b: 20 };
  const lat = points.map((p) => p.latencyMs ?? 0);
  const max = Math.max(50, ...lat) * 1.15;
  const x = (i: number) => pad.l + (i / Math.max(1, points.length - 1)) * (w - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - v / max) * (h - pad.t - pad.b);
  const line = points.map((p, i) => (p.latencyMs === null ? null : `${x(i)},${y(p.latencyMs)}`));
  const segments: string[] = [];
  let cur: string[] = [];
  for (const pt of line) {
    if (pt) cur.push(pt);
    else if (cur.length) {
      segments.push(cur.join(" "));
      cur = [];
    }
  }
  if (cur.length) segments.push(cur.join(" "));
  const ticks = [0, max / 2, max].map((v) => Math.round(v));
  const step = (w - pad.l - pad.r) / Math.max(1, points.length - 1);
  return (
    <svg
      className="chart"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      role="img"
      aria-label="Response time"
    >
      {ticks.map((t) => (
        <g key={t}>
          <line className="grid-line" x1={pad.l} x2={w - pad.r} y1={y(t)} y2={y(t)} />
          <text x={4} y={y(t) + 4}>
            {t} ms
          </text>
        </g>
      ))}
      {points.map((p, i) =>
        p.up !== null && p.up < 1 ? (
          <rect
            key={i}
            className="downband"
            x={x(i) - step / 2}
            width={step}
            y={pad.t}
            height={h - pad.t - pad.b}
            opacity={1 - p.up * 0.7}
          />
        ) : null,
      )}
      {segments.map((s, i) => (
        <polyline key={i} className="lat" points={s} vectorEffect="non-scaling-stroke" />
      ))}
      {points.length > 1 && (
        <>
          <text x={pad.l} y={h - 4}>
            {time(points[0]!.at)}
          </text>
          <text x={w - pad.r} y={h - 4} textAnchor="end">
            {time(points[points.length - 1]!.at)}
          </text>
        </>
      )}
    </svg>
  );
}

const COLORS = ["#b5651d", "#6d4bd1", "#0f7b8a", "#2f8f4e", "#2f6db5", "#b03a5b", "#6a8a1f", "#8e3aa8"];
export const colorOf = (id: string) =>
  COLORS[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length]!;
export const Avatar = ({ id, name }: { id: string; name: string }) => (
  <span className="avatar" style={{ background: colorOf(id) }} data-tip={name}>
    {name
      .split(/\s+/)
      .map((p) => p[0])
      .slice(0, 2)
      .join("")
      .toUpperCase()}
  </span>
);

// ── Data ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Loads data, and again every `pollMs` (quietly) while the page is visible. */
export function useData<T>(load: () => Promise<T>, deps: unknown[], pollMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef(load);
  ref.current = load;
  const reload = useCallback(async () => {
    try {
      setData(await ref.current());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    setData(null);
    void reload();
    // Any change made anywhere (a menu, a quick action, another panel) refreshes what is on screen.
    const changed = () => void reload();
    window.addEventListener("wk:changed", changed);
    const t = pollMs
      ? setInterval(() => document.visibilityState === "visible" && void reload(), pollMs)
      : undefined;
    return () => {
      clearInterval(t);
      window.removeEventListener("wk:changed", changed);
    };
  }, deps);
  return { data, error, reload, setData };
}

export function Loading({ error }: { error?: string | null }) {
  return error ? <div className="form-error">{error}</div> : <div className="empty">Loading…</div>;
}

// ── Forms ─────────────────────────────────────────────────────────────────────────────────────────────────────

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {error ? <span className="error">{error}</span> : hint ? <small>{hint}</small> : null}
    </label>
  );
}

/** Tracks a form submit: busy state, a general error and per-field errors from the server. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | Error | null>(null);
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setErr(null);
    try {
      return await fn();
    } catch (e) {
      setErr(e as Error);
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  const field = (name: string) => (err instanceof ApiError ? err.field(name) : undefined);
  const general = err
    ? err instanceof ApiError && err.data.issues?.length
      ? `${err.message}: ${err.data.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`
      : err.message
    : null;
  return { busy, run, field, general, setErr };
}

export function Modal({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

// ── Toasts and progress ───────────────────────────────────────────────────────────────────────────────────────

type Toast = { id: number; text: string; bad?: boolean };
let pushToast: (t: Omit<Toast, "id">) => void = () => {};
export const toast = (text: string, bad = false) => pushToast({ text, bad });

export function ToastHost() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    let n = 0;
    pushToast = (t) => {
      const id = ++n;
      setList((l) => [...l, { ...t, id }]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), t.bad ? 7000 : 3500);
    };
  }, []);
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast${t.bad ? " bad" : ""}`}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** A thin bar at the top while requests (or, with `busy`, the next page) take a moment. */
export function ProgressBar({ busy = false }: { busy?: boolean }) {
  const [requests, setN] = useState(0);
  const [show, setShow] = useState(false);
  useEffect(() => watchPending(setN), []);
  const n = requests + (busy ? 1 : 0);
  useEffect(() => {
    if (!n) return setShow(false);
    // Only for requests that take a moment.
    const t = setTimeout(() => setShow(true), 150);
    return () => clearTimeout(t);
  }, [n]);
  return show ? <div className="progress" /> : null;
}

/** Runs an action with a toast for the outcome. */
export async function act<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try {
    const r = await fn();
    if (done) toast(done);
    window.dispatchEvent(new Event("wk:changed"));
    return r;
  } catch (e) {
    toast((e as Error).message, true);
    return undefined;
  }
}

export { Icon, type IconName } from "./icons.js";
