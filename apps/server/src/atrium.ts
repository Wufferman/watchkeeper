/**
 * Watchkeeper as part of Atrium (https://github.com/wufferman/atrium). Everything here is off unless ATRIUM_URL is
 * set; see docs/ATRIUM.md.
 *
 * - Provides uptime.status@1: what is up, and the open incidents.
 * - Uses inventory.services@1 (archlens) for discovery, incident.create@1 (Fathom) to record incidents, and notify@1
 *   for the "Atrium" channel type.
 * - Sends watchkeeper.monitor.down@1, .monitor.up@1, .incident.opened@1 and .incident.resolved@1.
 * - Sign-in through Atrium (OIDC, with the roles claim), and MCP tools at /mcp.
 */
import {
  atriumSettings,
  AtriumTokenError,
  createAtrium,
  defineManifest,
  oidcIssuer,
  type Atrium,
  type AtriumSettings,
  type AtriumToken,
  type McpTool,
} from "@atrium/sdk";
import {
  publicStatus,
  uptimeOf,
  type DiscoveryProposal,
  type Engine,
  type EngineEvent,
  type Incident,
  type Message,
  type Monitor,
  type Role,
} from "@watchkeeper/core";
import type { AppOptions } from "./app.js";
import type { Config } from "./config.js";

export const SYSTEM_ID = "watchkeeper";
const D = 86_400_000;

export function watchkeeperManifest(config: Config, version: string) {
  return defineManifest({
    atrium: 1,
    id: SYSTEM_ID,
    name: config.branding.name ?? "Watchkeeper",
    version,
    description: "Uptime checks, alerts, on-call, incidents and status pages.",
    baseUrl: config.publicUrl,
    // The branded logo, or Watchkeeper's mark when there is none.
    icon: "/api/branding/logo",
    docs: "https://github.com/wufferman/watchkeeper",
    roles: [
      { id: "admin", label: { en: "Administrator", da: "Administrator" } },
      { id: "responder", label: { en: "Responder", da: "Vagthavende" } },
      { id: "viewer", label: { en: "Viewer", da: "Læser" } },
    ],
    auth: { oidc: { redirectUris: ["/api/sso/callback"], roleClaim: "roles" } },
    ui: {
      embed: "iframe",
      nav: [
        { label: { en: "Overview", da: "Overblik" }, path: "/", icon: "mdi:monitor-dashboard" },
        { label: { en: "Incidents", da: "Hændelser" }, path: "/incidents", icon: "mdi:alert" },
        { label: { en: "On-call", da: "Vagtplan" }, path: "/oncall", icon: "mdi:account-clock" },
        { label: { en: "Status pages", da: "Statussider" }, path: "/pages", icon: "mdi:earth" },
        { label: { en: "Reports", da: "Rapporter" }, path: "/reports", icon: "mdi:chart-bar" },
      ],
      settingsPath: "/settings",
    },
    provides: [
      {
        capability: "uptime.status@1",
        href: "/api/atrium/uptime",
        description: "Which monitors are up, and the open incidents.",
      },
      {
        capability: "search@1",
        href: "/api/atrium/search",
        description:
          "Monitors, incidents, on-call schedules, status pages and maintenance, for Atrium's search.",
      },
      {
        capability: "attention@1",
        href: "/api/atrium/attention",
        description: "Incidents that are not resolved, for Atrium's home page.",
      },
    ],
    requires: [
      {
        capability: "inventory.services@1",
        optional: true,
        description: "Services to watch, with their dependencies (Settings → Discovery).",
      },
      {
        capability: "incident.create@1",
        optional: true,
        description: "Records incidents in the ISMS, and updates the record when they are resolved.",
      },
      { capability: "notify@1", optional: true, description: "Alerts through Atrium's channels." },
    ],
    events: {
      emits: [
        "watchkeeper.monitor.down@1",
        "watchkeeper.monitor.up@1",
        "watchkeeper.incident.opened@1",
        "watchkeeper.incident.resolved@1",
      ],
    },
    mcp: {
      url: "/mcp",
      description: "Monitors, incidents and who is on call; acknowledge and resolve incidents.",
    },
    health: "/api/health",
  });
}

/** Sign-in through Atrium, when no other OIDC provider is configured. */
export function atriumOidc(settings: AtriumSettings): NonNullable<Config["oidc"]> | null {
  if (!settings.enabled || !settings.clientSecret) return null;
  return {
    name: "Atrium",
    issuer: oidcIssuer(settings)!,
    clientId: SYSTEM_ID,
    clientSecret: settings.clientSecret,
    roleClaim: "roles",
    roleMap: {},
    createUsers: true,
    defaultRole: "viewer",
    allowedDomains: [],
    // Atrium sends the roles people have in Watchkeeper for the "roles" scope.
    scopes: "openid email profile roles",
  };
}

const httpTarget = (u: URL) => /^https?:$/.test(u.protocol);

/** One inventory.services@1 entry as a monitor, or null when it has no address to check. */
export function proposalOf(
  system: string,
  s: {
    id: string;
    name: string;
    group?: string;
    environment?: string;
    url?: string;
    health?: string;
    dependsOn?: string[];
  },
): DiscoveryProposal | null {
  const base = {
    ref: s.id,
    system,
    name: s.environment && !/^prod/i.test(s.environment) ? `${s.name} (${s.environment})` : s.name,
    group: s.group,
    dependsOnRefs: s.dependsOn ?? [],
  };
  const parse = (v?: string) => {
    try {
      return v ? new URL(v) : null;
    } catch {
      return null;
    }
  };
  const health = parse(s.health);
  if (health && httpTarget(health)) return { ...base, type: "http", target: health.href, health: true };
  const url = parse(s.url);
  if (!url) return null;
  if (httpTarget(url)) return { ...base, type: "http", target: url.href };
  // postgres://db:5432, tcp://mq:5672, redis://cache:6379: a TCP check of the port.
  if (url.hostname && url.port) return { ...base, type: "tcp", target: `${url.hostname}:${url.port}` };
  return null;
}

/** The incident as incident.create@1 wants it. */
export function incidentRecord(inc: Incident, monitors: Map<string, Monitor>, link: string) {
  return {
    title: inc.title.slice(0, 200),
    severity: inc.severity,
    description: inc.timeline.find((t) => t.kind === "opened")?.text,
    startedAt: inc.openedAt,
    ...(inc.acknowledgedAt ? { acknowledgedAt: inc.acknowledgedAt } : {}),
    ...(inc.resolvedAt ? { resolvedAt: inc.resolvedAt } : {}),
    services: inc.monitorIds.map((id) => monitors.get(id)?.name ?? id).slice(0, 100),
    timeline: inc.timeline.slice(-500).map((t) => ({ at: t.at, text: t.text.slice(0, 2000) })),
    ...(inc.postmortem ? { postmortem: inc.postmortem } : {}),
    source: { system: SYSTEM_ID, ref: inc.id, url: link },
  };
}

const SEVERITY: Record<Message["severity"], "info" | "medium" | "high" | "critical"> = {
  info: "info",
  minor: "medium",
  major: "high",
  critical: "critical",
};

/** Atrium's part of the app: options for buildApp, and `start` to register once the server listens. */
export async function withAtrium(
  config: Config,
  version: string,
  env: Record<string, string | undefined> = process.env,
  /** `fetch` and `jwks` are Atrium's, for tests; `backupFailure` says why the last nightly backup failed. */
  {
    backupFailure,
    ...testing
  }: {
    fetch?: typeof fetch;
    jwks?: Parameters<typeof createAtrium>[0]["jwks"];
    backupFailure?: () => string | null;
  } = {},
): Promise<{ options: Partial<AppOptions>; start: () => Promise<unknown>; atrium: Atrium | null }> {
  const settings = atriumSettings(env);
  if (!settings.enabled) return { options: {}, start: async () => {}, atrium: null };
  let engineRef: Engine | null = null;
  const atrium = createAtrium({
    manifest: watchkeeperManifest(config, version),
    settings,
    ...testing,
    mcp: {
      tools: (who) => mcpTools(() => engineRef!, who),
      instructions: `${config.branding.name ?? "Watchkeeper"}: uptime monitors and incidents.`,
    },
  });
  // Sign-in through Atrium unless another provider is set.
  if (!config.oidc) config.oidc = atriumOidc(settings);
  const client = atrium.client;
  const link = (path: string) => `${config.publicUrl}/${path}`;
  const monitors = () => new Map(engineRef!.listMonitors().map((m) => [m.id, m]));

  const recordIn = async (inc: Incident, provider?: string) => {
    if (!client) return null;
    const target = provider ?? (await client.providers("incident.create@1"))[0]?.id;
    if (!target) return null;
    const res = await client.call("incident.create@1", {
      provider: target,
      init: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(incidentRecord(inc, monitors(), link(`incidents/${inc.id}`))),
        signal: AbortSignal.timeout(30_000),
      },
    });
    if (!res.ok) throw new Error(`${target} answered ${res.status}`);
    const r = (await res.json()) as { id: string; url?: string };
    return { system: target, ref: r.id, ...(r.url ? { url: r.url } : {}) };
  };

  const onEvent = async (e: EngineEvent) => {
    if ("monitor" in e) {
      const m = e.monitor;
      await atrium.emit(
        `watchkeeper.${e.type}@1`,
        {
          monitor: { id: m.id, name: m.name, group: m.group ?? null, source: m.source ?? null },
          status: e.state.status,
          message: e.state.message,
          incident: e.incident ? { id: e.incident.id, number: e.incident.number } : null,
          link: link(`monitors/${m.id}`),
        },
        { subject: m.source ? `${m.source.system}:${m.source.ref}` : m.id },
      );
      return;
    }
    const inc = e.incident;
    if (e.type === "incident.opened" || e.type === "incident.resolved")
      await atrium.emit(
        `watchkeeper.${e.type}@1`,
        {
          id: inc.id,
          number: inc.number,
          title: inc.title,
          severity: inc.severity,
          monitors: inc.monitorIds.map((id) => ({ id, name: monitors().get(id)?.name ?? id })),
          openedAt: inc.openedAt,
          resolvedAt: inc.resolvedAt,
          link: link(`incidents/${inc.id}`),
        },
        { subject: inc.id },
      );
    // Keep the record in the ISMS current: resolution, postmortem.
    const recorded = inc.links.find((l) => l.ref && l.system !== SYSTEM_ID);
    if (
      recorded &&
      inc.status === "resolved" &&
      (e.type === "incident.resolved" || e.type === "incident.updated")
    )
      await recordIn(inc, recorded.system).catch((err) =>
        console.error(`[atrium] could not update the incident record: ${(err as Error).message}`),
      );
  };

  const options: Partial<AppOptions> = {
    onEvent,
    atriumNotify: async (msg) => {
      await atrium.notify({
        title: msg.subject.slice(0, 200),
        body: msg.text.slice(0, 4000),
        severity: SEVERITY[msg.severity],
        ...(msg.url ? { link: msg.url } : {}),
        dedupeKey: `${msg.kind}:${msg.incident?.id ?? msg.monitor?.id ?? msg.subject}`.slice(0, 200),
      });
    },
    host: {
      discover: client
        ? async () => {
            const out: DiscoveryProposal[] = [];
            for (const p of await client.providers("inventory.services@1")) {
              const res = await client.call("inventory.services@1", {
                provider: p.id,
                init: { signal: AbortSignal.timeout(30_000) },
              });
              if (!res.ok) continue;
              const body = (await res.json()) as { services?: Parameters<typeof proposalOf>[1][] };
              for (const s of body.services ?? []) {
                const prop = proposalOf(p.id, s);
                if (prop) out.push(prop);
              }
            }
            return out;
          }
        : undefined,
      recordIncident: client ? (inc) => recordIn(inc) : undefined,
      about: () => ({ atrium: settings.url?.origin ?? "", connected: !!client }),
    },
    frameAncestors: atrium.frameAncestors.split(/\s+/).filter((o) => o && o !== "'self'"),
    extend: (app, engine) => {
      engineRef = engine;
      // Atrium's endpoints (manifest, consent, MCP) read the raw body, so they answer before Fastify parses it.
      app.addHook("onRequest", async (req, reply) => {
        if (await atrium.node(req.raw, reply.raw)) reply.hijack();
      });
      app.get("/api/atrium/uptime", async (req, reply) => {
        try {
          await atrium.authorize(req.headers.authorization, "uptime.status@1");
        } catch (e) {
          if (e instanceof AtriumTokenError) return reply.code(401).send({ error: e.message });
          throw e;
        }
        const q = req.query as { system?: string; ref?: string };
        return uptimeStatus(engine, link, q);
      });
      app.get("/api/atrium/search", async (req, reply) => {
        let who: AtriumToken;
        try {
          who = await atrium.authorize(req.headers.authorization, "search@1");
        } catch (e) {
          if (e instanceof AtriumTokenError) return reply.code(401).send({ error: e.message });
          throw e;
        }
        const q = req.query as { q?: string; limit?: string };
        const text = String(q.q ?? "").trim();
        if (!text || text.length > 200)
          return reply.code(400).send({ error: "VALIDATION", message: "q must be 1 to 200 characters" });
        // People search with their own Watchkeeper role: none, no results.
        if (who.person && !roleOf(who)) return { results: [] };
        reply.header("cache-control", "private, max-age=30");
        return {
          results: await search(engine, link, text, Math.min(50, Math.max(1, Number(q.limit) || 10))),
        };
      });
      app.get("/api/atrium/attention", async (req, reply) => {
        let who: AtriumToken;
        try {
          who = await atrium.authorize(req.headers.authorization, "attention@1");
        } catch (e) {
          if (e instanceof AtriumTokenError) return reply.code(401).send({ error: e.message });
          throw e;
        }
        const role = roleOf(who);
        if (!role) return { items: [] };
        const limit = Math.min(50, Math.max(1, Number((req.query as { limit?: string }).limit) || 20));
        const failed = role === "admin" ? backupFailure?.() : null;
        const items = await attention(engine);
        if (failed)
          items.unshift({
            title: "The nightly backup failed",
            url: "/settings",
            severity: "high",
            detail: failed.slice(0, 500),
          });
        return { items: items.slice(0, limit) };
      });
    },
  };
  return { options, start: () => atrium.start(), atrium };
}

/** uptime.status@1's answer. */
export async function uptimeStatus(
  engine: Engine,
  link: (p: string) => string,
  q: { system?: string; ref?: string } = {},
) {
  const now = engine.now();
  const list = engine
    .listMonitors()
    .filter((m) => !q.system || (m.source?.system === q.system && (!q.ref || m.source.ref === q.ref)));
  const roll = await engine.store.rollups(
    list.map((m) => m.id),
    new Date(now.getTime() - 30 * D).toISOString(),
    new Date(now.getTime() + 3_600_000).toISOString(),
  );
  const monitors = list.map((m) => {
    const s = engine.state(m.id);
    return {
      id: m.id,
      name: m.name,
      ...(m.group ? { group: m.group } : {}),
      status: s.status,
      since: s.since,
      uptime30d: uptimeOf(
        roll.filter((r) => r.monitorId === m.id),
        now,
      ).percent,
      ...(m.source ? { source: m.source } : {}),
      link: link(`monitors/${m.id}`),
    };
  });
  const ids = new Set(list.map((m) => m.id));
  const incidents = (await engine.store.all("incident"))
    .filter(
      (i) =>
        i.status !== "resolved" && !i.mergedInto && (!q.system || i.monitorIds.some((id) => ids.has(id))),
    )
    .map((i) => ({
      id: i.id,
      title: i.title,
      status: i.status as "open" | "acknowledged",
      severity: i.severity,
      openedAt: i.openedAt,
      monitors: i.monitorIds,
      link: link(`incidents/${i.id}`),
    }));
  const page = list.filter((m) => !m.paused).map((m) => publicStatus(engine.state(m.id)));
  const status = page.includes("outage")
    ? "outage"
    : page.includes("degraded")
      ? "degraded"
      : page.includes("maintenance")
        ? "maintenance"
        : page.some((p) => p === "operational")
          ? "operational"
          : "unknown";
  return { status, monitors, incidents };
}

const RANK: Record<Role, number> = { viewer: 0, responder: 1, admin: 2 };

/** The Watchkeeper role of the person Atrium calls for (a system calling for itself reads as a viewer). */
function roleOf(who: AtriumToken): Role | null {
  const roles = who.person?.roles ?? [];
  return (
    (["admin", "responder", "viewer"] as const).find((r) => roles.includes(r)) ??
    (who.person ? null : "viewer")
  );
}

type AttentionItem = {
  title: string;
  url: string;
  severity: "low" | "medium" | "high" | "critical";
  detail?: string;
  since?: string;
};

/** attention@1: incidents nobody has taken yet first, then those being worked on. */
export async function attention(engine: Engine): Promise<AttentionItem[]> {
  const names = new Map(engine.listMonitors().map((m) => [m.id, m.name]));
  const incidents = (await engine.store.all("incident")).filter(
    (i) => i.status !== "resolved" && !i.mergedInto,
  );
  const SEVERITY = { critical: "critical", major: "high", minor: "medium" } as const;
  return incidents
    .sort(
      (a, b) =>
        Number(a.status !== "open") - Number(b.status !== "open") || b.openedAt.localeCompare(a.openedAt),
    )
    .map((i) => {
      const affected = i.monitorIds.flatMap((id) => names.get(id) ?? []);
      return {
        title: `#${i.number} ${i.title}`.slice(0, 200),
        url: `/incidents/${i.id}`,
        // Somebody is on it: still there, less urgent for everyone else.
        severity: i.status === "open" ? SEVERITY[i.severity] : ("low" as const),
        detail: [i.status === "open" ? "Nobody has taken it yet" : "Being worked on", affected.join(", ")]
          .filter(Boolean)
          .join(" · ")
          .slice(0, 500),
        since: i.openedAt,
      };
    });
}

type SearchResult = { title: string; url: string; snippet?: string; type: string };

/**
 * search@1: monitors (name, address, group), incidents (title, number), on-call schedules, status pages and
 * maintenance windows. Every word must match; titles that match come first, then the newest.
 */
export async function search(
  engine: Engine,
  link: (p: string) => string,
  q: string,
  limit: number,
): Promise<SearchResult[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: (SearchResult & { rank: number; at: string })[] = [];
  const add = (title: string, more: string, r: Omit<SearchResult, "title"> & { at?: string }) => {
    const all = `${title} ${more}`.toLowerCase();
    if (!words.every((w) => all.includes(w))) return;
    const inTitle = words.every((w) => title.toLowerCase().includes(w));
    hits.push({ ...r, title: title.slice(0, 200), rank: inTitle ? 0 : 1, at: r.at ?? "" });
  };
  const STATUS: Record<string, string> = {
    up: "Up",
    down: "Down",
    degraded: "Degraded",
    pending: "Waiting for a check",
  };
  for (const m of engine.listMonitors()) {
    const s = engine.state(m.id);
    add(m.name, `${m.target} ${m.group ?? ""} ${m.type}`, {
      url: link(`monitors/${m.id}`),
      type: "monitor",
      snippet: [m.paused ? "Paused" : (STATUS[s.status] ?? s.status), m.type.toUpperCase(), m.target, m.group]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 500),
    });
  }
  const store = engine.store;
  const [incidents, schedules, pages, windows] = await Promise.all([
    store.all("incident"),
    store.all("schedule"),
    store.all("page"),
    store.all("maintenance"),
  ]);
  for (const i of incidents)
    if (!i.mergedInto)
      add(`#${i.number} ${i.title}`, i.severity, {
        url: link(`incidents/${i.id}`),
        type: "incident",
        snippet: `${i.status[0]!.toUpperCase()}${i.status.slice(1)} · ${i.severity} · opened ${i.openedAt.slice(0, 16).replace("T", " ")}`,
        at: i.openedAt,
      });
  for (const s of schedules)
    add(s.name, "on-call schedule", { url: link("oncall"), type: "schedule", snippet: "On-call schedule" });
  for (const p of pages)
    add(p.title, `${p.slug} ${p.description} ${p.domain ?? ""}`, {
      url: link(`pages/${p.id}`),
      type: "status page",
      snippet: [`Status page /status/${p.slug}`, p.description].filter(Boolean).join(" · ").slice(0, 500),
    });
  for (const w of windows)
    add(w.title, "maintenance", {
      url: link("maintenance"),
      type: "maintenance",
      snippet: `Maintenance ${w.startsAt.slice(0, 16).replace("T", " ")} to ${w.endsAt.slice(0, 16).replace("T", " ")}`,
      at: w.startsAt,
    });
  return hits
    .sort((a, b) => a.rank - b.rank || b.at.localeCompare(a.at) || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map(({ rank: _rank, at: _at, ...r }) => r);
}

/** MCP tools, for the person Atrium calls for: their Watchkeeper role decides what they may do. */
function mcpTools(engine: () => Engine, who: AtriumToken): McpTool<AtriumToken>[] {
  const role = roleOf(who);
  if (!role) return [];
  const actor = async () => {
    const users = await engine().store.all("user");
    const u = users.find((x) => x.email.toLowerCase() === (who.person?.email ?? "").toLowerCase());
    if (!u)
      throw new Error("You have no Watchkeeper account yet: sign in to Watchkeeper through Atrium once");
    return u;
  };
  const ro = { readOnlyHint: true };
  const tools: McpTool<AtriumToken>[] = [
    {
      name: "status",
      title: "What is down",
      description: "Every monitor that is not up, the open incidents, and how many monitors are up.",
      inputSchema: { type: "object" },
      annotations: ro,
      call: async () => {
        const s = await uptimeStatus(engine(), (p) => p);
        const bad = s.monitors.filter((m) => m.status !== "up");
        return JSON.stringify(
          { status: s.status, up: s.monitors.length - bad.length, notUp: bad, incidents: s.incidents },
          null,
          2,
        );
      },
    },
    {
      name: "list_monitors",
      description:
        "All monitors with their status, target and 30-day uptime. Optional filter by group or text.",
      inputSchema: { type: "object", properties: { query: { type: "string" } } },
      annotations: ro,
      call: async (args) => {
        const q = String(args.query ?? "").toLowerCase();
        const s = await uptimeStatus(engine(), (p) => p);
        const byId = new Map(
          engine()
            .listMonitors()
            .map((m) => [m.id, m]),
        );
        return JSON.stringify(
          s.monitors
            .filter(
              (m) =>
                !q || `${m.name} ${m.group ?? ""} ${byId.get(m.id)?.target ?? ""}`.toLowerCase().includes(q),
            )
            .map((m) => ({ ...m, type: byId.get(m.id)?.type, target: byId.get(m.id)?.target })),
          null,
          2,
        );
      },
    },
    {
      name: "list_incidents",
      description: "Incidents, newest first. status: active (default), resolved or all.",
      inputSchema: {
        type: "object",
        properties: { status: { enum: ["active", "resolved", "all"] }, limit: { type: "number" } },
      },
      annotations: ro,
      call: async (args) => {
        const st = String(args.status ?? "active");
        const all = (await engine().store.all("incident"))
          .filter(
            (i) => st === "all" || (st === "resolved" ? i.status === "resolved" : i.status !== "resolved"),
          )
          .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
          .slice(0, Math.min(100, Number(args.limit ?? 20)));
        return JSON.stringify(
          all.map((i) => ({
            id: i.id,
            number: i.number,
            title: i.title,
            status: i.status,
            severity: i.severity,
            openedAt: i.openedAt,
            resolvedAt: i.resolvedAt,
            monitors: i.monitorIds,
          })),
          null,
          2,
        );
      },
    },
    {
      name: "get_incident",
      description: "One incident with its timeline, status updates and postmortem.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      annotations: ro,
      call: async (args) => JSON.stringify(await engine().incident(String(args.id)), null, 2),
    },
  ];
  if (RANK[role] >= RANK.responder)
    tools.push(
      {
        name: "acknowledge_incident",
        description: "Acknowledge an open incident as yourself: escalation stops.",
        inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        annotations: { idempotentHint: true },
        call: async (args) => {
          const inc = await engine().acknowledge(String(args.id), await actor());
          return `#${inc.number} is ${inc.status}`;
        },
      },
      {
        name: "add_incident_note",
        description: "Add a note to an incident's timeline.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" }, text: { type: "string" } },
          required: ["id", "text"],
        },
        call: async (args) => {
          await engine().addNote(String(args.id), await actor(), String(args.text).slice(0, 5000));
          return "Added";
        },
      },
      {
        name: "resolve_incident",
        description: "Resolve an incident, with an optional note.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" }, note: { type: "string" } },
          required: ["id"],
        },
        call: async (args) => {
          const inc = await engine().resolve(
            String(args.id),
            await actor(),
            args.note ? String(args.note) : undefined,
          );
          return `#${inc.number} is ${inc.status}`;
        },
      },
    );
  return tools;
}
