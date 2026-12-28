import { createServer, type Server } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openStore, type SqlStore } from "../src/sqlstore.js";

// A provider that behaves like Atrium (and the OpenID Connect spec for the code flow): the ID token holds only
// "sub"; email, name and roles come from userinfo, roles only for the "roles" scope.
const people: Record<string, { email: string; name: string; roles: string[] }> = {
  "u-ada": { email: "ada@example.com", name: "Ada", roles: ["admin"] },
  "u-bob": { email: "Bob@Example.com", name: "Bob", roles: ["responder"] },
  "u-cy": { email: "cy@example.com", name: "Cy", roles: [] },
};
let provider: Server;
let issuer: string;
const codes = new Map<string, { sub: string; nonce: string; scope: string }>();
const tokens = new Map<string, { sub: string; scope: string }>();
let lastScope = "";
let userinfoSub: string | null = null;

let store: SqlStore;
let app: Awaited<ReturnType<typeof buildApp>>["app"];

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" };
  provider = createServer(async (req, res) => {
    const url = new URL(req.url!, issuer);
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/.well-known/openid-configuration")
      return json(200, {
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        userinfo_endpoint: `${issuer}/me`,
      });
    if (url.pathname === "/jwks") return json(200, { keys: [jwk] });
    if (url.pathname === "/token") {
      let raw = "";
      for await (const c of req) raw += c;
      const form = new URLSearchParams(raw);
      const code = codes.get(form.get("code") ?? "");
      if (!code || form.get("client_id") !== "watchkeeper") return json(400, { error: "invalid_grant" });
      const idToken = await new SignJWT({ nonce: code.nonce })
        .setProtectedHeader({ alg: "ES256", kid: "k1" })
        .setIssuer(issuer)
        .setAudience("watchkeeper")
        .setSubject(code.sub)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      const at = `at-${Math.random()}`;
      tokens.set(at, { sub: code.sub, scope: code.scope });
      return json(200, { id_token: idToken, access_token: at, token_type: "Bearer" });
    }
    if (url.pathname === "/me") {
      const t = tokens.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!t) return json(401, { error: "invalid_token" });
      const p = people[t.sub]!;
      return json(200, {
        sub: userinfoSub ?? t.sub,
        email: p.email,
        email_verified: true,
        name: p.name,
        ...(t.scope.split(" ").includes("roles") ? { roles: p.roles } : {}),
      });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
  issuer = `http://127.0.0.1:${(provider.address() as { port: number }).port}`;

  const config = loadConfig({
    WATCHKEEPER_URL: "http://wk.localhost",
    WATCHKEEPER_DATA_DIR: mkdtempSync(join(tmpdir(), "wk-sso-")),
    OIDC_ISSUER: issuer,
    OIDC_NAME: "Atrium",
    OIDC_CLIENT_ID: "watchkeeper",
    OIDC_CLIENT_SECRET: "s3cret",
    OIDC_ROLE_CLAIM: "roles",
    OIDC_SCOPES: "openid email profile roles",
  });
  store = await openStore("sqlite::memory:");
  ({ app } = await buildApp({ config, store }));
});

afterAll(async () => {
  await app.close();
  await store.close();
  provider.close();
});

/** Runs a whole sign-in for `sub`; returns the callback's answer and the session cookie. */
async function signIn(sub: string) {
  const start = await app.inject({ url: "/api/sso/start" });
  expect(start.statusCode).toBe(303);
  const to = new URL(start.headers.location as string);
  lastScope = to.searchParams.get("scope") ?? "";
  const code = `c-${Math.random()}`;
  codes.set(code, { sub, nonce: to.searchParams.get("nonce")!, scope: lastScope });
  const flow = [start.headers["set-cookie"]]
    .flat()
    .find((c) => c?.startsWith("wk_sso="))!
    .split(";")[0]!;
  const back = await app.inject({
    url: `/api/sso/callback?${new URLSearchParams({ code, state: to.searchParams.get("state")! })}`,
    headers: { cookie: flow },
  });
  const session = [back.headers["set-cookie"]]
    .flat()
    .find((c) => c?.startsWith("wk_session="))
    ?.split(";")[0];
  return { back, session };
}

const users = async () =>
  (await store.all("user")).map((u) => ({ email: u.email, name: u.name, role: u.role }));

describe("sign-in through an OpenID Connect provider that sends the person in userinfo (Atrium)", () => {
  it("asks for the configured scopes, roles included", async () => {
    await signIn("u-ada");
    expect(lastScope).toBe("openid email profile roles");
  });

  it("creates the account at the first sign-in, from userinfo, and signs the person in", async () => {
    expect(await users()).toEqual([{ email: "ada@example.com", name: "Ada", role: "admin" }]);
    const { back, session } = await signIn("u-bob");
    expect(back.statusCode).toBe(303);
    expect(back.headers.location).toBe("/");
    expect(session).toBeTruthy();
    const me = await app.inject({ url: "/api/session", headers: { cookie: session! } });
    expect(me.json().user).toMatchObject({ email: "bob@example.com", name: "Bob", role: "responder" });
    expect(await users()).toContainEqual({ email: "bob@example.com", name: "Bob", role: "responder" });
  });

  it("gives a person without a role in the claim the default role, and signs them in again without a new account", async () => {
    await signIn("u-cy");
    await signIn("u-cy");
    expect((await users()).filter((u) => u.email === "cy@example.com")).toEqual([
      { email: "cy@example.com", name: "Cy", role: "viewer" },
    ]);
  });

  it("refuses a userinfo answer about someone else", async () => {
    userinfoSub = "u-mallory";
    const { back, session } = await signIn("u-bob");
    userinfoSub = null;
    expect(session).toBeUndefined();
    expect(decodeURIComponent(back.headers.location as string)).toContain(
      "the userinfo answer is about another person",
    );
  });
});
