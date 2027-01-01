import { beforeEach, describe, expect, it } from "vitest";
import {
  createApi,
  Engine,
  MemoryStore,
  onCallAt,
  publicTarget,
  shifts,
  type Message,
  type Recipient,
  type Schedule,
  type User,
} from "../src/index.js";

/** A test world: a clock we move, checks we script, and the messages that went out. */
function world() {
  let t = Date.parse("2026-03-02T09:00:00Z");
  const down = new Set<string>();
  const sent: { to: Recipient; msg: Message }[] = [];
  const store = new MemoryStore();
  const engine = new Engine({
    store,
    clock: () => new Date(t),
    publicUrl: "https://wk.example.com",
    sign: (d) => `sig(${d.length})${d.split(".").length}`,
    checker: async (m) =>
      down.has(m.name)
        ? { ok: false, latencyMs: null, message: "connection refused" }
        : { ok: true, latencyMs: 42, message: "HTTP 200" },
    notifier: { send: async (to, msg) => void sent.push({ to, msg }) },
    log: () => {},
  });
  const advance = async (seconds: number, step = 60) => {
    for (let s = 0; s < seconds; s += step) {
      t += step * 1000;
      await engine.tick();
    }
  };
  return { store, engine, down, sent, advance, now: () => t };
}

const admin: User = {
  id: "u-ada",
  email: "ada@example.com",
  name: "Ada",
  role: "admin",
  timezone: "UTC",
  notify: { email: true },
  createdAt: "2026-01-01T00:00:00Z",
};
const grace: User = { ...admin, id: "u-grace", email: "grace@example.com", name: "Grace", role: "responder" };

async function setup() {
  const w = world();
  await w.store.put("user", admin);
  await w.store.put("user", grace);
  await w.store.put("channel", {
    id: "c-chat",
    name: "Ops chat",
    type: "slack",
    target: "https://hooks.example.com/x",
    followUps: true,
    createdAt: "",
  });
  await w.store.put("schedule", {
    id: "s-primary",
    name: "Primary",
    timezone: "UTC",
    rotation: ["u-grace", "u-ada"],
    startsAt: "2026-03-02T08:00:00Z",
    shiftHours: 168,
    overrides: [],
    createdAt: "",
  });
  await w.store.put("policy", {
    id: "p-default",
    name: "Default",
    steps: [
      {
        afterMinutes: 0,
        targets: [
          { kind: "schedule", id: "s-primary" },
          { kind: "channel", id: "c-chat" },
        ],
      },
      { afterMinutes: 10, targets: [{ kind: "user", id: "u-ada" }] },
    ],
    repeat: 0,
    createdAt: "",
  });
  await w.engine.start();
  await w.engine.saveSettings({ ...w.engine.settings, defaultPolicyId: "p-default" });
  const db = await w.engine.createMonitor({ name: "db", type: "tcp", target: "db.internal:5432" });
  const api = await w.engine.createMonitor({
    name: "api",
    type: "http",
    target: "https://api.example.com/health",
    dependsOn: [db.id],
  });
  const web = await w.engine.createMonitor({
    name: "web",
    type: "http",
    target: "https://example.com",
    dependsOn: [api.id],
  });
  await w.advance(60);
  return { ...w, db, api, web };
}

describe("monitors and incidents", () => {
  let w: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    w = await setup();
  });

  it("goes down only after its confirmations, and opens one incident that tells the on-call person and the channel", async () => {
    expect(w.engine.state(w.api.id).status).toBe("up");
    w.down.add("api");
    await w.advance(120);
    expect(w.engine.state(w.api.id).status).toBe("up"); // 2 of 3 failures
    expect(w.sent).toHaveLength(0);
    await w.advance(60);
    expect(w.engine.state(w.api.id).status).toBe("down");
    const [inc] = await w.store.all("incident");
    expect(inc).toMatchObject({ number: 1, title: "api is down", status: "open", rootMonitorId: w.api.id });
    expect(w.sent.map((s) => (s.to.kind === "user" ? s.to.user.name : s.to.kind))).toEqual([
      "Grace",
      "channel",
    ]);
    const toGrace = w.sent[0]!.to as Extract<Recipient, { kind: "user" }>;
    expect(toGrace.ackUrl).toMatch(/^https:\/\/wk\.example\.com\/ack\//);
  });

  it("groups dependents into the dependency's incident instead of alerting again", async () => {
    w.down.add("db").add("api").add("web");
    await w.advance(240);
    const incidents = (await w.store.all("incident")).filter((i) => !i.mergedInto);
    expect(incidents).toHaveLength(1);
    expect(incidents[0]!.rootMonitorId).toBe(w.db.id);
    expect(incidents[0]!.monitorIds.sort()).toEqual([w.db.id, w.api.id, w.web.id].sort());
    // Only the first step went out, once per person and channel.
    expect(w.sent).toHaveLength(2);
  });

  it("merges a dependent's incident into the dependency's when the dependency goes down later", async () => {
    w.down.add("api");
    await w.advance(180);
    expect((await w.store.all("incident")).length).toBe(1);
    w.down.add("db");
    await w.advance(180);
    const all = await w.store.all("incident");
    const merged = all.find((i) => i.rootMonitorId === w.api.id)!;
    const root = all.find((i) => i.rootMonitorId === w.db.id)!;
    expect(merged.mergedInto).toBe(root.id);
    expect(root.monitorIds).toContain(w.api.id);
  });

  it("escalates when nobody acknowledges, and stops after an acknowledgement link", async () => {
    w.down.add("api");
    await w.advance(180);
    expect(w.sent).toHaveLength(2);
    await w.advance(600);
    expect(w.sent.map((s) => s.msg.kind)).toEqual(["down", "down", "escalated"]);
    const inc = (await w.store.all("incident"))[0]!;
    const link = w.engine.ackLink(inc.id, "u-grace");
    const acked = await w.engine.acknowledgeByLink(link.split("/ack/")[1]!);
    expect(acked).toMatchObject({ status: "acknowledged", acknowledgedBy: "u-grace" });
    // Everyone told hears about it.
    expect(w.sent.slice(3).map((s) => s.msg.kind)).toEqual(["acknowledged", "acknowledged", "acknowledged"]);
    await w.advance(1200);
    expect(w.sent).toHaveLength(6);
    await expect(w.engine.acknowledgeByLink(link.split("/ack/")[1]!.replace(/sig/, "bad"))).rejects.toThrow(
      /not valid/,
    );
  });

  it("resolves by itself when everything is up again, and tells the people it told", async () => {
    w.down.add("api");
    await w.advance(180);
    w.down.delete("api");
    await w.advance(60);
    const inc = (await w.store.all("incident"))[0]!;
    expect(inc.status).toBe("resolved");
    expect(w.sent.at(-1)!.msg.kind).toBe("resolved");
    expect(w.engine.state(w.api.id).incidentId).toBeNull();
  });

  it("does not alert during maintenance", async () => {
    const t = new Date(w.now());
    await w.engine.saveMaintenance({
      id: "mw",
      title: "Upgrade",
      description: "",
      monitorIds: [w.api.id],
      startsAt: t.toISOString(),
      endsAt: new Date(t.getTime() + 3_600_000).toISOString(),
      createdAt: "",
    });
    w.down.add("api");
    await w.advance(300);
    expect(w.engine.state(w.api.id).status).toBe("maintenance");
    expect(await w.store.all("incident")).toHaveLength(0);
  });

  it("stops alerting for a flapping monitor", async () => {
    for (let i = 0; i < 4; i++) {
      w.down.add("api");
      await w.advance(180);
      w.down.delete("api");
      await w.advance(60);
    }
    expect(w.engine.state(w.api.id).flapping).toBe(true);
    const incidents = await w.store.all("incident");
    expect(incidents.length).toBeLessThan(4);
  });
});

describe("heartbeats and probes", () => {
  it("is down when a heartbeat is late, and up again on the next ping", async () => {
    const w = world();
    await w.engine.start();
    const hb = await w.engine.createMonitor({
      name: "backup",
      type: "heartbeat",
      intervalSeconds: 3600,
      graceSeconds: 600,
    });
    expect(await w.engine.ping(hb.heartbeatToken!)).toBe(true);
    expect(w.engine.state(hb.id).status).toBe("up");
    await w.advance(3600 + 700, 300);
    expect(w.engine.state(hb.id).status).toBe("down");
    await w.engine.ping(hb.heartbeatToken!, "nightly ok");
    expect(w.engine.state(hb.id).status).toBe("up");
    expect(await w.engine.ping("nope")).toBe(false);
  });

  it("needs a majority of locations to agree on down", async () => {
    const w = world();
    await w.engine.start();
    const m = await w.engine.createMonitor({
      name: "site",
      type: "http",
      target: "https://example.com",
      locations: ["local", "p1", "p2"],
      confirmations: 1,
    });
    const at = () => new Date(w.now()).toISOString();
    await w.engine.ingest({
      monitorId: m.id,
      at: at(),
      location: "local",
      ok: true,
      latencyMs: 10,
      message: "",
    });
    await w.engine.ingest({
      monitorId: m.id,
      at: at(),
      location: "p1",
      ok: false,
      latencyMs: null,
      message: "timeout",
    });
    expect(w.engine.state(m.id).status).toBe("up");
    await w.engine.ingest({
      monitorId: m.id,
      at: at(),
      location: "p2",
      ok: false,
      latencyMs: null,
      message: "timeout",
    });
    expect(w.engine.state(m.id).status).toBe("down");
  });
});

describe("on-call", () => {
  const s: Schedule = {
    id: "s",
    name: "Primary",
    timezone: "UTC",
    rotation: ["a", "b", "c"],
    startsAt: "2026-03-02T09:00:00Z",
    shiftHours: 24,
    overrides: [{ userId: "z", from: "2026-03-03T12:00:00Z", to: "2026-03-03T18:00:00Z" }],
    createdAt: "",
  };
  it("rotates by shift, and an override wins", () => {
    expect(onCallAt(s, new Date("2026-03-02T10:00:00Z"))).toBe("a");
    expect(onCallAt(s, new Date("2026-03-03T10:00:00Z"))).toBe("b");
    expect(onCallAt(s, new Date("2026-03-03T13:00:00Z"))).toBe("z");
    expect(onCallAt(s, new Date("2026-03-05T10:00:00Z"))).toBe("a");
    expect(onCallAt(s, new Date("2026-03-01T10:00:00Z"))).toBeNull();
  });
  it("lists shifts with overrides cut in", () => {
    const list = shifts(s, new Date("2026-03-03T09:00:00Z"), new Date("2026-03-04T09:00:00Z"));
    expect(list.map((x) => [x.userId, x.from.slice(11, 16), x.to.slice(11, 16), x.override])).toEqual([
      ["b", "09:00", "12:00", false],
      ["z", "12:00", "18:00", true],
      ["b", "18:00", "09:00", false],
    ]);
  });
});

describe("API", () => {
  it("serves a status page, enforces roles and exports CSV", async () => {
    const w = await setup();
    const api = createApi(w.engine);
    const call = (method: string, path: string, body?: unknown, user: User | null = admin) =>
      api({ method, path, query: new URLSearchParams(path.split("?")[1] ?? ""), body, user });
    expect((await call("GET", "/api/overview", undefined, null)).status).toBe(401);
    const viewer = { ...admin, id: "v", role: "viewer" as const };
    expect(
      (await call("POST", "/api/monitors", { name: "x", type: "tcp", target: "a:1" }, viewer)).status,
    ).toBe(403);
    const bad = await call("POST", "/api/monitors", { name: "x", type: "http", target: "nope" });
    expect(bad).toMatchObject({ status: 400, body: { issues: [{ path: ["target"] }] } });

    const page = await call("POST", "/api/pages", {
      title: "Example status",
      slug: "example",
      components: [{ monitorId: w.api.id, label: "API" }],
    });
    expect(page.status).toBe(201);
    w.down.add("api");
    await w.advance(180);
    const inc = (await w.store.all("incident"))[0]!;
    await call("POST", `/api/incidents/${inc.id}/updates`, {
      status: "investigating",
      message: "We are looking into it.",
    });
    const pub = await call("GET", "/api/public/pages/example", undefined, null);
    expect(pub.body).toMatchObject({
      overall: "outage",
      incidents: [{ title: "api is down", updates: [{ status: "investigating" }] }],
    });
    const feed = await call("GET", "/api/public/pages/example/feed.xml", undefined, null);
    expect(feed.type).toContain("atom");
    expect(String(feed.body)).toContain("We are looking into it.");

    await w.advance(120);
    const csv = await call("GET", "/api/reports/csv");
    expect(String(csv.body).split("\r\n")[0]).toContain("Uptime %");
    const report = (await call("GET", "/api/reports")).body as {
      monitors: { name: string; percent: number }[];
    };
    expect(report.monitors.find((m) => m.name === "api")!.percent).toBeLessThan(100);
  });
});

describe("what each role gets to read", () => {
  it("gives the addresses and secrets that let someone act only to administrators", async () => {
    const w = await setup();
    const api = createApi(w.engine);
    const get = async (path: string, user: User) => {
      const r = await api({ method: "GET", path, query: new URLSearchParams(), user });
      expect(r.status).toBe(200);
      return JSON.stringify(r.body);
    };
    const shop = await w.engine.createMonitor({
      name: "shop",
      type: "http",
      target: "https://login:pw-secret@shop.example.com/health?key=query-secret",
      http: { headers: { authorization: "Bearer header-secret" }, method: "POST", body: "body-secret" },
    });
    const backup = await w.engine.createMonitor({ name: "backup", type: "heartbeat", target: "" });
    const token = w.engine.monitor(backup.id).heartbeatToken!;
    await w.store.put("user", {
      ...grace,
      notify: { email: true, ntfyTopic: "https://ntfy.sh/topic-secret" },
    });
    await w.store.put("channel", {
      id: "c-hook",
      name: "Hook",
      type: "webhook",
      target: "https://hooks.example.com/hook-secret",
      followUps: true,
      createdAt: "",
    });
    const sent = { at: "2026-03-03T00:00:00Z", subject: "s", ok: false, incidentId: null };
    const hook = "https://hooks.example.com/hook-secret";
    await w.store.put("delivery", {
      ...sent,
      id: "d1",
      channel: "Hook",
      channelType: "webhook",
      to: hook,
      error: `no answer from ${hook}`,
    });
    const reader = "reader-secret@example.com";
    await w.store.put("delivery", {
      ...sent,
      id: "d2",
      channel: reader,
      channelType: "user",
      to: reader,
      error: null,
    });

    const paths: [string, string[]][] = [
      ["/api/overview", ["pw-secret", "query-secret"]],
      ["/api/monitors", ["pw-secret", "query-secret", "header-secret", "body-secret", token]],
      [`/api/monitors/${shop.id}`, ["pw-secret", "query-secret", "header-secret", "body-secret"]],
      [`/api/monitors/${backup.id}`, [token]],
      ["/api/channels", ["hook-secret"]],
      ["/api/channels/c-hook", ["hook-secret"]],
      ["/api/users", ["topic-secret"]],
      ["/api/deliveries", ["hook-secret", "reader-secret"]],
    ];
    for (const [path, secrets] of paths) {
      const all = await get(path, admin);
      for (const s of secrets) expect(all, `${path} for an administrator`).toContain(s);
      for (const role of ["viewer", "responder"] as const) {
        const text = await get(path, { ...admin, id: "someone", role });
        for (const s of [...secrets, "secret"]) expect(text, `${path} for a ${role}`).not.toContain(s);
      }
    }
    // The rest stays: what is checked, and each person's own push topic.
    expect(await get("/api/overview", { ...admin, role: "viewer" })).toContain(
      "https://shop.example.com/health",
    );
    expect(await get("/api/users", { ...grace, role: "viewer" })).toContain("topic-secret");
    // Pausing answers with the monitor too, and responders may pause.
    const paused = await api({
      method: "POST",
      path: `/api/monitors/${backup.id}/pause`,
      query: new URLSearchParams(),
      user: { ...admin, id: "someone", role: "responder" },
    });
    expect(paused.status).toBe(200);
    expect(JSON.stringify(paused.body)).not.toContain(token);
  });

  it("keeps the login and the query of a URL out of what is shown", () => {
    for (const [from, to] of [
      ["https://a:b@x.example/p?k=1#f", "https://x.example/p"],
      ["https://a:b@c@x.example?k=1", "https://x.example"],
      ["https://x.example/@team/p", "https://x.example/@team/p"],
      ["db.internal:5432", "db.internal:5432"],
      ["", ""],
    ])
      expect(publicTarget(from!)).toBe(to);
  });
});

describe("branding", () => {
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const make = async (branding?: ConstructorParameters<typeof Engine>[0]["branding"]) => {
    const store = new MemoryStore();
    const engine = new Engine({
      store,
      publicUrl: "https://wk.example.com",
      sign: (d) => d,
      checker: async () => ({ ok: true, latencyMs: 1, message: "ok" }),
      notifier: { send: async () => {} },
      branding,
    });
    await engine.start();
    const api = createApi(engine);
    const call = (method: string, path: string, body?: unknown, user: User | null = admin) =>
      api({ method, path, query: new URLSearchParams(path.split("?")[1] ?? ""), body, user });
    return { store, engine, call };
  };

  it("takes saved over the installation's defaults over Watchkeeper's, and resets to the defaults", async () => {
    const { call, engine, store } = await make({ name: "Acme Watch", accent: "#0b7285" });
    expect((await call("GET", "/api/branding", undefined, null)).body).toMatchObject({
      name: "Acme Watch",
      accent: "#0b7285",
      tagline: "Uptime, on-call and status pages",
      customised: false,
      locked: false,
    });
    const viewer = { ...admin, id: "v", role: "viewer" as const };
    expect((await call("PUT", "/api/branding", { name: "x" }, viewer)).status).toBe(403);
    const bad = await call("PUT", "/api/branding", { accent: "teal", logo: "data:text/html;base64,PGI+" });
    expect(bad.status).toBe(400);
    expect((bad.body as { issues: { path: string[] }[] }).issues.map((i) => i.path[0]).sort()).toEqual([
      "accent",
      "logo",
    ]);
    expect((await call("PUT", "/api/branding", { name: "Ops desk", logo: png })).body).toMatchObject({
      name: "Ops desk",
      accent: "#0b7285",
      customised: true,
    });
    // Kept across a restart.
    const again = new Engine({ ...(engine as unknown as { o: object }).o, store } as never);
    await again.start();
    expect(again.branding.name).toBe("Ops desk");
    expect((await call("GET", "/api/overview")).body).toMatchObject({ name: "Ops desk" });

    const logo = await call("GET", "/api/branding/logo", undefined, null);
    expect(logo).toMatchObject({ status: 200, type: "image/png" });
    expect([...(logo.body as Uint8Array).slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);

    expect((await call("PUT", "/api/branding", { reset: true })).body).toMatchObject({
      name: "Acme Watch",
      logo: null,
      customised: false,
    });
    expect((await call("GET", "/api/branding/logo", undefined, null)).status).toBe(302);
  });

  it("cannot be changed when the installation locks it", async () => {
    const { call } = await make({ name: "Acme Watch", locked: true });
    expect((await call("PUT", "/api/branding", { name: "Mine" })).status).toBe(403);
    expect((await call("GET", "/api/branding")).body).toMatchObject({ name: "Acme Watch", locked: true });
  });
});
