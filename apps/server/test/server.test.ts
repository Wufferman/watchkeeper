import { createServer, type Server } from "node:http";
import { createServer as createTcp, type Server as TcpServer } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MemoryStore, type Store } from "@watchkeeper/core";
import { buildApp } from "../src/app.js";
import { runCheck } from "../src/checks.js";
import { loadConfig } from "../src/config.js";
import { openStore, type SqlStore } from "../src/sqlstore.js";

let target: Server;
let targetUrl: string;
let healthy = true;
const hooks: unknown[] = [];

beforeAll(async () => {
  target = createServer((req, res) => {
    if (req.url === "/hook") {
      let b = "";
      req.on("data", (d) => (b += d));
      req.on("end", () => {
        hooks.push(JSON.parse(b));
        res.end("ok");
      });
      return;
    }
    if (req.url === "/redirect") return res.writeHead(302, { location: "/health" }).end();
    if (req.url === "/health") {
      res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ status: healthy ? "ok" : "down" }));
    }
    res.end("<h1>Welcome to the shop</h1>");
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  targetUrl = `http://127.0.0.1:${(target.address() as { port: number }).port}`;
});
afterAll(() => target.close());

describe("checks", () => {
  const signal = () => AbortSignal.timeout(5000);
  it("checks HTTP status, keywords, redirects and health bodies", async () => {
    expect(
      await runCheck(
        {
          id: "a",
          type: "http",
          target: `${targetUrl}/`,
          timeoutSeconds: 5,
          http: { keyword: "shop" } as never,
        },
        signal(),
      ),
    ).toMatchObject({ ok: true });
    expect(
      await runCheck(
        {
          id: "a",
          type: "http",
          target: `${targetUrl}/`,
          timeoutSeconds: 5,
          http: { keyword: "cart" } as never,
        },
        signal(),
      ),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining('does not contain "cart"'),
    });
    expect(
      await runCheck(
        {
          id: "a",
          type: "http",
          target: `${targetUrl}/redirect`,
          timeoutSeconds: 5,
          http: { health: true } as never,
        },
        signal(),
      ),
    ).toMatchObject({ ok: true });
    healthy = false;
    expect(
      await runCheck(
        {
          id: "a",
          type: "http",
          target: `${targetUrl}/health`,
          timeoutSeconds: 5,
          http: { health: true, expectStatus: "200-599" } as never,
        },
        signal(),
      ),
    ).toMatchObject({
      ok: false,
      message: "The health endpoint says down",
    });
    healthy = true;
  });
  it("checks TCP ports", async () => {
    const tcp: TcpServer = createTcp((s) => s.end());
    await new Promise<void>((r) => tcp.listen(0, "127.0.0.1", r));
    const port = (tcp.address() as { port: number }).port;
    expect(
      await runCheck({ id: "t", type: "tcp", target: `127.0.0.1:${port}`, timeoutSeconds: 5 }, signal()),
    ).toMatchObject({ ok: true });
    tcp.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(
      await runCheck({ id: "t", type: "tcp", target: `127.0.0.1:${port}`, timeoutSeconds: 5 }, signal()),
    ).toMatchObject({ ok: false, message: "The connection was refused" });
  });
});

/** The same behaviour from both stores. */
describe.each([
  ["memory", async () => new MemoryStore() as Store],
  ["sqlite", async () => (await openStore("sqlite::memory:")) as Store],
])("%s store", (_name, make) => {
  it("keeps documents, results and rollups", async () => {
    const s = await make();
    await s.put("meta", { id: "x", value: { a: 1 } });
    expect(await s.get("meta", "x")).toEqual({ id: "x", value: { a: 1 } });
    await s.put("meta", { id: "x", value: 2 });
    expect((await s.all("meta")).map((m) => m.value)).toEqual([2]);
    await s.remove("meta", "x");
    expect(await s.get("meta", "x")).toBeUndefined();
    await s.addResults([
      {
        monitorId: "m",
        at: "2026-01-01T10:00:00.000Z",
        location: "local",
        ok: true,
        latencyMs: 5,
        message: "ok",
      },
      {
        monitorId: "m",
        at: "2026-01-01T10:01:00.000Z",
        location: "local",
        ok: false,
        latencyMs: null,
        message: "no",
      },
    ]);
    expect(
      (await s.results("m", "2026-01-01T10:00:30.000Z", "2026-01-02T00:00:00.000Z")).map((r) => r.ok),
    ).toEqual([false]);
    const r = {
      monitorId: "m",
      hour: "2026-01-01T10:00:00.000Z",
      total: 1,
      up: 1,
      latencySum: 5,
      latencyMax: 5,
      downSeconds: 3000,
    };
    await s.addRollup(r);
    await s.addRollup({ ...r, latencyMax: 9, downSeconds: 1000 });
    expect(await s.rollups(["m"], "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z")).toEqual([
      { ...r, total: 2, up: 2, latencySum: 10, latencyMax: 9, downSeconds: 3600 },
    ]);
    await s.prune({ results: "2026-01-01T10:00:30.000Z", rollups: "2026-01-02T00:00:00.000Z" });
    expect(await s.results("m", "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z")).toHaveLength(1);
    expect(await s.rollups([], "2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z")).toHaveLength(0);
  });
});

describe("the server", () => {
  let store: SqlStore;
  let app: Awaited<ReturnType<typeof buildApp>>["app"];
  let engine: Awaited<ReturnType<typeof buildApp>>["engine"];
  let cookie = "";
  let csrf = "";

  const call = async (method: string, url: string, body?: unknown, extra: Record<string, string> = {}) => {
    const res = await app.inject({
      method: method as "GET",
      url,
      payload: body as never,
      headers: { cookie, "x-csrf-token": csrf, ...extra },
    });
    return {
      status: res.statusCode,
      body: res.headers["content-type"]?.includes("json") ? res.json() : res.body,
      headers: res.headers,
    };
  };

  beforeAll(async () => {
    const config = loadConfig({
      WATCHKEEPER_URL: "http://wk.localhost",
      WATCHKEEPER_DATA_DIR: mkdtempSync(join(tmpdir(), "wk-")),
    });
    store = await openStore("sqlite::memory:");
    ({ app, engine } = await buildApp({ config, store }));
  });
  afterAll(async () => {
    await app.close();
    await store.close();
  });

  it("lets the first visitor create the administrator, and only once", async () => {
    expect((await call("GET", "/api/session")).body).toMatchObject({ user: null, setupNeeded: true });
    const res = await app.inject({
      method: "POST",
      url: "/api/setup",
      payload: { name: "Ada", email: "ada@example.com", password: "correct horse battery" },
    });
    expect(res.statusCode).toBe(200);
    cookie = String(res.headers["set-cookie"]).split(";")[0]!;
    csrf = res.json().csrf;
    expect(
      (await call("POST", "/api/setup", { name: "Eve", email: "eve@example.com", password: "0123456789ab" }))
        .status,
    ).toBe(409);
    expect((await call("GET", "/api/session")).body).toMatchObject({
      user: { role: "admin" },
      setupNeeded: false,
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      payload: { email: "ada@example.com", password: "wrong password" },
    });
    expect(login.statusCode).toBe(401);
  });

  it("stops a brute force against one account, whatever address it claims", async () => {
    const guess = (xff: string) =>
      app.inject({
        method: "POST",
        url: "/api/login",
        headers: { "x-forwarded-for": xff },
        payload: { email: "nemo@example.com", password: "nope" },
      });
    // Ten wrong guesses, each from a different claimed address, are let through to the password check; the
    // eleventh is refused for the account, so rotating the forwarded address does not buy more attempts.
    for (let i = 0; i < 10; i++) expect((await guess(`10.0.0.${i}`)).statusCode).not.toBe(429);
    expect((await guess("10.0.0.99")).statusCode).toBe(429);
  });

  it("refuses a change without the CSRF token", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/monitors",
      payload: { name: "x", type: "tcp", target: "a:1" },
      headers: { cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("tells a webhook channel about an outage, with an acknowledgement link", async () => {
    const ch = await call("POST", "/api/channels", {
      name: "Hook",
      type: "webhook",
      target: `${targetUrl}/hook`,
    });
    expect(ch.status).toBe(201);
    const m = await call("POST", "/api/monitors", {
      name: "Shop",
      type: "http",
      target: `${targetUrl}/health`,
      confirmations: 1,
      http: { health: true, expectStatus: "200-599" },
    });
    expect(m.status).toBe(201);
    await engine.checkNow(m.body.id);
    expect(engine.state(m.body.id).status).toBe("up");
    healthy = false;
    await engine.checkNow(m.body.id);
    expect(engine.state(m.body.id).status).toBe("down");
    expect(hooks.at(-1)).toMatchObject({
      kind: "down",
      incident: { number: 1, status: "open" },
      monitor: { name: "Shop" },
    });
    const inc = (await call("GET", "/api/incidents?status=active")).body[0];
    const link = engine.ackLink(inc.id, (await call("GET", "/api/session")).body.user.id);
    const path = new URL(link).pathname.replace(/^\/ack\//, "/api/ack/");
    // Opening the link (as a mail scanner would) changes nothing; posting it acknowledges.
    expect((await app.inject({ method: "GET", url: path })).json()).toMatchObject({ status: "open" });
    expect((await app.inject({ method: "POST", url: path })).json()).toMatchObject({
      status: "acknowledged",
    });
    healthy = true;
    await engine.checkNow(m.body.id);
    expect((await call("GET", `/api/incidents/${inc.id}`)).body).toMatchObject({ status: "resolved" });
    expect(hooks.at(-1)).toMatchObject({ kind: "resolved" });
  });

  it("takes heartbeats over HTTP", async () => {
    const m = await call("POST", "/api/monitors", {
      name: "Backup",
      type: "heartbeat",
      intervalSeconds: 3600,
    });
    const url = new URL(m.body.heartbeatUrl).pathname;
    const res = await app.inject({
      method: "POST",
      url,
      payload: "backup finished",
      headers: { "content-type": "text/plain" },
    });
    expect(res.statusCode).toBe(200);
    expect(engine.state(m.body.id)).toMatchObject({ status: "up", message: "Ping: backup finished" });
    expect((await app.inject({ method: "GET", url: "/api/heartbeat/unknown" })).statusCode).toBe(404);
  });

  it("serves a public status page without signing in", async () => {
    const mons = (await call("GET", "/api/monitors")).body as { id: string; name: string }[];
    const shop = mons.find((m) => m.name === "Shop")!;
    expect(
      (
        await call("POST", "/api/pages", {
          title: "Shop status",
          slug: "shop",
          components: [{ monitorId: shop.id }],
        })
      ).status,
    ).toBe(201);
    const pub = await app.inject({ method: "GET", url: "/api/public/pages/shop" });
    expect(pub.json()).toMatchObject({
      overall: "operational",
      groups: [{ components: [{ label: "Shop", status: "operational" }] }],
    });
    expect((await app.inject({ method: "GET", url: "/api/overview" })).statusCode).toBe(401);
  });

  it("takes results from a probe with its token", async () => {
    const p = await call("POST", "/api/probes", { name: "Frankfurt", location: "eu-central" });
    expect(p.body.token).toMatch(/^wkp_/);
    const m = await call("POST", "/api/monitors", {
      name: "Remote",
      type: "tcp",
      target: "example.com:443",
      locations: [p.body.id],
    });
    const jobs = await app.inject({
      method: "GET",
      url: "/api/probe/jobs",
      headers: { authorization: `Bearer ${p.body.token}` },
    });
    expect(jobs.json().monitors.map((x: { name: string }) => x.name)).toEqual(["Remote"]);
    const res = await app.inject({
      method: "POST",
      url: "/api/probe/results",
      headers: { authorization: `Bearer ${p.body.token}` },
      payload: {
        results: [
          { monitorId: m.body.id, at: new Date().toISOString(), ok: true, latencyMs: 12, message: "open" },
        ],
      },
    });
    expect(res.json()).toEqual({ accepted: 1 });
    expect(engine.state(m.body.id).status).toBe("up");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/probe/jobs",
          headers: { authorization: "Bearer wkp_nope" },
        })
      ).statusCode,
    ).toBe(401);
  });
});

describe("branding from the environment", () => {
  it("reads BRAND_* and names a bad one", () => {
    const dir = mkdtempSync(join(tmpdir(), "wk-brand-"));
    const logo = join(dir, "logo.svg");
    writeFileSync(logo, "<svg xmlns='http://www.w3.org/2000/svg'/>");
    const c = loadConfig({
      BRAND_NAME: "Acme Watch",
      BRAND_ACCENT: "#0B7285",
      BRAND_LOGO_FILE: logo,
      BRAND_LOCKED: "1",
    });
    expect(c.branding).toMatchObject({ name: "Acme Watch", accent: "#0B7285", locked: true });
    expect(c.branding.logo).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(loadConfig({}).branding).toMatchObject({ locked: false, name: undefined });
    expect(() => loadConfig({ BRAND_ACCENT: "teal" })).toThrow(/BRAND_ACCENT/);
    expect(() => loadConfig({ BRAND_LOGO_FILE: join(dir, "logo.gif") })).toThrow(/BRAND_LOGO_FILE/);
  });
});
