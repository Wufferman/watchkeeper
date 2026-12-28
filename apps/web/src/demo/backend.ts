/**
 * The GitHub Pages demo's backend: the real engine and API (packages/core) in the browser, on a MemoryStore, with
 * simulated checks and 90 days of made-up history. Nothing leaves the page.
 */
import {
  createApi,
  Engine,
  initialState,
  MemoryStore,
  monitorInput,
  onCallAt,
  type CheckOutcome,
  type DiscoveryProposal,
  type Incident,
  type Monitor,
  type MonitorInput,
  type Schedule,
  type TimelineEntry,
  type User,
} from "@watchkeeper/core";

const H = 3_600_000;
const D = 24 * H;
const base = import.meta.env.BASE_URL.replace(/\/$/, "");

// A seeded random number generator, so every visit sees the same history.
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(20261225);
const between = (a: number, b: number) => a + rand() * (b - a);

// ── The made-up company ────────────────────────────────────────────────────────────────────────────────────────

const PEOPLE: (Omit<User, "createdAt" | "timezone" | "notify"> & { ntfy?: string })[] = [
  { id: "alex", name: "Alex Morgan", email: "alex@acme.example", role: "admin" },
  {
    id: "sam",
    name: "Sam Rivera",
    email: "sam@acme.example",
    role: "responder",
    ntfy: "https://ntfy.sh/acme-sam-oncall",
  },
  {
    id: "priya",
    name: "Priya Shah",
    email: "priya@acme.example",
    role: "responder",
    ntfy: "https://ntfy.sh/acme-priya-oncall",
  },
  { id: "jonas", name: "Jonas Berg", email: "jonas@acme.example", role: "viewer" },
];

interface Spec {
  id: string;
  input: MonitorInput;
  /** Typical response time, ms. */
  latency: number;
  /** Past outages in 90 days. */
  outages: number;
  /** Fails now and then on its own. */
  flaky?: number;
}

const SPECS: Spec[] = [
  {
    id: "web",
    latency: 140,
    outages: 2,
    input: {
      name: "Website",
      type: "http",
      target: "https://www.acme.example/",
      group: "Customer-facing",
      tags: ["public"],
      http: { keyword: "Acme" } as never,
      confirmations: 2,
      sloTarget: 99.9,
    },
  },
  {
    id: "checkout",
    latency: 220,
    outages: 1,
    input: {
      name: "Checkout",
      type: "http",
      target: "https://shop.acme.example/api/health",
      group: "Customer-facing",
      tags: ["public", "revenue"],
      dependsOn: ["api", "db"],
      http: { health: true } as never,
      sloTarget: 99.95,
    },
  },
  {
    id: "api",
    latency: 95,
    outages: 3,
    input: {
      name: "Customer API",
      type: "http",
      target: "https://api.acme.example/v2/health",
      group: "Customer-facing",
      tags: ["public"],
      dependsOn: ["db"],
      http: { health: true } as never,
      degradedMs: 1500,
    },
  },
  {
    id: "auth",
    latency: 160,
    outages: 1,
    input: {
      name: "Sign-in (Atrium)",
      type: "http",
      target: "https://login.acme.example/api/health",
      group: "Customer-facing",
      http: { health: true } as never,
    },
  },
  {
    id: "db",
    latency: 3,
    outages: 2,
    input: {
      name: "Postgres primary",
      type: "tcp",
      target: "db1.internal.acme.example:5432",
      group: "Infrastructure",
      tags: ["database"],
      intervalSeconds: 30,
      timeoutSeconds: 5,
      source: { system: "archlens", ref: "svc-postgres" },
    },
  },
  {
    id: "redis",
    latency: 1,
    outages: 1,
    input: {
      name: "Redis cache",
      type: "tcp",
      target: "cache.internal.acme.example:6379",
      group: "Infrastructure",
      source: { system: "archlens", ref: "svc-redis" },
    },
  },
  {
    id: "search",
    latency: 620,
    outages: 4,
    flaky: 0.06,
    input: {
      name: "Search cluster",
      type: "http",
      target: "https://search.internal.acme.example/_cluster/health",
      group: "Infrastructure",
      degradedMs: 1000,
      http: { keywordAbsent: '"status":"red"' } as never,
    },
  },
  {
    id: "mail",
    latency: 35,
    outages: 1,
    input: { name: "Mail relay", type: "tcp", target: "smtp.acme.example:587", group: "Infrastructure" },
  },
  {
    id: "vpn",
    latency: 18,
    outages: 2,
    input: {
      name: "Office VPN gateway",
      type: "ping",
      target: "vpn.acme.example",
      group: "Office",
      intervalSeconds: 120,
      timeoutSeconds: 10,
    },
  },
  {
    id: "dns",
    latency: 22,
    outages: 0,
    input: {
      name: "acme.example DNS",
      type: "dns",
      target: "acme.example",
      group: "Office",
      dns: { recordType: "A", expected: "203.0.113.10" },
      intervalSeconds: 300,
    },
  },
  {
    id: "backup",
    latency: 0,
    outages: 2,
    input: {
      name: "Nightly database backup",
      type: "heartbeat",
      target: "",
      group: "Jobs",
      intervalSeconds: 86400,
      graceSeconds: 3600,
      tags: ["cron"],
    },
  },
];
const SPEC = new Map(SPECS.map((s) => [s.id, s]));

// ── Simulated checks ───────────────────────────────────────────────────────────────────────────────────────────

/** Monitors broken by hand ("Simulate an outage"). */
const broken = new Set<string>();
const engineRef: { e?: Engine } = {};

function dependsOnBroken(m: Monitor, seen = new Set<string>()): string | null {
  for (const d of m.dependsOn) {
    if (seen.has(d)) continue;
    seen.add(d);
    if (broken.has(d)) return d;
    const dm = engineRef.e?.listMonitors().find((x) => x.id === d);
    const deeper = dm && dependsOnBroken(dm, seen);
    if (deeper) return deeper;
  }
  return null;
}

async function check(m: Monitor): Promise<CheckOutcome> {
  const spec = SPEC.get(m.id);
  const typical = spec?.latency ?? 80 + (m.id.charCodeAt(0) % 7) * 30;
  const latency = Math.max(
    1,
    Math.round(typical * (0.75 + Math.random() * 0.6) + (spec?.flaky ? Math.random() * 600 : 0)),
  );
  const cert =
    m.type === "http" && m.target.startsWith("https")
      ? {
          expiresAt: new Date(Date.now() + (m.id === "auth" ? 9 : 64) * D).toISOString(),
          issuer: "Let's Encrypt R11",
        }
      : null;
  const fail = (message: string): CheckOutcome => ({ ok: false, latencyMs: null, message });
  if (broken.has(m.id))
    return fail(
      m.type === "tcp"
        ? `Connection refused (${m.target})`
        : m.type === "http"
          ? "503 Service Unavailable"
          : m.type === "ping"
            ? "100% packet loss"
            : "No answer",
    );
  const dep = dependsOnBroken(m);
  if (dep)
    return m.type === "http" && m.http?.health
      ? { ok: false, latencyMs: latency, message: `Health: down (database unreachable)`, certificate: cert }
      : fail("502 Bad Gateway");
  if (spec?.flaky && Math.random() < spec.flaky) return fail(`No answer within ${m.timeoutSeconds} s`);
  const ok = (message: string): CheckOutcome => ({
    ok: true,
    latencyMs: latency,
    degraded: m.degradedMs > 0 && latency > m.degradedMs,
    message,
    certificate: cert,
  });
  switch (m.type) {
    case "http":
      return ok(m.http?.health ? `200 OK, health: up in ${latency} ms` : `200 OK in ${latency} ms`);
    case "tcp":
      return ok(`Port open in ${latency} ms`);
    case "ping":
      return ok(`Reply in ${latency} ms`);
    case "dns":
      return ok(`A ${m.dns?.expected ?? "203.0.113.10"}`);
    default:
      return ok("OK");
  }
}

// ── History ────────────────────────────────────────────────────────────────────────────────────────────────────

type Outage = { start: number; end: number; ids: string[]; root: string; big?: boolean };

function pastOutages(now: number): Outage[] {
  const list: Outage[] = [];
  for (const s of SPECS)
    for (let i = 0; i < s.outages; i++) {
      const start = now - between(1.2 * D, 89 * D);
      const len = s.id === "backup" ? 6 * H : between(3, s.flaky ? 9 : 38) * 60_000;
      const dependents = SPECS.filter((x) => x.input.dependsOn?.includes(s.id)).map((x) => x.id);
      const all = [
        ...new Set([
          s.id,
          ...dependents,
          ...dependents.flatMap((d) => SPECS.filter((x) => x.input.dependsOn?.includes(d)).map((x) => x.id)),
        ]),
      ];
      list.push({ start, end: start + len, ids: all, root: s.id });
    }
  // The one people still talk about: four days ago, the database went for 47 minutes.
  const big = now - 4 * D - 3.2 * H;
  list.push({ start: big, end: big + 47 * 60_000, ids: ["db", "api", "checkout"], root: "db", big: true });
  // And yesterday the API had a short wobble.
  const y = now - 19 * H;
  list.push({ start: y, end: y + 11 * 60_000, ids: ["api", "checkout"], root: "api" });
  return list.sort((a, b) => a.start - b.start);
}

const overlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

async function seed(store: MemoryStore, now: number) {
  const iso = (t: number) => new Date(t).toISOString();
  const created = iso(now - 120 * D);
  for (const p of PEOPLE)
    await store.put("user", {
      id: p.id,
      name: p.name,
      email: p.email,
      role: p.role,
      timezone: "Europe/Copenhagen",
      notify: { email: true, ntfyTopic: p.ntfy },
      createdAt: created,
      passwordHash: null,
    });

  const monday = new Date(now - 14 * D);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  monday.setUTCHours(8, 0, 0, 0);
  const sat = new Date(now);
  sat.setUTCDate(sat.getUTCDate() + ((6 - sat.getUTCDay() + 7) % 7 || 7));
  sat.setUTCHours(6, 0, 0, 0);
  const schedule: Schedule = {
    id: "primary",
    name: "Primary on-call",
    timezone: "Europe/Copenhagen",
    rotation: ["sam", "priya", "alex"],
    startsAt: monday.toISOString(),
    shiftHours: 168,
    overrides: [{ userId: "priya", from: sat.toISOString(), to: iso(sat.getTime() + 30 * H) }],
    createdAt: created,
  };
  await store.put("schedule", schedule);
  await store.put("channel", {
    id: "ops",
    name: "#ops on Slack",
    type: "slack",
    target: "https://hooks.slack.com/services/T0000/B0000/demo",
    followUps: true,
    createdAt: created,
  });
  await store.put("channel", {
    id: "mgmt",
    name: "Engineering leads",
    type: "email",
    target: "leads@acme.example",
    followUps: false,
    createdAt: created,
  });
  await store.put("policy", {
    id: "default",
    name: "Default",
    steps: [
      {
        afterMinutes: 0,
        targets: [
          { kind: "schedule", id: "primary" },
          { kind: "channel", id: "ops" },
        ],
      },
      {
        afterMinutes: 10,
        targets: [
          { kind: "user", id: "alex" },
          { kind: "channel", id: "mgmt" },
        ],
      },
    ],
    repeat: 1,
    createdAt: created,
  });
  await store.put("meta", {
    id: "settings",
    value: { defaultPolicyId: "default", retentionDays: 30, flapThreshold: 6 },
  });

  for (const s of SPECS) {
    const parsed = monitorInput.parse(s.input);
    const m: Monitor = {
      ...parsed,
      id: s.id,
      createdAt: created,
      updatedAt: created,
      ...(parsed.type === "heartbeat" ? { heartbeatToken: "demo-backup-heartbeat" } : {}),
    };
    await store.put("monitor", m);
  }

  // Rollups for 90 days and raw results for 7, from the outages.
  const outages = pastOutages(now);
  const hourNow = Math.floor(now / H) * H;
  for (const s of SPECS) {
    const mine = outages.filter((o) => o.ids.includes(s.id));
    const per = Math.max(1, Math.round(3600 / (s.input.intervalSeconds ?? 60)));
    for (let h = hourNow - 90 * D; h < hourNow; h += H) {
      const down = mine.reduce((a, o) => a + overlap(o.start, o.end, h, h + H), 0) / 1000;
      const total = s.id === "backup" ? (new Date(h).getUTCHours() === 2 ? 1 : 0) : per;
      if (!total && !down) continue;
      const up = Math.max(0, Math.round(total * (1 - down / 3600)));
      const lat = s.latency * between(0.85, 1.2);
      await store.addRollup({
        monitorId: s.id,
        hour: iso(h),
        total: Math.max(total, 1),
        up,
        latencySum: Math.round(up * lat),
        latencyMax: Math.round(lat * 2.2),
        downSeconds: Math.round(Math.min(3600, down)),
      });
    }
    if (s.id === "backup") continue;
    const step = Math.max(s.input.intervalSeconds ?? 60, 300) * 1000;
    const results = [];
    for (let t = now - 7 * D; t < now - 60_000; t += step) {
      const isDown = mine.some((o) => t >= o.start && t < o.end);
      const lat = Math.round(s.latency * between(0.75, 1.35) + (s.flaky ? rand() * 500 : 0));
      results.push({
        monitorId: s.id,
        at: iso(t),
        location: "local",
        ok: !isDown,
        latencyMs: isDown ? null : lat,
        degraded: !isDown && !!s.input.degradedMs && lat > s.input.degradedMs,
        message: isDown ? (s.input.type === "tcp" ? "Connection refused" : "503 Service Unavailable") : "OK",
      });
    }
    await store.addResults(results);
  }

  // Past incidents, one per outage, as the engine would have written them.
  let n = 0;
  for (const o of outages) {
    const root = SPEC.get(o.root)!;
    const conf = (root.input.confirmations ?? 3) * ((root.input.intervalSeconds ?? 60) / 60);
    const opened = o.start + conf * 60_000;
    if (opened >= o.end) continue;
    const onCall = onCallAt(schedule, new Date(opened)) ?? "sam";
    const who = PEOPLE.find((p) => p.id === onCall)!;
    const ackAt = Math.min(o.end - 30_000, opened + between(1.5, o.big ? 6 : 9) * 60_000);
    const t: TimelineEntry[] = [
      {
        at: iso(opened),
        kind: "opened",
        text: `${root.input.name} is down: ${root.input.type === "tcp" ? "Connection refused" : "503 Service Unavailable"}`,
      },
      { at: iso(opened + 2000), kind: "notified", text: `Told ${who.name} (on call), #ops on Slack` },
    ];
    for (const id of o.ids.filter((x) => x !== o.root))
      t.push({
        at: iso(opened + 60_000),
        kind: "down",
        text: `Part of incident #${n + 1}: ${SPEC.get(id)!.input.name}, which depends on ${root.input.name}, is down`,
      });
    if (ackAt > opened)
      t.push({ at: iso(ackAt), kind: "acknowledged", text: `${who.name} acknowledged`, by: who.id });
    const updates: Incident["updates"] = [];
    let postmortem = "";
    if (o.big) {
      updates.push(
        {
          at: iso(opened + 4 * 60_000),
          status: "investigating",
          message: "Checkout and the API are failing. We are looking into it.",
        },
        {
          at: iso(opened + 14 * 60_000),
          status: "identified",
          message:
            "The primary database ran out of disk space after a runaway migration. We are freeing space and failing over.",
        },
        {
          at: iso(o.end - 6 * 60_000),
          status: "monitoring",
          message: "The database is back and orders go through again. We are watching closely.",
        },
        {
          at: iso(o.end + 20 * 60_000),
          status: "resolved",
          message:
            "Everything has worked normally for 20 minutes. Orders placed during the outage were not lost.",
        },
      );
      for (const u of updates)
        t.push({ at: u.at, kind: "update", text: `${u.status}: ${u.message}`, by: who.id });
      t.push({
        at: iso(opened + 9 * 60_000),
        kind: "note",
        text: "Disk on db1 is at 100%. pg_wal is 180 GB. Starting failover to db2.",
        by: who.id,
      });
      postmortem = `## Summary\nThe primary database filled its disk and stopped accepting writes for 47 minutes. Checkout and the Customer API failed with it.\n\n## Cause\nA migration rewrote the orders table in one transaction; WAL could not be archived fast enough.\n\n## What went well\nWatchkeeper grouped the three failing monitors into one incident with the database as the probable cause, so one person was paged, not three.\n\n## Follow-ups\n- [x] Alert at 80% disk on db1 and db2\n- [ ] Run large migrations in batches\n- [ ] Practise failover monthly`;
    }
    t.push(
      { at: iso(o.end), kind: "up", text: `${root.input.name} is up again` },
      { at: iso(o.end + 1000), kind: "resolved", text: "Resolved by itself: every monitor is up" },
    );
    n++;
    await store.put("incident", {
      id: `inc-${n}`,
      number: n,
      title: `${root.input.name} is down`,
      status: "resolved",
      severity:
        o.big || root.input.group === "Customer-facing"
          ? "critical"
          : o.root === "vpn" || o.root === "backup"
            ? "minor"
            : "major",
      rootMonitorId: o.root,
      monitorIds: o.ids,
      openedAt: iso(opened),
      acknowledgedAt: iso(ackAt),
      acknowledgedBy: who.id,
      resolvedAt: iso(o.end + 1000),
      autoResolve: true,
      escalation: {
        policyId: "default",
        step: 0,
        round: 0,
        nextAt: null,
        notified: [`user:${who.id}`, "channel:ops"],
      },
      timeline: t.sort((a, b) => a.at.localeCompare(b.at)),
      updates,
      postmortem,
      links: o.big ? [{ system: "fathom", ref: "INC-2026-014" }] : [],
    });
  }
  await store.put("meta", { id: "incident-number", value: n });

  // Current state: up since the last outage.
  for (const s of SPECS) {
    const m = (await store.get("monitor", s.id))!;
    const st = initialState(m, new Date(now), between(2, 25) * 1000);
    const last = outages.filter((o) => o.ids.includes(s.id)).pop();
    st.status = "up";
    st.since = iso(last ? last.end : now - 100 * D);
    st.lastCheckAt = iso(now - between(5, 50) * 1000);
    st.latencyMs = s.latency;
    st.message = "OK";
    if (s.id === "backup") {
      st.lastPingAt = iso(
        Math.floor(now / D) * D + 2 * H + 14 * 60_000 - (new Date(now).getUTCHours() < 3 ? D : 0),
      );
      st.nextCheckAt = iso(Date.parse(st.lastPingAt) + D + H);
    }
    await store.put("state", st);
  }

  const start = new Date(sat.getTime() - 4 * H);
  await store.put("maintenance", {
    id: "pg-upgrade",
    title: "Postgres minor upgrade",
    description: "Checkout may be unavailable for up to 10 minutes while the database restarts.",
    monitorIds: ["db", "api", "checkout"],
    startsAt: start.toISOString(),
    endsAt: iso(start.getTime() + 30 * 60_000),
    createdAt: iso(now - 2 * D),
  });
  await store.put("page", {
    id: "acme",
    title: "Acme status",
    slug: "acme",
    public: true,
    description: "Live status of Acme's shop, API and sign-in",
    brand: { color: "#0b7285" },
    components: [
      { monitorId: "web", label: "Website", group: "Shop" },
      { monitorId: "checkout", label: "Checkout and payments", group: "Shop" },
      { monitorId: "api", label: "Public API", group: "Platform" },
      { monitorId: "auth", label: "Sign-in", group: "Platform" },
      { monitorId: "mail", label: "Email delivery", group: "Platform" },
    ],
    showLatency: true,
    createdAt: created,
  });
  for (let i = 0; i < 37; i++)
    await store.put("subscriber", {
      id: `sub-${i}`,
      pageId: "acme",
      kind: "email",
      target: `customer${i}@example.com`,
      confirmed: i % 9 !== 0,
      token: `t${i}`,
      createdAt: created,
    });
  await store.put("probe", {
    id: "fra",
    name: "Frankfurt",
    location: "eu-central",
    tokenHash: "-",
    lastSeenAt: iso(now - 20_000),
    version: "0.1.0",
    createdAt: created,
  });
}

// What archlens would offer through inventory.services@1, for the Discovery tab.
const INVENTORY: DiscoveryProposal[] = [
  {
    system: "archlens",
    ref: "svc-postgres",
    name: "Postgres primary",
    type: "tcp",
    target: "db1.internal.acme.example:5432",
    group: "Infrastructure",
    dependsOnRefs: [],
  },
  {
    system: "archlens",
    ref: "svc-redis",
    name: "Redis cache",
    type: "tcp",
    target: "cache.internal.acme.example:6379",
    group: "Infrastructure",
    dependsOnRefs: [],
  },
  {
    system: "archlens",
    ref: "svc-billing",
    name: "Billing worker",
    type: "http",
    target: "https://billing.internal.acme.example/health",
    group: "Platform",
    dependsOnRefs: ["svc-postgres", "svc-kafka"],
    health: true,
  },
  {
    system: "archlens",
    ref: "svc-kafka",
    name: "Kafka",
    type: "tcp",
    target: "kafka.internal.acme.example:9092",
    group: "Infrastructure",
    dependsOnRefs: [],
  },
  {
    system: "archlens",
    ref: "svc-grafana",
    name: "Grafana",
    type: "http",
    target: "https://grafana.internal.acme.example/api/health",
    group: "Tools",
    dependsOnRefs: [],
    health: false,
  },
  {
    system: "archlens",
    ref: "svc-gitea",
    name: "Gitea",
    type: "http",
    target: "https://git.acme.example/api/healthz",
    group: "Tools",
    dependsOnRefs: ["svc-postgres"],
    health: true,
  },
];

// ── Wiring ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function boot() {
  const store = new MemoryStore();
  const now = Date.now();
  await seed(store, now);
  let counter = 0;
  const engine = new Engine({
    store,
    checker: (m) => check(m),
    // Messages are "sent" by logging them; the engine writes the delivery log.
    notifier: { send: async () => {} },
    publicUrl: `${window.location.origin}${base}`,
    // White label at build time: VITE_BRAND_* (see vite.config.ts), like BRAND_* on the server.
    branding: {
      name: import.meta.env.VITE_BRAND_NAME || undefined,
      tagline: import.meta.env.VITE_BRAND_TAGLINE,
      accent: import.meta.env.VITE_BRAND_ACCENT || undefined,
      logo: import.meta.env.VITE_BRAND_LOGO || undefined,
      locked: import.meta.env.VITE_BRAND_LOCKED === "true",
    },
    sign: (data) => {
      let h = 2166136261;
      for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data.charCodeAt(i), 16777619);
      return (h >>> 0).toString(36);
    },
    newId: () => `d${Date.now().toString(36)}${(counter++).toString(36)}`,
    log: () => {},
  });
  engineRef.e = engine;
  await engine.start();
  const api = createApi(engine, {
    about: () => ({
      version: "demo",
      runs: "in your browser, on simulated checks",
      storage: "memory (reload to start over)",
    }),
    discover: async () => INVENTORY,
    recordIncident: async (inc) => ({
      system: "fathom",
      ref: `INC-2026-${String(20 + inc.number).padStart(3, "0")}`,
    }),
  });
  const tick = () => void engine.tick({ wait: false }).catch(() => {});
  setInterval(tick, 1000);
  // The backup job checks in every night; the probe reports in.
  setInterval(async () => {
    const p = await store.get("probe", "fra");
    if (p) await store.put("probe", { ...p, lastSeenAt: new Date().toISOString() });
  }, 30_000);
  return { engine, api, store };
}

let booted: ReturnType<typeof boot> | undefined;

/** Breaks or mends a monitor, and checks it (and what depends on it) at once, so the demo does not wait minutes. */
async function toggleOutage(engine: Engine, id: string) {
  if (broken.has(id)) broken.delete(id);
  else broken.add(id);
  const all = engine.listMonitors();
  const affected = [id, ...all.filter((m) => m.dependsOn.includes(id)).map((m) => m.id)];
  affected.push(
    ...all
      .filter((m) => m.dependsOn.some((d) => affected.includes(d)) && !affected.includes(m.id))
      .map((m) => m.id),
  );
  for (const mid of [...new Set(affected)]) {
    const m = all.find((x) => x.id === mid);
    if (!m || m.paused || m.type === "heartbeat") continue;
    for (let i = 0; i < m.confirmations; i++) await engine.checkNow(mid);
  }
  return { broken: broken.has(id) };
}

export async function handle(
  method: string,
  url: string,
  body?: unknown,
): Promise<{ status: number; body: unknown; type?: string }> {
  booted ??= boot();
  const { engine, api, store } = await booted;
  const u = new URL(url, "http://demo");
  const me = (await store.get("user", "alex")) ?? null;
  if (u.pathname === "/api/session")
    return {
      status: 200,
      body: { user: me, csrf: "demo", setupNeeded: false, sso: null, name: engine.branding.name, demo: true },
    };
  if (u.pathname === "/api/logout") return { status: 200, body: { ok: true } };
  const outage = u.pathname.match(/^\/api\/demo\/outage\/([^/]+)$/);
  if (outage && method === "POST") return { status: 200, body: await toggleOutage(engine, outage[1]!) };
  const r = await api({
    method,
    path: u.pathname,
    query: u.searchParams,
    body,
    user: u.pathname.startsWith("/api/public/") ? null : me,
    host: window.location.hostname,
  });
  return { status: r.status, body: r.body, type: r.type };
}
