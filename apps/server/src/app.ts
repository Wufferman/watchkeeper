import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import staticFiles from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import {
  createApi,
  Engine,
  sameString,
  type ApiHost,
  type Checker,
  type EngineEvent,
  type Message,
  type Notifier,
} from "@watchkeeper/core";
import { hashPassword, registerAuth } from "./auth.js";
import { runCheck } from "./checks.js";
import type { Config } from "./config.js";
import { createNotifier } from "./notifier.js";
import type { SqlStore } from "./sqlstore.js";

export const VERSION = "0.1.0";

/** Paths that change things without a session (each carries its own secret) and so need no CSRF token. */
const NO_CSRF = /^\/api\/(public|heartbeat|probe|ack)\//;

export interface AppOptions {
  config: Config;
  store: SqlStore;
  checker?: Checker;
  notifier?: Notifier;
  logger?: boolean;
  /** Extra host features (Atrium). */
  host?: ApiHost;
  onEvent?: (e: EngineEvent) => void | Promise<void>;
  /** Registers more routes (Atrium's endpoints) before the API. */
  extend?: (app: FastifyInstance, engine: Engine) => Promise<void> | void;
  fetch?: typeof fetch;
  /** Sends a message through Atrium's notify@1, for channels of type "atrium". */
  atriumNotify?: (msg: Message) => Promise<void>;
  /** Origins that may show Watchkeeper in a frame (Atrium's). */
  frameAncestors?: string[];
}

/** The secret for signing links: WATCHKEEPER_SECRET, or one made once and kept in the data directory. */
export function loadSecret(config: Config) {
  if (config.secret) return config.secret;
  const file = join(config.dataDir, "secret");
  if (existsSync(file)) return readFileSync(file, "utf8").trim();
  mkdirSync(config.dataDir, { recursive: true });
  const s = randomBytes(32).toString("base64url");
  writeFileSync(file, s, { mode: 0o600 });
  return s;
}

export async function buildApp(o: AppOptions) {
  const { config, store } = o;
  const secret = loadSecret(config);
  const sign = (data: string) => createHmac("sha256", secret).update(data).digest("base64url").slice(0, 32);
  let engineRef: Engine | null = null;
  const notifier =
    o.notifier ??
    createNotifier({
      smtpUrl: config.smtpUrl,
      smtpFrom: config.smtpFrom,
      appName: () => engineRef?.branding.name ?? config.branding.name ?? "Watchkeeper",
      fetch: o.fetch,
      atrium: o.atriumNotify,
    });
  const engine = new Engine({
    store,
    checker: o.checker ?? runCheck,
    notifier,
    publicUrl: config.publicUrl,
    branding: config.branding,
    sign,
    onEvent: o.onEvent,
  });
  engineRef = engine;
  await engine.start();

  const app = Fastify({ logger: o.logger ?? false, trustProxy: true, bodyLimit: 1024 * 1024 });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "https:"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
        frameAncestors: ["'self'", ...(o.frameAncestors ?? [])],
        // Only over https: on a plain-http address (a LAN install) it would break every script and style.
        upgradeInsecureRequests: config.publicUrl.startsWith("https:") ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // Atrium shows Watchkeeper in a frame; frame-ancestors above decides who may.
    frameguard: false,
    // No HSTS: the reverse proxy in front decides about HTTPS. Sent from here it pins the host to HTTPS in
    // every browser for a year, and a host that later serves plain http (or another port) becomes unreachable.
    strictTransportSecurity: false,
  });
  // Heartbeats may post plain text (a cron job's output).
  app.addContentTypeParser("text/plain", { parseAs: "string", bodyLimit: 64 * 1024 }, (_req, body, done) =>
    done(null, body),
  );

  const auth = registerAuth(app, engine, config, { oidc: config.oidc, fetch: o.fetch });
  const api = createApi(engine, {
    hashPassword,
    ...o.host,
    about: () => ({ version: VERSION, ...o.host?.about?.() }),
  });

  app.get("/api/health", async () => ({ status: "ok", version: VERSION }));
  await o.extend?.(app, engine);

  app.all("/api/*", { config: { rateLimit: { max: 600, timeWindow: "1 minute" } } }, async (req, reply) => {
    const url = new URL(req.url, "http://x");
    const session = await auth.userOf(req);
    if (!["GET", "HEAD"].includes(req.method) && session && !NO_CSRF.test(url.pathname))
      if (!sameString(String(req.headers["x-csrf-token"] ?? ""), session.csrf))
        return reply
          .code(403)
          .send({ error: "This request has no valid CSRF token; reload the page and try again" });
    const bearer = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ""))?.[1];
    const res = await api({
      method: req.method,
      path: url.pathname,
      query: url.searchParams,
      body: req.body,
      user: session?.user ?? null,
      host: req.hostname.split(":")[0]?.toLowerCase(),
      bearer,
    });
    reply.code(res.status);
    for (const [k, v] of Object.entries(res.headers ?? {})) reply.header(k, v);
    if (res.type)
      return reply.type(res.type).send(res.body instanceof Uint8Array ? Buffer.from(res.body) : res.body);
    if (res.status === 204) return reply.send();
    return reply.send(res.body);
  });

  if (config.webDist && existsSync(config.webDist)) {
    await app.register(staticFiles, {
      root: config.webDist,
      wildcard: false,
      preCompressed: true,
      maxAge: "1h",
    });
    const index = readFileSync(join(config.webDist, "index.html"), "utf8");
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.method !== "GET")
        return reply.code(404).send({ error: `There is no ${req.method} ${req.url.split("?")[0]}` });
      return reply.type("text/html; charset=utf-8").header("cache-control", "no-cache").send(index);
    });
  }

  return { app, engine };
}
