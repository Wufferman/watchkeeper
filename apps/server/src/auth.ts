/**
 * Who is signed in: session cookies (httpOnly, SameSite=Lax) with a CSRF token for changes; passwords (Argon2id);
 * and sign-in through an OpenID Connect provider (code flow with PKCE, state and nonce), Atrium included.
 */
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import { ROLES, sameString, type Engine, type Role, type User } from "@watchkeeper/core";
import type { Config, OidcConfig } from "./config.js";
import { hashPassword, verifyPassword } from "./password.js";

const SESSION_DAYS = 14;
const b64 = (b: Buffer) => b.toString("base64url");
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export interface Auth {
  userOf(req: FastifyRequest): Promise<{ user: User; csrf: string } | null>;
  startSession(reply: FastifyReply, userId: string): Promise<string>;
}

export function registerAuth(
  app: FastifyInstance,
  engine: Engine,
  config: Config,
  opts: { oidc: OidcConfig | null; fetch?: typeof fetch },
): Auth {
  const store = engine.store;
  const cookie = config.cookieSecure ? "__Host-wk_session" : "wk_session";
  // Per-account limit on sign-in, so rotating X-Forwarded-For (which the per-address limit keys on behind a trusted
  // proxy) cannot turn into unlimited password guesses against one account.
  const loginTries = new Map<string, { n: number; until: number }>();
  const tooManyLogins = (email: string) => {
    const now = Date.now();
    const e = loginTries.get(email.toLowerCase());
    if (!e || e.until < now) {
      if (loginTries.size > 10_000) for (const [k, v] of loginTries) if (v.until < now) loginTries.delete(k);
      loginTries.set(email.toLowerCase(), { n: 1, until: now + 900_000 });
      return false;
    }
    e.n++;
    return e.n > 10;
  };

  async function startSession(reply: FastifyReply, userId: string) {
    const token = b64(randomBytes(32));
    const csrf = b64(randomBytes(24));
    const at = new Date();
    await store.put("session", {
      id: sha(token),
      userId,
      csrf,
      createdAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + SESSION_DAYS * 86_400_000).toISOString(),
    });
    reply.setCookie(cookie, token, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: config.cookieSecure,
      maxAge: SESSION_DAYS * 86400,
    });
    return csrf;
  }

  async function userOf(req: FastifyRequest) {
    const token = req.cookies[cookie];
    if (!token) return null;
    const s = await store.get("session", sha(token));
    if (!s || Date.parse(s.expiresAt) < Date.now()) return null;
    const user = await store.get("user", s.userId);
    return user ? { user, csrf: s.csrf } : null;
  }

  const view = (u: User) => {
    const { passwordHash: _, ...rest } = u;
    return { ...rest, hasPassword: !!u.passwordHash };
  };

  const setupNeeded = async () => config.allowSetup && (await store.all("user")).length === 0;

  app.get("/api/session", async (req) => {
    const s = await userOf(req);
    return {
      user: s ? view(s.user) : null,
      csrf: s?.csrf ?? null,
      setupNeeded: await setupNeeded(),
      sso: opts.oidc ? { name: opts.oidc.name, start: "/api/sso/start" } : null,
      name: engine.branding.name,
    };
  });

  const credentials = z.object({ email: z.email(), password: z.string().min(1).max(200) });

  app.post(
    "/api/setup",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!(await setupNeeded()))
        return reply.code(409).send({ error: "Watchkeeper is set up already; sign in instead" });
      const b = z
        .object({
          name: z.string().trim().min(1).max(120),
          email: z.email(),
          password: z.string().min(10, "must be at least 10 characters").max(200),
        })
        .safeParse(req.body);
      if (!b.success)
        return reply.code(400).send({ error: "The account is not valid", issues: b.error.issues });
      const user: User = {
        id: engine.id(),
        email: b.data.email,
        name: b.data.name,
        role: "admin",
        timezone: "UTC",
        notify: { email: true },
        passwordHash: await hashPassword(b.data.password),
        createdAt: new Date().toISOString(),
      };
      await store.put("user", user);
      const csrf = await startSession(reply, user.id);
      return { user: view(user), csrf };
    },
  );

  app.post(
    "/api/login",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const b = credentials.safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: "Give an email address and a password" });
      if (tooManyLogins(b.data.email))
        return reply
          .code(429)
          .header("retry-after", "900")
          .send({ error: "Too many sign-in attempts for this account. Try again in 15 minutes." });
      const u = (await store.all("user")).find((x) => x.email.toLowerCase() === b.data.email.toLowerCase());
      // The same answer and about the same time whether or not the account exists.
      const ok = u?.passwordHash
        ? await verifyPassword(u.passwordHash, b.data.password)
        : (await hashPassword(b.data.password), false);
      if (!u || !ok) return reply.code(401).send({ error: "The email address or password is wrong" });
      loginTries.delete(b.data.email.toLowerCase());
      const csrf = await startSession(reply, u.id);
      return { user: view(u), csrf };
    },
  );

  app.post("/api/logout", async (req, reply) => {
    const token = req.cookies[cookie];
    if (token) await store.remove("session", sha(token));
    reply.clearCookie(cookie, { path: "/" });
    return { ok: true };
  });

  app.put(
    "/api/me/password",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const s = await userOf(req);
      if (!s) return reply.code(401).send({ error: "Sign in first" });
      if (!sameString(String(req.headers["x-csrf-token"] ?? ""), s.csrf))
        return reply.code(403).send({ error: "Reload the page and try again" });
      const b = z
        .object({
          current: z.string().max(200).optional(),
          password: z.string().min(10, "must be at least 10 characters").max(200),
        })
        .safeParse(req.body);
      if (!b.success)
        return reply.code(400).send({ error: "The new password is not valid", issues: b.error.issues });
      if (s.user.passwordHash && !(await verifyPassword(s.user.passwordHash, b.data.current ?? "")))
        return reply.code(403).send({ error: "The current password is wrong" });
      await store.put("user", { ...s.user, passwordHash: await hashPassword(b.data.password) });
      return { ok: true };
    },
  );

  if (opts.oidc) registerOidc(app, engine, config, opts.oidc, startSession, opts.fetch ?? fetch);
  return { userOf, startSession };
}

function registerOidc(
  app: FastifyInstance,
  engine: Engine,
  config: Config,
  sso: OidcConfig,
  startSession: (reply: FastifyReply, userId: string) => Promise<string>,
  f: typeof fetch,
) {
  const store = engine.store;
  const redirectUri = new URL("/api/sso/callback", config.publicUrl).href;
  const flowCookie = config.cookieSecure ? "__Host-wk_sso" : "wk_sso";
  let discovery:
    | {
        doc: {
          issuer: string;
          authorization_endpoint: string;
          token_endpoint: string;
          jwks_uri: string;
          userinfo_endpoint?: string;
        };
        until: number;
      }
    | undefined;
  let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  const provider = async () => {
    if (discovery && discovery.until > Date.now()) return discovery.doc;
    const res = await f(`${sso.issuer}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${sso.name}'s discovery document answered ${res.status}`);
    const doc = (await res.json()) as NonNullable<typeof discovery>["doc"];
    discovery = { doc, until: Date.now() + 600_000 };
    jwks = createRemoteJWKSet(new URL(doc.jwks_uri));
    return doc;
  };

  const fail = (reply: FastifyReply, message: string) => {
    reply.clearCookie(flowCookie, { path: "/" });
    return reply.redirect(`/?sso_error=${encodeURIComponent(message)}`, 303);
  };

  app.get(
    "/api/sso/start",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const doc = await provider();
      const flow = {
        state: b64(randomBytes(24)),
        nonce: b64(randomBytes(24)),
        verifier: b64(randomBytes(32)),
      };
      const next = String((req.query as { next?: string }).next ?? "/");
      reply.setCookie(
        flowCookie,
        b64(Buffer.from(JSON.stringify({ ...flow, next: /^\/[\w\-/]*$/.test(next) ? next : "/" }))),
        {
          path: "/",
          httpOnly: true,
          sameSite: "lax",
          secure: config.cookieSecure,
          maxAge: 600,
        },
      );
      const to = new URL(doc.authorization_endpoint);
      for (const [k, v] of Object.entries({
        response_type: "code",
        client_id: sso.clientId,
        redirect_uri: redirectUri,
        scope: sso.scopes,
        state: flow.state,
        nonce: flow.nonce,
        code_challenge: b64(createHash("sha256").update(flow.verifier).digest()),
        code_challenge_method: "S256",
      }))
        to.searchParams.set(k, v);
      return reply.redirect(to.href, 303);
    },
  );

  app.get(
    "/api/sso/callback",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const q = req.query as Record<string, string | undefined>;
      let flow: { state: string; nonce: string; verifier: string; next: string };
      try {
        flow = JSON.parse(Buffer.from(req.cookies[flowCookie] ?? "", "base64url").toString("utf8"));
      } catch {
        return fail(reply, "This sign-in expired or was started in another browser. Try again.");
      }
      if (!flow?.state || q.state !== flow.state)
        return fail(reply, "This sign-in expired or was started in another browser. Try again.");
      if (q.error) return fail(reply, `${sso.name} refused the sign-in: ${q.error_description ?? q.error}`);
      if (!q.code) return fail(reply, `${sso.name} sent no authorization code.`);
      let claims: JWTPayload;
      try {
        const doc = await provider();
        const res = await f(doc.token_endpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code: q.code,
            redirect_uri: redirectUri,
            code_verifier: flow.verifier,
            client_id: sso.clientId,
            client_secret: sso.clientSecret,
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const body = (await res.json().catch(() => ({}))) as {
          id_token?: string;
          access_token?: string;
          error?: string;
          error_description?: string;
        };
        if (!res.ok || !body.id_token)
          throw new Error(
            `the token endpoint answered ${res.status}${body.error ? ` (${body.error_description ?? body.error})` : ""}`,
          );
        ({ payload: claims } = await jwtVerify(body.id_token, jwks!, {
          issuer: doc.issuer ?? sso.issuer,
          audience: sso.clientId,
          clockTolerance: 60,
        }));
        if (claims.nonce !== flow.nonce) throw new Error("the ID token's nonce does not match this sign-in");
        // Providers may put only "sub" in the ID token and the rest (email, name, roles) in userinfo: Atrium does,
        // as the OpenID Connect spec suggests for this flow. The userinfo answer must be about the same person.
        if (doc.userinfo_endpoint && body.access_token) {
          const info = await f(doc.userinfo_endpoint, {
            headers: { authorization: `Bearer ${body.access_token}`, accept: "application/json" },
            signal: AbortSignal.timeout(10_000),
          });
          if (!info.ok) throw new Error(`the userinfo endpoint answered ${info.status}`);
          const more = (await info.json()) as JWTPayload;
          if (more.sub !== claims.sub) throw new Error("the userinfo answer is about another person");
          claims = { ...claims, ...more };
        }
      } catch (e) {
        req.log.warn({ err: e }, "sign-in failed");
        return fail(reply, `Signing in with ${sso.name} failed: ${(e as Error).message}`);
      }

      const email = String(claims.email ?? "").toLowerCase();
      if (!email || claims.email_verified === false)
        return fail(reply, `${sso.name} did not send a verified email address.`);
      if (sso.allowedDomains.length && !sso.allowedDomains.includes(email.split("@")[1]!))
        return fail(reply, `Accounts from ${email.split("@")[1]} cannot sign in here.`);
      const role = roleFrom(claims, sso);
      const users = await store.all("user");
      let user = users.find((u) => u.email.toLowerCase() === email);
      if (!user) {
        if (!sso.createUsers && users.length)
          return fail(reply, `There is no account for ${email}; ask an administrator to add you.`);
        user = {
          id: engine.id(),
          email,
          name: String(claims.name ?? claims.preferred_username ?? email),
          // The very first person becomes the administrator.
          role: users.length ? (role ?? sso.defaultRole) : "admin",
          timezone: "UTC",
          notify: { email: true },
          passwordHash: null,
          createdAt: new Date().toISOString(),
        };
      } else if (
        role &&
        role !== user.role &&
        !(user.role === "admin" && users.filter((u) => u.role === "admin").length === 1)
      )
        user = { ...user, role };
      await store.put("user", user);
      await startSession(reply, user.id);
      reply.clearCookie(flowCookie, { path: "/" });
      return reply.redirect(flow.next || "/", 303);
    },
  );
}

/** The highest Watchkeeper role named in the role claim (after the role map), or null. */
export function roleFrom(claims: JWTPayload, sso: Pick<OidcConfig, "roleClaim" | "roleMap">): Role | null {
  if (!sso.roleClaim) return null;
  const raw = claims[sso.roleClaim];
  const values = (Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [])
    .map(String)
    .map((v) => sso.roleMap[v] ?? v);
  // ROLES runs from the most to the least access.
  for (const r of ROLES) if (values.includes(r)) return r;
  return null;
}
