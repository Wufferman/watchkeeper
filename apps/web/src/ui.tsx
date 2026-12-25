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
  <span className={`dot ${status}`} title={title ?? status} aria-label={title ?? status} />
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
        <i key={i} className={shade(v)} title={v === null ? "No data" : `${(v * 100).toFixed(1)}% up`} />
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
            title={`${new Date(b.day).toLocaleDateString(undefined, { dateStyle: "medium" })}: ${b.percent === null ? "no data" : `${pct(b.percent, 2)} up${b.downSeconds ? `, down ${duration(b.downSeconds * 1000)}` : ""}`}`}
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

const COLORS = ["#0b7285", "#5f3dc4", "#c2410c", "#2b8a3e", "#1864ab", "#a61e4d", "#5c940d", "#862e9c"];
export const colorOf = (id: string) =>
  COLORS[[...id].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length]!;
export const Avatar = ({ id, name }: { id: string; name: string }) => (
  <span className="avatar" style={{ background: colorOf(id) }} title={name}>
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
    if (!pollMs) return;
    const t = setInterval(() => document.visibilityState === "visible" && void reload(), pollMs);
    return () => clearInterval(t);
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
    return r;
  } catch (e) {
    toast((e as Error).message, true);
    return undefined;
  }
}

// ── Icons (Material Design Icons paths, Apache 2.0) ───────────────────────────────────────────────────────────

const PATHS = {
  overview: "M13,3V9H21V3M13,21H21V11H13M3,21H11V15H3M3,13H11V3H3V13Z",
  incidents: "M13,14H11V10H13M13,18H11V16H13M1,21H23L12,2L1,21Z",
  oncall:
    "M12,4A4,4 0 0,1 16,8A4,4 0 0,1 12,12A4,4 0 0,1 8,8A4,4 0 0,1 12,4M12,14C16.42,14 20,15.79 20,18V20H4V18C4,15.79 7.58,14 12,14Z",
  channels:
    "M21,19V20H3V19L5,17V11C5,7.9 7.03,5.17 10,4.29C10,4.19 10,4.1 10,4A2,2 0 0,1 12,2A2,2 0 0,1 14,4C14,4.1 14,4.19 14,4.29C16.97,5.17 19,7.9 19,11V17L21,19M14,21A2,2 0 0,1 12,23A2,2 0 0,1 10,21",
  pages:
    "M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2M11,19.93C7.05,19.44 4,16.08 4,12C4,11.38 4.08,10.79 4.21,10.21L9,15V16A2,2 0 0,0 11,18M17.9,17.39C17.64,16.58 16.9,16 16,16H15V13A1,1 0 0,0 14,12H8V10H10A1,1 0 0,0 11,9V7H13A2,2 0 0,0 15,5V4.59C17.93,5.77 20,8.64 20,12C20,14.08 19.2,15.97 17.9,17.39Z",
  maintenance:
    "M22.7,19L13.6,9.9C14.5,7.6 14,4.9 12.1,3C10.1,1 7.1,0.6 4.7,1.7L9,6L6,9L1.6,4.7C0.4,7.1 0.9,10.1 2.9,12.1C4.8,14 7.5,14.5 9.8,13.6L18.9,22.7C19.3,23.1 19.9,23.1 20.3,22.7L22.6,20.4C23.1,20 23.1,19.3 22.7,19Z",
  reports: "M22,21H2V3H4V19H6V10H10V19H12V6H16V19H18V14H22V21Z",
  settings:
    "M12,15.5A3.5,3.5 0 0,1 8.5,12A3.5,3.5 0 0,1 12,8.5A3.5,3.5 0 0,1 15.5,12A3.5,3.5 0 0,1 12,15.5M19.43,12.97C19.47,12.65 19.5,12.33 19.5,12C19.5,11.67 19.47,11.34 19.43,11L21.54,9.37C21.73,9.22 21.78,8.95 21.66,8.73L19.66,5.27C19.54,5.05 19.27,4.96 19.05,5.05L16.56,6.05C16.04,5.66 15.5,5.32 14.87,5.07L14.5,2.42C14.46,2.18 14.25,2 14,2H10C9.75,2 9.54,2.18 9.5,2.42L9.13,5.07C8.5,5.32 7.96,5.66 7.44,6.05L4.95,5.05C4.73,4.96 4.46,5.05 4.34,5.27L2.34,8.73C2.21,8.95 2.27,9.22 2.46,9.37L4.57,11C4.53,11.34 4.5,11.67 4.5,12C4.5,12.33 4.53,12.65 4.57,12.97L2.46,14.63C2.27,14.78 2.21,15.05 2.34,15.27L4.34,18.73C4.46,18.95 4.73,19.03 4.95,18.95L7.44,17.94C7.96,18.34 8.5,18.68 9.13,18.93L9.5,21.58C9.54,21.82 9.75,22 10,22H14C14.25,22 14.46,21.82 14.5,21.58L14.87,18.93C15.5,18.67 16.04,18.34 16.56,17.94L19.05,18.95C19.27,19.03 19.54,18.95 19.66,18.73L21.66,15.27C21.78,15.05 21.73,14.78 21.54,14.63L19.43,12.97Z",
} as const;
export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[name]} fill="currentColor" />
  </svg>
);
