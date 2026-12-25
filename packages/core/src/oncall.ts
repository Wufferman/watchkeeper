import type { Schedule } from "./model.js";

export interface Shift {
  userId: string;
  from: string;
  to: string;
  /** An override, not the rotation. */
  override: boolean;
}

/** Who is on call at a time: an override covering it, else the rotation's person for that shift. */
export function onCallAt(s: Schedule, at: Date): string | null {
  const t = at.getTime();
  const o = [...s.overrides].reverse().find((o) => Date.parse(o.from) <= t && t < Date.parse(o.to));
  if (o) return o.userId;
  const start = Date.parse(s.startsAt);
  if (t < start || !s.rotation.length) return null;
  const n = Math.floor((t - start) / (s.shiftHours * 3_600_000));
  return s.rotation[n % s.rotation.length]!;
}

/** The shifts between two times, rotation and overrides merged, in order. */
export function shifts(s: Schedule, from: Date, to: Date): Shift[] {
  const len = s.shiftHours * 3_600_000;
  const start = Date.parse(s.startsAt);
  const out: Shift[] = [];
  // Boundaries: rotation hand-overs and override edges.
  const cuts = new Set<number>([from.getTime(), to.getTime()]);
  if (s.rotation.length) {
    let k = Math.max(0, Math.floor((from.getTime() - start) / len));
    for (let t = start + k * len; t < to.getTime(); k++, t = start + k * len)
      if (t > from.getTime()) cuts.add(t);
  }
  for (const o of s.overrides) {
    for (const e of [Date.parse(o.from), Date.parse(o.to)])
      if (e > from.getTime() && e < to.getTime()) cuts.add(e);
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    const userId = onCallAt(s, new Date(a));
    if (!userId) continue;
    const override = s.overrides.some((o) => Date.parse(o.from) <= a && a < Date.parse(o.to));
    const last = out[out.length - 1];
    if (last && last.userId === userId && last.override === override && last.to === new Date(a).toISOString())
      last.to = new Date(b).toISOString();
    else out.push({ userId, from: new Date(a).toISOString(), to: new Date(b).toISOString(), override });
  }
  return out;
}
