/**
 * The Store in SQL: SQLite by default (one file in the data directory), PostgreSQL when DATABASE_URL says so.
 * Entities are JSON documents (ADR-002); results and rollups are proper tables, as they are many and read by time.
 */
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import SQLite from "better-sqlite3";
import { Kysely, PostgresDialect, SqliteDialect, sql, type Generated } from "kysely";
import { Migrator, type Migration } from "kysely/migration";
import type pgTypes from "pg";
import {
  hourOf,
  type CheckResult,
  type Entities,
  type Kind,
  type Rollup,
  type Store,
} from "@watchkeeper/core";

// PostgreSQL's bigint arrives as a string by default; these fit in a JS number.
/** Loaded only for PostgreSQL: a SQLite install never pays for the driver's memory. */
let pgLoaded: typeof pgTypes | undefined;
async function loadPg(): Promise<typeof pgTypes> {
  if (!pgLoaded) {
    pgLoaded = (await import("pg")).default;
    pgLoaded.types.setTypeParser(20, (v) => Number(v));
  }
  return pgLoaded;
}

interface Tables {
  docs: { kind: string; id: string; data: string };
  results: {
    seq: Generated<number>;
    monitor_id: string;
    at: string;
    location: string;
    ok: number;
    degraded: number;
    latency_ms: number | null;
    message: string;
  };
  rollups: {
    monitor_id: string;
    hour: string;
    total: number;
    up: number;
    latency_sum: number;
    latency_max: number;
    down_seconds: number;
  };
}

const migrations = (postgres: boolean): Record<string, Migration> => ({
  "001_initial": {
    async up(db: Kysely<unknown>) {
      await db.schema
        .createTable("docs")
        .addColumn("kind", "varchar(32)", (c) => c.notNull())
        .addColumn("id", "varchar(128)", (c) => c.notNull())
        .addColumn("data", "text", (c) => c.notNull())
        .addPrimaryKeyConstraint("docs_pk", ["kind", "id"])
        .execute();
      await db.schema
        .createTable("results")
        .addColumn("seq", postgres ? "bigint" : "integer", (c) =>
          postgres ? c.primaryKey().generatedByDefaultAsIdentity() : c.primaryKey().autoIncrement(),
        )
        .addColumn("monitor_id", "varchar(64)", (c) => c.notNull())
        .addColumn("at", "varchar(32)", (c) => c.notNull())
        .addColumn("location", "varchar(64)", (c) => c.notNull())
        .addColumn("ok", "integer", (c) => c.notNull())
        .addColumn("degraded", "integer", (c) => c.notNull().defaultTo(0))
        .addColumn("latency_ms", "real")
        .addColumn("message", "text", (c) => c.notNull())
        .execute();
      await db.schema.createIndex("results_monitor_at").on("results").columns(["monitor_id", "at"]).execute();
      await db.schema.createIndex("results_at").on("results").column("at").execute();
      await db.schema
        .createTable("rollups")
        .addColumn("monitor_id", "varchar(64)", (c) => c.notNull())
        .addColumn("hour", "varchar(32)", (c) => c.notNull())
        .addColumn("total", "integer", (c) => c.notNull())
        .addColumn("up", "integer", (c) => c.notNull())
        .addColumn("latency_sum", "real", (c) => c.notNull())
        .addColumn("latency_max", "real", (c) => c.notNull())
        .addColumn("down_seconds", "real", (c) => c.notNull())
        .addPrimaryKeyConstraint("rollups_pk", ["monitor_id", "hour"])
        .execute();
      await db.schema.createIndex("rollups_hour").on("rollups").column("hour").execute();
    },
  },
});

export async function openStore(url: string): Promise<SqlStore> {
  let db: Kysely<Tables>;
  const postgres = /^postgres(ql)?:\/\//.test(url);
  if (postgres) {
    const pg = await loadPg();
    db = new Kysely<Tables>({
      dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: url, max: 10 }) }),
    });
  } else {
    const file = url.replace(/^sqlite:/, "");
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    const sqlite = new SQLite(file);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("synchronous = NORMAL");
    sqlite.pragma("busy_timeout = 5000");
    db = new Kysely<Tables>({ dialect: new SqliteDialect({ database: sqlite }) });
  }
  const { error } = await new Migrator({
    db,
    provider: { getMigrations: async () => migrations(postgres) },
  }).migrateToLatest();
  if (error) throw error;
  return new SqlStore(db);
}

export class SqlStore implements Store {
  constructor(readonly db: Kysely<Tables>) {}

  async all<K extends Kind>(kind: K) {
    const rows = await this.db.selectFrom("docs").select("data").where("kind", "=", kind).execute();
    return rows.map((r) => JSON.parse(r.data) as Entities[K]);
  }
  async get<K extends Kind>(kind: K, id: string) {
    const r = await this.db
      .selectFrom("docs")
      .select("data")
      .where("kind", "=", kind)
      .where("id", "=", id)
      .executeTakeFirst();
    return r ? (JSON.parse(r.data) as Entities[K]) : undefined;
  }
  async put<K extends Kind>(kind: K, value: Entities[K]) {
    const data = JSON.stringify(value);
    const id = (value as { id: string }).id;
    await this.db
      .insertInto("docs")
      .values({ kind, id, data })
      .onConflict((oc) => oc.columns(["kind", "id"]).doUpdateSet({ data }))
      .execute();
  }
  async remove(kind: Kind, id: string) {
    await this.db.deleteFrom("docs").where("kind", "=", kind).where("id", "=", id).execute();
  }

  async addResults(results: CheckResult[]) {
    if (!results.length) return;
    await this.db
      .insertInto("results")
      .values(
        results.map((r) => ({
          monitor_id: r.monitorId,
          at: r.at,
          location: r.location,
          ok: r.ok ? 1 : 0,
          degraded: r.degraded ? 1 : 0,
          latency_ms: r.latencyMs,
          message: r.message.slice(0, 500),
        })),
      )
      .execute();
  }
  async results(monitorId: string, from: string, to: string) {
    const rows = await this.db
      .selectFrom("results")
      .selectAll()
      .where("monitor_id", "=", monitorId)
      .where("at", ">=", from)
      .where("at", "<", to)
      .orderBy("at")
      .execute();
    return rows.map((r) => ({
      monitorId: r.monitor_id,
      at: r.at,
      location: r.location,
      ok: !!r.ok,
      degraded: !!r.degraded,
      latencyMs: r.latency_ms,
      message: r.message,
    }));
  }
  async addRollup(r: Rollup) {
    const hour = hourOf(r.hour);
    await this.db
      .insertInto("rollups")
      .values({
        monitor_id: r.monitorId,
        hour,
        total: r.total,
        up: r.up,
        latency_sum: r.latencySum,
        latency_max: r.latencyMax,
        down_seconds: Math.min(3600, r.downSeconds),
      })
      .onConflict((oc) =>
        oc.columns(["monitor_id", "hour"]).doUpdateSet({
          total: sql`rollups.total + ${r.total}`,
          up: sql`rollups.up + ${r.up}`,
          latency_sum: sql`rollups.latency_sum + ${r.latencySum}`,
          latency_max: sql`case when rollups.latency_max > ${r.latencyMax} then rollups.latency_max else ${r.latencyMax} end`,
          down_seconds: sql`case when rollups.down_seconds + ${r.downSeconds} > 3600 then 3600 else rollups.down_seconds + ${r.downSeconds} end`,
        }),
      )
      .execute();
  }
  async rollups(monitorIds: string[], from: string, to: string) {
    let q = this.db.selectFrom("rollups").selectAll().where("hour", ">=", from).where("hour", "<", to);
    if (monitorIds.length) q = q.where("monitor_id", "in", monitorIds);
    const rows = await q.orderBy("hour").orderBy("monitor_id").execute();
    return rows.map((r) => ({
      monitorId: r.monitor_id,
      hour: r.hour,
      total: r.total,
      up: r.up,
      latencySum: r.latency_sum,
      latencyMax: r.latency_max,
      downSeconds: r.down_seconds,
    }));
  }
  async prune(before: { results: string; rollups: string }) {
    await this.db.deleteFrom("results").where("at", "<", before.results).execute();
    await this.db.deleteFrom("rollups").where("hour", "<", before.rollups).execute();
  }
  async close() {
    await this.db.destroy();
  }
}
