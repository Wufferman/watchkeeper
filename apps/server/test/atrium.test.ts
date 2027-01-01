import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateManifest } from "@atrium/contract";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Engine, Incident } from "@watchkeeper/core";
import { buildApp, VERSION } from "../src/app.js";
import { proposalOf, watchkeeperManifest, withAtrium } from "../src/atrium.js";
import { loadConfig } from "../src/config.js";
import { openStore, type SqlStore } from "../src/sqlstore.js";

const ATRIUM = "https://atrium.example.com";
const config = () =>
  loadConfig({
    WATCHKEEPER_URL: "https://wk.example.com",
    WATCHKEEPER_DATA_DIR: mkdtempSync(join(tmpdir(), "wk-")),
  });

describe("the manifest", () => {
  it("follows Atrium's contract", () => {
    const r = validateManifest(watchkeeperManifest(config(), VERSION));
    expect(r.issues).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe("services from inventory.services@1", () => {
  it("checks a health URL first, then an http URL, then a port", () => {
    expect(
      proposalOf("archlens", {
        id: "a",
        name: "Shop",
        url: "https://shop.example.com",
        health: "https://shop.example.com/health",
        dependsOn: ["b"],
      }),
    ).toMatchObject({
      type: "http",
      target: "https://shop.example.com/health",
      health: true,
      dependsOnRefs: ["b"],
    });
    expect(
      proposalOf("archlens", {
        id: "b",
        name: "DB",
        url: "postgres://db.internal:5432/shop",
        environment: "staging",
      }),
    ).toMatchObject({
      type: "tcp",
      target: "db.internal:5432",
      name: "DB (staging)",
    });
    expect(proposalOf("archlens", { id: "c", name: "Thing" })).toBeNull();
    expect(proposalOf("archlens", { id: "d", name: "Odd", url: "not a url" })).toBeNull();
  });
});

describe("Watchkeeper connected to Atrium", () => {
  let app: Awaited<ReturnType<typeof buildApp>>["app"];
  let engine: Engine;
  let store: SqlStore;
  let key: CryptoKey;
  const recorded: unknown[] = [];
  let wk: Awaited<ReturnType<typeof withAtrium>>;
  const host = () => wk.options.host!;

  const token = (scope: string, cap: string, person?: { email: string; roles: string[] }) =>
    new SignJWT({
      scope,
      client_id: "archlens",
      cap,
      ...(person ? { act: { sub: "atrium" }, ...person } : {}),
    })
      .setProtectedHeader({ alg: "ML-DSA-65", typ: "at+jwt", kid: "k" })
      .setIssuer(`${ATRIUM}/oidc`)
      .setAudience("watchkeeper")
      .setSubject("archlens")
      .setExpirationTime("5m")
      .sign(key);

  // Atrium's broker and two providers, as the SDK sees them.
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const json = (b: unknown, status = 200) =>
      new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    const provider = (id: string, href: string, scope: string) => ({
      id,
      name: id,
      baseUrl: `https://${id}.example.com`,
      href,
      scope,
    });
    if (url.pathname === "/api/broker/providers") {
      const cap = url.searchParams.get("capability");
      return json({
        providers:
          cap === "inventory.services@1"
            ? [provider("archlens", "/api/atrium/services", "inventory:read")]
            : cap === "incident.create@1"
              ? [provider("fathom", "/api/atrium/incidents", "incident:write")]
              : [],
      });
    }
    if (url.pathname === "/api/broker/token") {
      const { capability } = JSON.parse(String(init?.body)) as { capability: string };
      const p =
        capability === "incident.create@1"
          ? provider("fathom", "/api/atrium/incidents", "incident:write")
          : provider("archlens", "/api/atrium/services", "inventory:read");
      return json({ access_token: "t", expires_in: 300, provider: p });
    }
    if (url.host === "archlens.example.com")
      return json({
        services: [
          { id: "web", name: "Web shop", group: "Shop", url: "https://shop.example.com", dependsOn: ["db"] },
          {
            id: "db",
            name: "Orders DB",
            kind: "store",
            group: "Shop",
            url: "postgres://db.internal:5432",
            dependsOn: [],
          },
          { id: "idea", name: "Not deployed", dependsOn: [] },
        ],
      });
    if (url.host === "fathom.example.com") {
      recorded.push(JSON.parse(String(init?.body)));
      return json({ id: "INC-7", url: "https://fathom.example.com/incidents/INC-7", created: true });
    }
    return json({ error: "unexpected" }, 404);
  };

  beforeAll(async () => {
    const pair = await generateKeyPair("ML-DSA-65");
    key = pair.privateKey as CryptoKey;
    const jwks = createLocalJWKSet({
      keys: [{ ...(await exportJWK(pair.publicKey)), alg: "ML-DSA-65", kid: "k" }],
    });
    const c = config();
    wk = await withAtrium(
      c,
      VERSION,
      { ATRIUM_URL: ATRIUM, ATRIUM_CLIENT_SECRET: "s".repeat(43) },
      { fetch: fakeFetch, jwks },
    );
    expect(c.oidc).toMatchObject({ issuer: `${ATRIUM}/oidc`, clientId: "watchkeeper", roleClaim: "roles" });
    store = await openStore("sqlite::memory:");
    ({ app, engine } = await buildApp({ config: c, store, ...wk.options }));
  });
  afterAll(async () => {
    await app.close();
    await store.close();
  });

  it("serves its manifest and lets Atrium frame it", async () => {
    const res = await app.inject("/.well-known/atrium.json");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: "watchkeeper",
      provides: [
        { capability: "uptime.status@1" },
        { capability: "search@1" },
        { capability: "attention@1" },
      ],
    });
    const health = await app.inject("/api/health");
    expect(health.headers["content-security-policy"]).toContain(`frame-ancestors 'self' ${ATRIUM}`);
    // HTTPS is the reverse proxy's decision: the app never pins browsers to it.
    expect(health.headers["strict-transport-security"]).toBeUndefined();
  });

  it("answers search@1 with monitors, incidents and pages, for people with a Watchkeeper role", async () => {
    expect((await app.inject("/api/atrium/search?q=shop")).statusCode).toBe(401);
    const made = [
      await engine.createMonitor({
        name: "Checkout API",
        type: "http",
        target: "https://shop.example.com/api",
      }),
      await engine.createMonitor({ name: "Intranet", type: "http", target: "https://intra.example.com" }),
    ];
    const ask = async (q: string, person?: { email: string; roles: string[] }) =>
      app.inject({
        url: `/api/atrium/search?q=${encodeURIComponent(q)}`,
        headers: { authorization: `Bearer ${await token("search", "search@1", person)}` },
      });
    const res = await ask("shop");
    expect(res.statusCode).toBe(200);
    expect(res.json().results).toEqual([
      {
        title: "Checkout API",
        url: expect.stringMatching(/^https:\/\/wk\.example\.com\/monitors\//),
        type: "monitor",
        snippet: "Waiting for a check · HTTP · https://shop.example.com/api",
      },
    ]);
    // Every word must match, anywhere in the record.
    expect((await ask("checkout intra")).json().results).toEqual([]);
    expect((await ask("intra")).json().results.map((r: { title: string }) => r.title)).toEqual(["Intranet"]);
    // A person with a role finds the same; one without a Watchkeeper role finds nothing.
    expect((await ask("shop", { email: "v@example.com", roles: ["viewer"] })).json().results).toHaveLength(1);
    expect((await ask("shop", { email: "x@example.com", roles: [] })).json().results).toEqual([]);
    expect((await ask("")).statusCode).toBe(400);
    for (const m of made) await engine.deleteMonitor(m.id);
  });

  it("answers attention@1 with the incidents that are not resolved", async () => {
    const inc = await engine.createIncident(
      { title: "Checkout is slow", severity: "major", monitorIds: [] },
      "test",
    );
    const ask = async (roles: string[]) =>
      (
        await app.inject({
          url: "/api/atrium/attention",
          headers: {
            authorization: `Bearer ${await token("attention", "attention@1", { email: "v@example.com", roles })}`,
          },
        })
      ).json();
    expect((await app.inject("/api/atrium/attention")).statusCode).toBe(401);
    expect(await ask([])).toEqual({ items: [] });
    expect(await ask(["viewer"])).toEqual({
      items: [
        {
          title: `#${inc.number} Checkout is slow`,
          url: `/incidents/${inc.id}`,
          severity: "high",
          detail: "Nobody has taken it yet",
          since: inc.openedAt,
        },
      ],
    });
    await engine.resolve(inc.id, { id: "u", name: "Vera" } as Parameters<typeof engine.resolve>[1]);
    expect(await ask(["viewer"])).toEqual({ items: [] });
  });

  it("answers uptime.status@1 only with a token for its scope", async () => {
    expect((await app.inject("/api/atrium/uptime")).statusCode).toBe(401);
    const wrong = await app.inject({
      url: "/api/atrium/uptime",
      headers: { authorization: `Bearer ${await token("inventory:read", "uptime.status@1")}` },
    });
    expect(wrong.statusCode).toBe(401);
    await engine.createMonitor({
      name: "Shop",
      type: "http",
      target: "https://shop.example.com",
      source: { system: "archlens", ref: "web" },
    });
    await engine.createMonitor({ name: "Intranet", type: "http", target: "https://intra.example.com" });
    const auth = { authorization: `Bearer ${await token("uptime:read", "uptime.status@1")}` };
    const all = await app.inject({ url: "/api/atrium/uptime", headers: auth });
    expect(all.statusCode).toBe(200);
    expect(all.json()).toMatchObject({ status: "unknown", incidents: [] });
    expect(all.json().monitors).toHaveLength(2);
    const mine = await app.inject({ url: "/api/atrium/uptime?system=archlens&ref=web", headers: auth });
    expect(mine.json().monitors).toMatchObject([
      {
        name: "Shop",
        status: "pending",
        source: { system: "archlens", ref: "web" },
        link: expect.stringMatching(/^https:\/\/wk\.example\.com\/monitors\//),
      },
    ]);
  });

  it("proposes monitors from archlens's services, with dependencies", async () => {
    const list = await host().discover!();
    expect(list).toEqual([
      expect.objectContaining({
        system: "archlens",
        ref: "web",
        type: "http",
        target: "https://shop.example.com/",
        dependsOnRefs: ["db"],
      }),
      expect.objectContaining({ system: "archlens", ref: "db", type: "tcp", target: "db.internal:5432" }),
    ]);
  });

  it("records an incident in Fathom through incident.create@1", async () => {
    const inc = {
      id: "i1",
      number: 1,
      title: "Shop is down",
      severity: "major",
      status: "open",
      openedAt: new Date().toISOString(),
      monitorIds: [],
      timeline: [{ at: new Date().toISOString(), kind: "opened", text: "Shop stopped answering" }],
      links: [],
    } as unknown as Incident;
    expect(await host().recordIncident!(inc)).toEqual({
      system: "fathom",
      ref: "INC-7",
      url: "https://fathom.example.com/incidents/INC-7",
    });
    expect(recorded[0]).toMatchObject({
      title: "Shop is down",
      severity: "major",
      description: "Shop stopped answering",
      source: { system: "watchkeeper", ref: "i1", url: "https://wk.example.com/incidents/i1" },
    });
  });

  it("offers MCP tools by the person's role", async () => {
    const list = async (roles: string[]) => {
      const res = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: {
          authorization: `Bearer ${await token("mcp", "mcp", { email: "ada@example.com", roles })}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
    };
    expect(await list(["viewer"])).toEqual(["status", "list_monitors", "list_incidents", "get_incident"]);
    expect(await list(["responder"])).toContain("acknowledge_incident");
    expect(await list([])).toEqual([]);
  });

  it("lets MCP change incidents only as a responder, and answers in names and numbers", async () => {
    const call = async (roles: string[], name: string, args: unknown = {}) => {
      const r = (
        await app.inject({
          method: "POST",
          url: "/mcp",
          headers: {
            authorization: `Bearer ${await token("mcp", "mcp", { email: "mcp@example.com", roles })}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        })
      ).json() as {
        error?: { message: string };
        result?: { isError?: boolean; content: { text: string }[] };
      };
      return {
        error: !!(r.error ?? r.result?.isError),
        text: String(r.error?.message ?? r.result!.content[0]!.text),
      };
    };
    const me = {
      id: "u-mcp",
      email: "mcp@example.com",
      name: "Mia",
      role: "responder",
      createdAt: new Date().toISOString(),
    };
    await store.put("user", me as never);
    const monitor = await engine.createMonitor({
      name: "Ledger",
      type: "http",
      target: "https://joe:s3cret@ledger.example.com/health",
    } as never);
    const inc = await engine.createIncident(
      { title: "Ledger is slow", severity: "major", monitorIds: [monitor.id] },
      me.id,
    );
    const ref = { incident: `#${inc.number}` };

    for (const [name, args] of [
      ["acknowledge_incident", ref],
      ["add_incident_note", { ...ref, text: "no" }],
      ["resolve_incident", { incident: inc.id }],
    ] as const)
      for (const roles of [["viewer"], []]) expect((await call(roles, name, args)).error).toBe(true);
    const same = (await store.all("incident")).find((i) => i.id === inc.id)!;
    expect(same.status).toBe("open");
    expect(same.timeline.some((t) => t.kind === "note")).toBe(false);

    expect((await call(["responder"], "acknowledge_incident", ref)).text).toContain("is acknowledged");
    await call(["responder"], "add_incident_note", { ...ref, text: "A full disk on the replica" });
    const found = await call(["viewer"], "list_incidents", { query: "disk ledger" });
    expect(found.text).toMatch(/^1 incident\./);
    expect(found.text).toContain(`#${inc.number} Ledger is slow | acknowledged, major`);
    expect(found.text).toContain("monitors: Ledger");
    expect((await call(["viewer"], "get_incident", ref)).text).toContain("Acknowledged by Mia");
    expect((await call(["viewer"], "get_incident", { incident: "9999" })).text).toContain(
      `Active now: #${inc.number} Ledger is slow`,
    );
    const monitors = await call(["viewer"], "list_monitors", { query: "ledger" });
    expect(monitors.text).toContain("https://ledger.example.com/health");
    expect(monitors.text).not.toContain("s3cret");
    expect((await call(["viewer"], "status")).text).toContain("Active incidents:");
  });
});
