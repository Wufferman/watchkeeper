import type { CheckResult, Entities, Kind, Rollup } from "./model.js";

/**
 * Where Watchkeeper keeps its data. Entities are documents by kind and id; check results and hourly rollups are
 * kept apart, because they are many and read by time. The server stores them in SQL (SQLite or PostgreSQL), the
 * demo and the tests in memory (MemoryStore); both pass the same conformance tests.
 */
export interface Store {
  all<K extends Kind>(kind: K): Promise<Entities[K][]>;
  get<K extends Kind>(kind: K, id: string): Promise<Entities[K] | undefined>;
  put<K extends Kind>(kind: K, value: Entities[K]): Promise<void>;
  remove(kind: Kind, id: string): Promise<void>;

  addResults(results: CheckResult[]): Promise<void>;
  /** Results for a monitor in [from, to), oldest first. */
  results(monitorId: string, from: string, to: string): Promise<CheckResult[]>;
  /** Adds to an hour's rollup (creating it). */
  addRollup(r: Rollup): Promise<void>;
  /** Rollups for the monitors in [from, to), oldest first. All monitors when monitorIds is empty. */
  rollups(monitorIds: string[], from: string, to: string): Promise<Rollup[]>;
  /** Deletes results before `results` and rollups before `rollups`. */
  prune(before: { results: string; rollups: string }): Promise<void>;
}

export const hourOf = (iso: string) => {
  const d = new Date(iso);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
};

export const mergeRollup = (a: Rollup, b: Rollup): Rollup => ({
  monitorId: a.monitorId,
  hour: a.hour,
  total: a.total + b.total,
  up: a.up + b.up,
  latencySum: a.latencySum + b.latencySum,
  latencyMax: Math.max(a.latencyMax, b.latencyMax),
  downSeconds: Math.min(3600, a.downSeconds + b.downSeconds),
});

const clone = <T>(v: T): T => structuredClone(v);

export class MemoryStore implements Store {
  private docs = new Map<Kind, Map<string, unknown>>();
  private res = new Map<string, CheckResult[]>();
  private roll = new Map<string, Map<string, Rollup>>();

  private kind(kind: Kind) {
    let m = this.docs.get(kind);
    if (!m) this.docs.set(kind, (m = new Map()));
    return m;
  }
  async all<K extends Kind>(kind: K) {
    return [...this.kind(kind).values()].map((v) => clone(v)) as Entities[K][];
  }
  async get<K extends Kind>(kind: K, id: string) {
    const v = this.kind(kind).get(id);
    return v === undefined ? undefined : (clone(v) as Entities[K]);
  }
  async put<K extends Kind>(kind: K, value: Entities[K]) {
    this.kind(kind).set((value as { id: string }).id, clone(value));
  }
  async remove(kind: Kind, id: string) {
    this.kind(kind).delete(id);
  }
  async addResults(results: CheckResult[]) {
    for (const r of results) {
      let list = this.res.get(r.monitorId);
      if (!list) this.res.set(r.monitorId, (list = []));
      list.push(clone(r));
      // Results mostly arrive in order; keep the list sorted for range reads.
      if (list.length > 1 && list[list.length - 2]!.at > r.at) list.sort((a, b) => a.at.localeCompare(b.at));
    }
  }
  async results(monitorId: string, from: string, to: string) {
    return (this.res.get(monitorId) ?? []).filter((r) => r.at >= from && r.at < to).map(clone);
  }
  async addRollup(r: Rollup) {
    let m = this.roll.get(r.monitorId);
    if (!m) this.roll.set(r.monitorId, (m = new Map()));
    const had = m.get(r.hour);
    m.set(r.hour, had ? mergeRollup(had, r) : clone(r));
  }
  async rollups(monitorIds: string[], from: string, to: string) {
    const ids = monitorIds.length ? monitorIds : [...this.roll.keys()];
    return ids
      .flatMap((id) => [...(this.roll.get(id)?.values() ?? [])])
      .filter((r) => r.hour >= from && r.hour < to)
      .sort((a, b) => a.hour.localeCompare(b.hour) || a.monitorId.localeCompare(b.monitorId))
      .map(clone);
  }
  async prune(before: { results: string; rollups: string }) {
    for (const [id, list] of this.res)
      this.res.set(
        id,
        list.filter((r) => r.at >= before.results),
      );
    for (const m of this.roll.values()) for (const [h] of m) if (h < before.rollups) m.delete(h);
  }
}
