/**
 * Watchkeeper's JSON API, as one function from request to response. The server calls it from Fastify (after
 * sessions and sign-in); the GitHub Pages demo calls it in the browser. So the demo is the real product.
 */
import { z } from "zod";
import { Engine, HttpError, randomToken } from "./engine.js";
import {
  channelInput,
  incidentInput,
  maintenanceInput,
  overrideInput,
  pageInput,
  policyInput,
  probeInput,
  publicTarget,
  PUBLIC_STATUSES,
  ROLES,
  scheduleInput,
  SEVERITIES,
  settingsInput,
  brandingPatch,
  userInput,
  type Channel,
  type Delivery,
  type Incident,
  type Monitor,
  type MonitorState,
  type Role,
  type StatusPage,
  type User,
} from "./model.js";
import { onCallAt, shifts } from "./oncall.js";
import { buckets, csvCell, dailyBars, incidentStats, sloOf, uptimeOf } from "./reports.js";
import { isUp } from "./state.js";

export interface ApiRequest {
  method: string;
  /** The path without the query, such as /api/monitors/abc. */
  path: string;
  query: URLSearchParams;
  body?: unknown;
  /** The signed-in person, or null. */
  user: User | null;
  /** The request's host name, for status pages on their own domain. */
  host?: string;
  /** A probe's token (Authorization: Bearer), for /api/probe/*. */
  bearer?: string;
}

export interface ApiResponse {
  status: number;
  body: unknown;
  /** Content type when the body is text (csv, xml); JSON otherwise. */
  type?: string;
  headers?: Record<string, string>;
}

/** Things only the host can do. */
export interface ApiHost {
  hashPassword?: (password: string) => Promise<string>;
  /** Proposals for monitors from other systems (archlens through Atrium). */
  discover?: () => Promise<DiscoveryProposal[]>;
  /** Extra facts for the about page (versions, Atrium connection). */
  about?: () => Record<string, unknown>;
  /** Sends an incident to Fathom (incident.create@1); returns the link. */
  recordIncident?: (inc: Incident) => Promise<{ system: string; ref: string; url?: string } | null>;
}

export interface DiscoveryProposal {
  /** Stable reference in the source, such as an archlens service id. */
  ref: string;
  system: string;
  name: string;
  type: Monitor["type"];
  target: string;
  group?: string;
  dependsOnRefs: string[];
  health?: boolean;
}

const rank: Record<Role, number> = { viewer: 0, responder: 1, admin: 2 };

function need(req: ApiRequest, role: Role): User {
  if (!req.user) throw new HttpError(401, "Sign in first");
  if (rank[req.user.role] < rank[role])
    throw new HttpError(
      403,
      `This needs the ${role} role; you are ${req.user.role === "viewer" ? "a viewer" : `a ${req.user.role}`}`,
    );
  return req.user;
}

function parse<T extends z.ZodType>(schema: T, body: unknown, what: string): z.infer<T> {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new HttpError(400, `The ${what} is not valid`, r.error.issues);
  return r.data;
}

const json = (body: unknown, status = 200): ApiResponse => ({ status, body });

export const sha256 = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** Public view of a monitor's status. */
export type PublicStatus = "operational" | "degraded" | "outage" | "maintenance" | "unknown";
export const publicStatus = (s: MonitorState | undefined): PublicStatus =>
  !s
    ? "unknown"
    : s.status === "down"
      ? "outage"
      : s.status === "degraded"
        ? "degraded"
        : s.status === "maintenance"
          ? "maintenance"
          : s.status === "up"
            ? "operational"
            : "unknown";

export function createApi(engine: Engine, host: ApiHost = {}) {
  const store = engine.store;
  const now = () => engine.now();
  const iso = (ms: number) => new Date(ms).toISOString();
  const ago = (ms: number) => iso(now().getTime() - ms);
  const H = 3_600_000;
  const D = 24 * H;

  /** Down time not in the rollups yet: since the last result of a monitor that is down now. */
  const ongoing = (id: string, from: number) => {
    const s = engine.state(id);
    if (s?.status !== "down" || !s.lastCheckAt) return 0;
    return Math.max(0, (now().getTime() - Math.max(Date.parse(s.lastCheckAt), from)) / 1000);
  };

  /*
   * What only administrators get to read, because whoever knows it can use it: a heartbeat's address (report a job as
   * done), request headers and bodies and the login in a URL (sign in to the checked system), a channel's webhook
   * address (post to the chat), and another person's push topic (read their alerts, which hold acknowledge links).
   */
  const isAdmin = (u: User) => u.role === "admin";
  const targetFor = (u: User, target: string) => (isAdmin(u) ? target : publicTarget(target));

  const monitorView = (m: Monitor, u: User) => {
    const s = engine.state(m.id);
    if (!isAdmin(u)) {
      const { heartbeatToken: _token, http: _http, ...rest } = m;
      return { ...rest, target: publicTarget(m.target), state: s };
    }
    return {
      ...m,
      heartbeatUrl: m.heartbeatToken ? engine.link(`api/heartbeat/${m.heartbeatToken}`) : undefined,
      state: s,
    };
  };

  async function overview(req: ApiRequest) {
    const me = need(req, "viewer");
    const monitors = engine.listMonitors();
    const until = now();
    const roll = await store.rollups([], ago(30 * D), iso(until.getTime() + H));
    const byMonitor = new Map<string, typeof roll>();
    for (const r of roll)
      (byMonitor.get(r.monitorId) ?? byMonitor.set(r.monitorId, []).get(r.monitorId)!).push(r);
    const dayAgo = ago(D);
    const incidents = (await store.all("incident"))
      .filter((i) => i.status !== "resolved")
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
    const users = new Map((await store.all("user")).map((u) => [u.id, u]));
    const schedules = await store.all("schedule");
    const counts = { up: 0, degraded: 0, down: 0, pending: 0, paused: 0, maintenance: 0 };
    const list = monitors.map((m) => {
      const s = engine.state(m.id);
      counts[s.status]++;
      const rs = byMonitor.get(m.id) ?? [];
      const last24 = rs.filter((r) => r.hour >= dayAgo.slice(0, 13));
      // 24 hourly slots: the share of each hour it was up.
      const spark = Array.from({ length: 24 }, (_, i) => {
        const hour = new Date(until.getTime() - (23 - i) * H);
        hour.setUTCMinutes(0, 0, 0);
        const r = rs.find((x) => x.hour === hour.toISOString());
        return r && r.total ? Math.max(0, 1 - r.downSeconds / 3600) : null;
      });
      return {
        id: m.id,
        name: m.name,
        type: m.type,
        target: targetFor(me, m.target),
        group: m.group ?? null,
        tags: m.tags,
        paused: m.paused,
        dependsOn: m.dependsOn,
        intervalSeconds: m.intervalSeconds,
        state: s,
        spark,
        uptime24h: uptimeOf(last24, until, ongoing(m.id, until.getTime() - D)).percent,
        uptime30d: uptimeOf(rs, until, ongoing(m.id, until.getTime() - 30 * D)).percent,
        sloTarget: m.sloTarget,
      };
    });
    return {
      name: engine.branding.name,
      counts,
      monitors: list,
      incidents: incidents.map((i) => incidentSummary(i, users)),
      onCall: schedules.map((s) => {
        const u = onCallAt(s, until);
        return {
          scheduleId: s.id,
          schedule: s.name,
          user: u ? { id: u, name: users.get(u)?.name ?? "Unknown" } : null,
        };
      }),
      maintenance: engine
        .maintenanceWindows()
        .filter((w) => Date.parse(w.endsAt) > until.getTime())
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
    };
  }

  const incidentSummary = (i: Incident, users: Map<string, User>) => ({
    id: i.id,
    number: i.number,
    title: i.title,
    status: i.status,
    severity: i.severity,
    openedAt: i.openedAt,
    acknowledgedAt: i.acknowledgedAt,
    acknowledgedBy: i.acknowledgedBy ? (users.get(i.acknowledgedBy)?.name ?? null) : null,
    resolvedAt: i.resolvedAt,
    monitorIds: i.monitorIds,
    rootMonitorId: i.rootMonitorId,
    public: i.updates.length > 0,
    mergedInto: i.mergedInto ?? null,
  });

  async function monitorDetail(req: ApiRequest, id: string) {
    const me = need(req, "viewer");
    const m = engine.monitor(id);
    const range = req.query.get("range") ?? "24h";
    const span = { "1h": H, "24h": D, "7d": 7 * D, "30d": 30 * D }[range] ?? D;
    const to = now();
    const from = new Date(to.getTime() - span);
    const results = span <= 7 * D ? await store.results(id, from.toISOString(), iso(to.getTime() + 1)) : [];
    const roll = await store.rollups([id], ago(90 * D), iso(to.getTime() + H));
    const u30 = uptimeOf(
      roll.filter((r) => r.hour >= ago(30 * D)),
      to,
      ongoing(id, to.getTime() - 30 * D),
    );
    const incidents = (await store.all("incident"))
      .filter((i) => i.monitorIds.includes(id))
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
      .slice(0, 20);
    const users = new Map((await store.all("user")).map((u) => [u.id, u]));
    const all = engine.listMonitors();
    return {
      monitor: monitorView(m, me),
      chart:
        span <= 7 * D
          ? buckets(results, from, to, 120)
          : roll
              .filter((r) => r.hour >= from.toISOString())
              .map((r) => ({
                at: r.hour,
                up: r.total ? 1 - r.downSeconds / 3600 : null,
                latencyMs: r.up ? Math.round(r.latencySum / r.up) : null,
              })),
      recent: results.slice(-50).reverse(),
      uptime: {
        "24h": uptimeOf(
          roll.filter((r) => r.hour >= ago(D).slice(0, 13)),
          to,
          ongoing(id, to.getTime() - D),
        ),
        "7d": uptimeOf(
          roll.filter((r) => r.hour >= ago(7 * D)),
          to,
          ongoing(id, to.getTime() - 7 * D),
        ),
        "30d": u30,
        "90d": uptimeOf(roll, to, ongoing(id, to.getTime() - 90 * D)),
      },
      slo: sloOf(m, u30, 30 * 86400),
      bars: dailyBars(roll, 90, to),
      incidents: incidents.map((i) => incidentSummary(i, users)),
      dependsOn: m.dependsOn.map((d) => ({
        id: d,
        name: all.find((x) => x.id === d)?.name ?? d,
        status: engine.state(d)?.status,
      })),
      dependents: all
        .filter((x) => x.dependsOn.includes(id))
        .map((x) => ({ id: x.id, name: x.name, status: engine.state(x.id).status })),
      inMaintenance: engine.inMaintenance(id),
    };
  }

  // ── Status pages ──────────────────────────────────────────────────────────────────────────────────────────

  async function pageView(p: StatusPage) {
    const to = now();
    const ids = p.components
      .map((c) => c.monitorId)
      .filter((id) => engine.listMonitors().some((m) => m.id === id));
    const roll = await store.rollups(ids, ago(90 * D), iso(to.getTime() + H));
    const monitors = new Map(engine.listMonitors().map((m) => [m.id, m]));
    const groups: { name: string | null; components: unknown[] }[] = [];
    const statuses: PublicStatus[] = [];
    for (const c of p.components) {
      const m = monitors.get(c.monitorId);
      if (!m) continue;
      const s = engine.state(m.id);
      const status = publicStatus(s);
      statuses.push(status);
      const rs = roll.filter((r) => r.monitorId === m.id);
      const name = c.group ?? null;
      let g = groups.find((x) => x.name === name);
      if (!g) groups.push((g = { name, components: [] }));
      g.components.push({
        id: m.id,
        label: c.label || m.name,
        status,
        bars: dailyBars(rs, 90, to),
        uptime90: uptimeOf(rs, to, ongoing(m.id, to.getTime() - 90 * D)).percent,
        latencyMs: p.showLatency ? s.latencyMs : undefined,
      });
    }
    const overall: PublicStatus = statuses.includes("outage")
      ? "outage"
      : statuses.includes("degraded")
        ? "degraded"
        : statuses.includes("maintenance")
          ? "maintenance"
          : statuses.length
            ? "operational"
            : "unknown";
    const week = ago(7 * D);
    const incidents = (await store.all("incident"))
      .filter(
        (i) =>
          i.updates.length &&
          i.monitorIds.some((id) => ids.includes(id)) &&
          (i.status !== "resolved" || (i.resolvedAt ?? "") >= week),
      )
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
      .map((i) => ({
        id: i.id,
        title: i.title,
        resolved: i.status === "resolved",
        openedAt: i.openedAt,
        resolvedAt: i.resolvedAt,
        updates: [...i.updates].reverse(),
        components: i.monitorIds
          .filter((id) => ids.includes(id))
          .map((id) => p.components.find((c) => c.monitorId === id)?.label || monitors.get(id)?.name),
      }));
    const maintenance = engine
      .maintenanceWindows()
      .filter((w) => Date.parse(w.endsAt) > to.getTime() && w.monitorIds.some((id) => ids.includes(id)))
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      .map((w) => ({
        id: w.id,
        title: w.title,
        description: w.description,
        startsAt: w.startsAt,
        endsAt: w.endsAt,
        active: Date.parse(w.startsAt) <= to.getTime(),
      }));
    return {
      page: {
        title: p.title,
        slug: p.slug,
        description: p.description,
        brand: p.brand,
        public: p.public,
        showLatency: p.showLatency,
      },
      overall,
      groups,
      incidents,
      maintenance,
      updatedAt: to.toISOString(),
    };
  }

  async function findPage(req: ApiRequest, slug: string) {
    const pages = await store.all("page");
    const p =
      slug === "_host"
        ? pages.find((x) => x.domain && x.domain === req.host)
        : pages.find((x) => x.slug === slug);
    if (!p || (!p.public && !req.user)) throw new HttpError(404, "There is no such status page");
    return p;
  }

  function feed(p: StatusPage, view: Awaited<ReturnType<typeof pageView>>): string {
    const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const url = engine.link(`status/${p.slug}`);
    const entries = view.incidents
      .map(
        (i) =>
          `<entry><id>urn:watchkeeper:${i.id}</id><title>${esc(i.title)}</title><updated>${i.updates[0]!.at}</updated><link href="${esc(url)}"/><content type="text">${esc(
            i.updates
              .map((u) => `${u.at.slice(0, 16).replace("T", " ")} ${u.status}: ${u.message}`)
              .join("\n"),
          )}</content></entry>`,
      )
      .join("");
    return `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>${esc(url)}</id><title>${esc(p.title)}</title><updated>${view.updatedAt}</updated><link href="${esc(url)}"/>${entries}</feed>`;
  }

  // ── Reports ───────────────────────────────────────────────────────────────────────────────────────────────

  async function report(req: ApiRequest) {
    need(req, "viewer");
    const to = req.query.get("to") ? new Date(req.query.get("to")!) : now();
    const from = req.query.get("from") ? new Date(req.query.get("from")!) : new Date(to.getTime() - 30 * D);
    if (!(from < to)) throw new HttpError(400, "from must be before to");
    const roll = await store.rollups([], from.toISOString(), to.toISOString());
    const period = (to.getTime() - from.getTime()) / 1000;
    const incidents = (await store.all("incident")).filter(
      (i) => i.openedAt >= from.toISOString() && i.openedAt < to.toISOString(),
    );
    const rows = engine.listMonitors().map((m) => {
      const u = uptimeOf(
        roll.filter((r) => r.monitorId === m.id),
        to,
        to.getTime() >= now().getTime() - 1000 ? ongoing(m.id, from.getTime()) : 0,
      );
      const own = incidents.filter((i) => i.monitorIds.includes(m.id));
      return {
        id: m.id,
        name: m.name,
        group: m.group ?? null,
        ...u,
        slo: sloOf(m, u, period),
        incidents: own.length,
      };
    });
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      monitors: rows,
      incidents: incidentStats(incidents),
      sloMet: rows.filter((r) => r.slo.met === true).length,
      sloMissed: rows.filter((r) => r.slo.met === false).length,
      generatedAt: now().toISOString(),
    };
  }

  const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

  // ── Routing ───────────────────────────────────────────────────────────────────────────────────────────────

  const personView = ({ passwordHash: _, ...p }: User, u: User) =>
    isAdmin(u) || u.id === p.id ? p : { ...p, notify: { email: p.notify.email } };
  const channelView = (c: Channel, u: User) => (isAdmin(u) ? c : { ...c, target: "" });
  /** Others see that it was sent and whether it arrived. A status page subscriber's name is their address. */
  const deliveryView = (d: Delivery, u: User) =>
    isAdmin(u)
      ? d
      : {
          ...d,
          channel: d.channelType === "user" && d.channel === d.to ? "A status page subscriber" : d.channel,
          to: "",
          error: null,
        };

  type Handler = (req: ApiRequest, p: Record<string, string>) => Promise<ApiResponse | unknown>;
  const routes: { method: string; pattern: RegExp; keys: string[]; fn: Handler }[] = [];
  const on = (method: string, path: string, fn: Handler) => {
    const keys: string[] = [];
    const pattern = new RegExp(`^${path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)"))}$`);
    routes.push({ method, pattern, keys, fn });
  };

  /** Saves a document of `kind` from a schema: create (POST) and update (PUT). */
  const crud = <K extends "channel" | "schedule" | "policy" | "page" | "maintenance">(
    kind: K,
    path: string,
    schema: z.ZodType,
    role: Role,
    opts: {
      check?: (v: Record<string, unknown>, id: string | null) => Promise<void>;
      save?: (v: never) => Promise<void>;
      remove?: (id: string) => Promise<void>;
      /** What this person gets to read of it; everything when left out. */
      view?: (v: never, u: User) => unknown;
    } = {},
  ) => {
    const view = opts.view ?? ((v: never) => v);
    on("GET", path, async (req) => {
      const me = need(req, "viewer");
      return (await store.all(kind))
        .sort((a, b) =>
          (a as { createdAt: string }).createdAt.localeCompare((b as { createdAt: string }).createdAt),
        )
        .map((v) => view(v as never, me));
    });
    on("GET", `${path}/:id`, async (req, p) => {
      const me = need(req, "viewer");
      const v = await store.get(kind, p.id!);
      if (!v) throw new HttpError(404, `There is no ${kind} ${p.id}`);
      return view(v as never, me);
    });
    const save = async (req: ApiRequest, id: string | null) => {
      need(req, role);
      const data = parse(schema, req.body, kind) as Record<string, unknown>;
      const old = id ? await store.get(kind, id) : null;
      if (id && !old) throw new HttpError(404, `There is no ${kind} ${id}`);
      await opts.check?.(data, id);
      const v = {
        ...data,
        id: id ?? engine.id(),
        createdAt: (old as { createdAt?: string } | null)?.createdAt ?? now().toISOString(),
      } as never;
      if (opts.save) await opts.save(v);
      else await store.put(kind, v);
      return json(v, id ? 200 : 201);
    };
    on("POST", path, (req) => save(req, null));
    on("PUT", `${path}/:id`, (req, p) => save(req, p.id!));
    on("DELETE", `${path}/:id`, async (req, p) => {
      need(req, role);
      if (opts.remove) await opts.remove(p.id!);
      else await store.remove(kind, p.id!);
      return json(null, 204);
    });
  };

  const userIds = async () => new Set((await store.all("user")).map((u) => u.id));
  const exists = async (kind: "schedule" | "user" | "channel", id: string) => !!(await store.get(kind, id));

  // Overview and monitors
  on("GET", "/api/overview", (req) => overview(req));
  on("GET", "/api/monitors", async (req) => {
    const me = need(req, "viewer");
    return engine.listMonitors().map((m) => monitorView(m, me));
  });
  on("POST", "/api/monitors", async (req) => {
    const me = need(req, "admin");
    return json(monitorView(await engine.createMonitor(req.body as never), me), 201);
  });
  on("GET", "/api/monitors/:id", (req, p) => monitorDetail(req, p.id!));
  on("PUT", "/api/monitors/:id", async (req, p) => {
    const me = need(req, "admin");
    return monitorView(await engine.updateMonitor(p.id!, req.body as never), me);
  });
  on(
    "DELETE",
    "/api/monitors/:id",
    async (req, p) => (need(req, "admin"), await engine.deleteMonitor(p.id!), json(null, 204)),
  );
  on("POST", "/api/monitors/:id/pause", async (req, p) => {
    const me = need(req, "responder");
    return monitorView(await engine.setPaused(p.id!, true), me);
  });
  on("POST", "/api/monitors/:id/resume", async (req, p) => {
    const me = need(req, "responder");
    return monitorView(await engine.setPaused(p.id!, false), me);
  });
  on(
    "POST",
    "/api/monitors/:id/check",
    async (req, p) => (need(req, "responder"), await engine.checkNow(p.id!)),
  );
  on("POST", "/api/monitors/bulk", async (req) => {
    need(req, "admin");
    const body = parse(
      z.object({ action: z.enum(["pause", "resume", "delete"]), ids: z.array(z.string()).min(1).max(500) }),
      req.body,
      "request",
    );
    for (const id of body.ids) {
      if (body.action === "delete") await engine.deleteMonitor(id);
      else await engine.setPaused(id, body.action === "pause");
    }
    return { done: body.ids.length };
  });

  // Incidents
  on("GET", "/api/incidents", async (req) => {
    need(req, "viewer");
    const status = req.query.get("status");
    const users = new Map((await store.all("user")).map((u) => [u.id, u]));
    return (await store.all("incident"))
      .filter((i) => !status || (status === "active" ? i.status !== "resolved" : i.status === status))
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
      .slice(0, Number(req.query.get("limit") ?? 200))
      .map((i) => incidentSummary(i, users));
  });
  on("POST", "/api/incidents", async (req) => {
    const u = need(req, "responder");
    const input = parse(incidentInput, req.body, "incident");
    return json(await engine.createIncident(input, u.id), 201);
  });
  on("GET", "/api/incidents/:id", async (req, p) => {
    need(req, "viewer");
    const inc = await engine.incident(p.id!);
    const users = new Map((await store.all("user")).map((u) => [u.id, { id: u.id, name: u.name }]));
    const monitors = inc.monitorIds.map((id) => {
      const m = engine.listMonitors().find((x) => x.id === id);
      return { id, name: m?.name ?? "(deleted)", status: m ? engine.state(id).status : null };
    });
    return { ...inc, people: Object.fromEntries(users), monitors };
  });
  on("POST", "/api/incidents/:id/acknowledge", async (req, p) =>
    engine.acknowledge(p.id!, need(req, "responder")),
  );
  on("POST", "/api/incidents/:id/resolve", async (req, p) =>
    engine.resolve(p.id!, need(req, "responder"), (req.body as { note?: string } | undefined)?.note),
  );
  on("POST", "/api/incidents/:id/reopen", async (req, p) => engine.reopen(p.id!, need(req, "responder")));
  on("POST", "/api/incidents/:id/notes", async (req, p) => {
    const u = need(req, "responder");
    const { text } = parse(z.object({ text: z.string().trim().min(1).max(5000) }), req.body, "note");
    return engine.addNote(p.id!, u, text);
  });
  on("POST", "/api/incidents/:id/updates", async (req, p) => {
    const u = need(req, "responder");
    const b = parse(
      z.object({ status: z.enum(PUBLIC_STATUSES), message: z.string().trim().min(1).max(5000) }),
      req.body,
      "status update",
    );
    return engine.publish(p.id!, u, b.status, b.message);
  });
  on("PUT", "/api/incidents/:id/postmortem", async (req, p) => {
    need(req, "responder");
    return engine.setPostmortem(
      p.id!,
      parse(z.object({ text: z.string().max(100_000) }), req.body, "postmortem").text,
    );
  });
  on("PUT", "/api/incidents/:id/severity", async (req, p) => {
    need(req, "responder");
    return engine.setSeverity(
      p.id!,
      parse(z.object({ severity: z.enum(SEVERITIES) }), req.body, "severity").severity,
    );
  });
  on("POST", "/api/incidents/:id/record", async (req, p) => {
    need(req, "responder");
    if (!host.recordIncident)
      throw new HttpError(409, "No system to record incidents in is connected (Fathom through Atrium)");
    const inc = await engine.incident(p.id!);
    const link = await host.recordIncident(inc);
    if (!link) throw new HttpError(502, "The incident could not be recorded");
    return engine.addLink(inc.id, link);
  });
  // GET only shows what the link is for: mail scanners open links, and must not acknowledge anything.
  on("GET", "/api/ack/:token", async (_req, p) => {
    const inc = await engine.incident(engine.ackTarget(p.token!).incidentId);
    return { id: inc.id, number: inc.number, title: inc.title, status: inc.status };
  });
  on("POST", "/api/ack/:token", async (_req, p) => {
    const inc = await engine.acknowledgeByLink(p.token!);
    return { id: inc.id, number: inc.number, title: inc.title, status: inc.status };
  });

  // Channels, people, schedules, policies
  crud("channel", "/api/channels", channelInput, "admin", {
    view: channelView,
    remove: async (id) => {
      for (const p of await store.all("policy"))
        if (p.steps.some((s) => s.targets.some((t) => t.kind === "channel" && t.id === id)))
          throw new HttpError(
            409,
            `The escalation policy "${p.name}" sends to this channel; take it out there first`,
          );
      await store.remove("channel", id);
    },
  });
  on("POST", "/api/channels/:id/test", async (req, p) => {
    need(req, "admin");
    const c = await store.get("channel", p.id!);
    if (!c) throw new HttpError(404, `There is no channel ${p.id}`);
    await engine.test({ channel: c });
    return { sent: true };
  });

  on("GET", "/api/users", async (req) => {
    const me = need(req, "viewer");
    return (await store.all("user")).map((u) => personView(u, me));
  });
  on("POST", "/api/users", async (req) => {
    need(req, "admin");
    const body = parse(
      userInput.extend({
        password: z.string().min(10, "must be at least 10 characters").max(200).optional(),
      }),
      req.body,
      "person",
    );
    const all = await store.all("user");
    if (all.some((u) => u.email.toLowerCase() === body.email.toLowerCase()))
      throw new HttpError(409, `email: ${body.email} has an account already`);
    const { password, ...rest } = body;
    const u: User = {
      ...rest,
      id: engine.id(),
      createdAt: now().toISOString(),
      passwordHash: password && host.hashPassword ? await host.hashPassword(password) : null,
    };
    await store.put("user", u);
    const { passwordHash: _, ...view } = u;
    return json(view, 201);
  });
  on("PUT", "/api/users/:id", async (req, p) => {
    const me = need(req, "viewer");
    const self = me.id === p.id;
    if (!self) need(req, "admin");
    const old = await store.get("user", p.id!);
    if (!old) throw new HttpError(404, `There is no person ${p.id}`);
    const body = parse(userInput, req.body, "person");
    if (self && body.role !== old.role && me.role !== "admin")
      throw new HttpError(403, "Only an administrator can change roles");
    const admins = (await store.all("user")).filter((u) => u.role === "admin");
    if (old.role === "admin" && body.role !== "admin" && admins.length === 1)
      throw new HttpError(409, "role: there must be one administrator left");
    const u: User = { ...old, ...body };
    await store.put("user", u);
    const { passwordHash: _, ...view } = u;
    return view;
  });
  on("DELETE", "/api/users/:id", async (req, p) => {
    const me = need(req, "admin");
    if (me.id === p.id) throw new HttpError(409, "You cannot delete yourself");
    for (const s of await store.all("schedule"))
      if (s.rotation.includes(p.id!))
        throw new HttpError(409, `This person is in the "${s.name}" rotation; take them out there first`);
    await store.remove("user", p.id!);
    for (const s of await store.all("session")) if (s.userId === p.id) await store.remove("session", s.id);
    return json(null, 204);
  });
  on("POST", "/api/users/:id/test", async (req, p) => {
    need(req, "responder");
    const u = await store.get("user", p.id!);
    if (!u) throw new HttpError(404, `There is no person ${p.id}`);
    await engine.test({ user: u });
    return { sent: true };
  });

  crud("schedule", "/api/schedules", scheduleInput, "admin", {
    check: async (v) => {
      const ids = await userIds();
      for (const u of [
        ...(v.rotation as string[]),
        ...(v.overrides as { userId: string }[]).map((o) => o.userId),
      ])
        if (!ids.has(u)) throw new HttpError(400, `rotation: there is no person ${u}`);
    },
    remove: async (id) => {
      for (const p of await store.all("policy"))
        if (p.steps.some((s) => s.targets.some((t) => t.kind === "schedule" && t.id === id)))
          throw new HttpError(
            409,
            `The escalation policy "${p.name}" uses this schedule; take it out there first`,
          );
      await store.remove("schedule", id);
    },
  });
  on("GET", "/api/schedules/:id/shifts", async (req, p) => {
    need(req, "viewer");
    const s = await store.get("schedule", p.id!);
    if (!s) throw new HttpError(404, `There is no schedule ${p.id}`);
    const days = Math.min(90, Number(req.query.get("days") ?? 14));
    const from = req.query.get("from") ? new Date(req.query.get("from")!) : now();
    return { now: onCallAt(s, now()), shifts: shifts(s, from, new Date(from.getTime() + days * D)) };
  });
  on("POST", "/api/schedules/:id/overrides", async (req, p) => {
    const me = need(req, "responder");
    const s = await store.get("schedule", p.id!);
    if (!s) throw new HttpError(404, `There is no schedule ${p.id}`);
    const o = parse(overrideInput, req.body, "override");
    if (Date.parse(o.to) <= Date.parse(o.from)) throw new HttpError(400, "to: must be after from");
    if (me.role !== "admin" && o.userId !== me.id)
      throw new HttpError(403, "You can only take shifts yourself; an administrator can set others");
    if (!(await exists("user", o.userId))) throw new HttpError(400, `userId: there is no person ${o.userId}`);
    s.overrides = [...s.overrides.filter((x) => Date.parse(x.to) > now().getTime()), o];
    await store.put("schedule", s);
    return s;
  });
  on("DELETE", "/api/schedules/:id/overrides/:index", async (req, p) => {
    need(req, "responder");
    const s = await store.get("schedule", p.id!);
    if (!s) throw new HttpError(404, `There is no schedule ${p.id}`);
    s.overrides.splice(Number(p.index), 1);
    await store.put("schedule", s);
    return s;
  });

  crud("policy", "/api/policies", policyInput, "admin", {
    check: async (v) => {
      for (const step of v.steps as { targets: { kind: "schedule" | "user" | "channel"; id: string }[] }[])
        for (const t of step.targets)
          if (!(await exists(t.kind, t.id))) throw new HttpError(400, `steps: there is no ${t.kind} ${t.id}`);
    },
    remove: async (id) => {
      const used = engine.listMonitors().filter((m) => m.policyId === id);
      if (used.length)
        throw new HttpError(
          409,
          `${used.length} monitor(s) use this policy, such as "${used[0]!.name}"; change them first`,
        );
      if (engine.settings.defaultPolicyId === id)
        throw new HttpError(409, "This is the default policy; choose another default in Settings first");
      await store.remove("policy", id);
    },
  });

  crud("maintenance", "/api/maintenance", maintenanceInput, "responder", {
    save: async (v) => engine.saveMaintenance(v),
    remove: (id) => engine.removeMaintenance(id),
  });

  crud("page", "/api/pages", pageInput, "admin", {
    check: async (v, id) => {
      const pages = await store.all("page");
      if (pages.some((p) => p.id !== id && p.slug === v.slug))
        throw new HttpError(409, `slug: /status/${String(v.slug)} is taken`);
      if (v.domain && pages.some((p) => p.id !== id && p.domain === v.domain))
        throw new HttpError(409, `domain: ${String(v.domain)} is used by another page`);
    },
    remove: async (id) => {
      await store.remove("page", id);
      for (const s of await store.all("subscriber"))
        if (s.pageId === id) await store.remove("subscriber", s.id);
    },
  });
  on(
    "GET",
    "/api/pages/:id/subscribers",
    async (req, p) => (
      need(req, "admin"),
      (await store.all("subscriber")).filter((s) => s.pageId === p.id).map(({ token: _, ...s }) => s)
    ),
  );

  // Public status pages
  on("GET", "/api/public/host", async (req) => {
    const p = req.host ? (await store.all("page")).find((x) => x.domain === req.host) : undefined;
    return { slug: p && (p.public || req.user) ? p.slug : null };
  });
  on("GET", "/api/public/pages/:slug", async (req, p) => pageView(await findPage(req, p.slug!)));
  on("GET", "/api/public/pages/:slug/feed.xml", async (req, p) => {
    const page = await findPage(req, p.slug!);
    return {
      status: 200,
      body: feed(page, await pageView(page)),
      type: "application/atom+xml; charset=utf-8",
    };
  });
  on("POST", "/api/public/pages/:slug/subscribe", async (req, p) => {
    const page = await findPage(req, p.slug!);
    const b = parse(
      z
        .object({ email: z.email().max(200).optional(), webhook: z.url().max(2000).optional() })
        .refine((x) => !!x.email !== !!x.webhook, "give an email address or a webhook URL"),
      req.body,
      "subscription",
    );
    const sub = {
      id: engine.id(),
      pageId: page.id,
      kind: b.email ? ("email" as const) : ("webhook" as const),
      target: (b.email ?? b.webhook)!,
      // A webhook is told on each update; an email address must confirm it wants the mail first.
      confirmed: !b.email,
      token: randomToken(),
      createdAt: now().toISOString(),
    };
    const existing = (await store.all("subscriber")).find(
      (s) => s.pageId === page.id && s.target === sub.target,
    );
    if (existing?.confirmed) return json({ subscribed: true, confirm: false }, 200);
    await store.put("subscriber", existing ? { ...existing, token: sub.token } : sub);
    if (b.email)
      await engine.send(
        {
          kind: "subscriber",
          subscriber: { ...sub, id: existing?.id ?? sub.id },
          page,
          unsubscribeUrl: engine.link(`api/public/unsubscribe/${sub.token}`),
        },
        {
          kind: "confirm",
          subject: `Confirm updates from ${page.title}`,
          text: `Open this link to get an email when ${page.title} posts an update: ${engine.link(`api/public/confirm/${sub.token}`)}\nIf you did not ask for this, ignore this email.`,
          severity: "info",
          url: engine.link(`api/public/confirm/${sub.token}`),
        },
        null,
      );
    return json({ subscribed: true, confirm: !!b.email }, 201);
  });
  const byToken = async (token: string) => (await store.all("subscriber")).find((s) => s.token === token);
  on("GET", "/api/public/confirm/:token", async (_req, p) => {
    const s = await byToken(p.token!);
    if (!s) throw new HttpError(404, "This link is not valid any more");
    await store.put("subscriber", { ...s, confirmed: true });
    return { confirmed: true };
  });
  on("GET", "/api/public/unsubscribe/:token", async (_req, p) => {
    const s = await byToken(p.token!);
    if (s) await store.remove("subscriber", s.id);
    return { unsubscribed: true };
  });

  // Heartbeats
  const heartbeat = async (req: ApiRequest, p: Record<string, string>) => {
    const msg = typeof req.body === "string" ? req.body : (req.query.get("msg") ?? "");
    if (!(await engine.ping(p.token!, msg)))
      throw new HttpError(404, "There is no heartbeat monitor with this URL");
    return { ok: true };
  };
  on("GET", "/api/heartbeat/:token", heartbeat);
  on("POST", "/api/heartbeat/:token", heartbeat);

  // Reports
  on("GET", "/api/reports", (req) => report(req));
  on("GET", "/api/reports/csv", async (req) => {
    const r = await report(req);
    const rows: unknown[][] = [
      [
        "Monitor",
        "Group",
        "Uptime %",
        "SLO %",
        "SLO met",
        "Down minutes",
        "Avg ms",
        "Max ms",
        "Checks",
        "Incidents",
      ],
    ];
    for (const m of r.monitors)
      rows.push([
        m.name,
        m.group,
        m.percent?.toFixed(3),
        m.slo.target,
        m.slo.met === null ? "" : m.slo.met ? "yes" : "no",
        Math.round(m.downSeconds / 60),
        m.avgLatencyMs,
        m.maxLatencyMs,
        m.checks,
        m.incidents,
      ]);
    return {
      status: 200,
      body: csv(rows),
      type: "text/csv; charset=utf-8",
      headers: {
        "content-disposition": `attachment; filename="watchkeeper-${r.from.slice(0, 10)}-${r.to.slice(0, 10)}.csv"`,
      },
    };
  });

  // Probes
  on(
    "GET",
    "/api/probes",
    async (req) => (need(req, "admin"), (await store.all("probe")).map(({ tokenHash: _, ...p }) => p)),
  );
  on("POST", "/api/probes", async (req) => {
    need(req, "admin");
    const b = parse(probeInput, req.body, "probe");
    const token = `wkp_${randomToken()}`;
    const probe = {
      ...b,
      id: engine.id(),
      tokenHash: await sha256(token),
      lastSeenAt: null,
      version: null,
      createdAt: now().toISOString(),
    };
    await store.put("probe", probe);
    const { tokenHash: _, ...view } = probe;
    // The token is shown once.
    return json({ ...view, token }, 201);
  });
  on("DELETE", "/api/probes/:id", async (req, p) => {
    need(req, "admin");
    const used = engine.listMonitors().filter((m) => m.locations.includes(p.id!));
    if (used.length)
      throw new HttpError(
        409,
        `${used.length} monitor(s) are checked from this probe, such as "${used[0]!.name}"; change them first`,
      );
    await store.remove("probe", p.id!);
    return json(null, 204);
  });
  const probeOf = async (req: ApiRequest) => {
    if (!req.bearer) throw new HttpError(401, "A probe sends its token as Authorization: Bearer wkp_…");
    const h = await sha256(req.bearer);
    const p = (await store.all("probe")).find((x) => x.tokenHash === h);
    if (!p)
      throw new HttpError(401, "This probe token is not known; create the probe again in Settings → Probes");
    return p;
  };
  on("GET", "/api/probe/jobs", async (req) => {
    const p = await probeOf(req);
    await store.put("probe", {
      ...p,
      lastSeenAt: now().toISOString(),
      version: req.query.get("version") ?? p.version,
    });
    return {
      probe: { id: p.id, name: p.name },
      monitors: engine
        .listMonitors()
        .filter((m) => !m.paused && m.type !== "heartbeat" && m.locations.includes(p.id))
        .map(({ id, name, type, target, intervalSeconds, timeoutSeconds, http, dns }) => ({
          id,
          name,
          type,
          target,
          intervalSeconds,
          timeoutSeconds,
          http,
          dns,
        })),
    };
  });
  on("POST", "/api/probe/results", async (req) => {
    const p = await probeOf(req);
    const b = parse(
      z.object({
        results: z
          .array(
            z.object({
              monitorId: z.string(),
              at: z.iso.datetime(),
              ok: z.boolean(),
              degraded: z.boolean().optional(),
              latencyMs: z.number().nullable(),
              message: z.string().max(500),
            }),
          )
          .max(1000),
      }),
      req.body,
      "results",
    );
    // A probe's clock may be off: never in the future.
    const limit = now().getTime();
    for (const r of b.results)
      await engine.ingest({ ...r, location: p.id, at: iso(Math.min(Date.parse(r.at), limit)) });
    await store.put("probe", { ...p, lastSeenAt: now().toISOString() });
    return { accepted: b.results.length };
  });

  // Deliveries, settings, discovery, about
  on("GET", "/api/deliveries", async (req) => {
    const me = need(req, "viewer");
    return (await store.all("delivery"))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, Number(req.query.get("limit") ?? 200))
      .map((d) => deliveryView(d, me));
  });
  on("GET", "/api/settings", async (req) => (need(req, "viewer"), engine.settings));
  on("PUT", "/api/settings", async (req) => {
    need(req, "admin");
    const s = parse(settingsInput, req.body, "settings");
    if (s.defaultPolicyId && !(await store.get("policy", s.defaultPolicyId)))
      throw new HttpError(400, `defaultPolicyId: there is no policy ${s.defaultPolicyId}`);
    return engine.saveSettings(s);
  });
  // White label: read without signing in (the sign-in and public pages use it), changed by administrators.
  on("GET", "/api/branding", async () => engine.branding);
  /** The logo as an image, for a place that wants a URL (Atrium's sidebar); Watchkeeper's mark when there is none. */
  on("GET", "/api/branding/logo", async (req) => {
    const b = engine.branding;
    const url = (req.query.get("theme") === "dark" && b.logoDark) || b.logo;
    const m = url && /^data:([^;]+);base64,(.*)$/.exec(url);
    if (!m) return { status: 302, body: null, headers: { location: "../../favicon.svg" } };
    return {
      status: 200,
      type: m[1]!,
      body: Uint8Array.from(atob(m[2]!), (c) => c.charCodeAt(0)),
      headers: {
        "cache-control": "no-cache",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
      },
    };
  });
  on("PUT", "/api/branding", async (req) => {
    need(req, "admin");
    if (engine.branding.locked)
      throw new HttpError(
        403,
        "The branding is set by this installation (BRAND_LOCKED) and cannot be changed here",
      );
    const { reset, ...patch } = parse(brandingPatch, req.body, "branding");
    return engine.saveBranding(reset ? null : patch);
  });
  on("GET", "/api/discovery", async (req) => {
    need(req, "admin");
    if (!host.discover) return { available: false, proposals: [] };
    const known = new Map(
      engine
        .listMonitors()
        .filter((m) => m.source)
        .map((m) => [`${m.source!.system}:${m.source!.ref}`, m]),
    );
    const proposals = await host.discover();
    const refs = new Set(proposals.map((p) => `${p.system}:${p.ref}`));
    return {
      available: true,
      proposals: proposals.map((p) => ({ ...p, monitorId: known.get(`${p.system}:${p.ref}`)?.id ?? null })),
      // Monitors whose service is gone from the source.
      gone: [...known.entries()].filter(([k]) => !refs.has(k)).map(([, m]) => ({ id: m.id, name: m.name })),
    };
  });
  on("POST", "/api/discovery/accept", async (req) => {
    const me = need(req, "admin");
    if (!host.discover)
      throw new HttpError(409, "Nothing to discover from: connect Watchkeeper to Atrium with archlens");
    const { refs } = parse(z.object({ refs: z.array(z.string()).min(1).max(500) }), req.body, "request");
    const proposals = await host.discover();
    const bySource = (system: string, ref: string) =>
      engine.listMonitors().find((m) => m.source?.system === system && m.source.ref === ref);
    const created: Monitor[] = [];
    // Dependencies first, so dependents can point at them.
    const pending = proposals.filter((p) => refs.includes(p.ref) && !bySource(p.system, p.ref));
    for (let pass = 0; pass < 5 && pending.length; pass++)
      for (const p of [...pending]) {
        const deps = p.dependsOnRefs.map((r) => bySource(p.system, r)?.id).filter((x): x is string => !!x);
        const waiting = p.dependsOnRefs.some((r) => pending.some((q) => q.ref === r));
        if (waiting && pass < 4) continue;
        created.push(
          await engine.createMonitor({
            name: p.name,
            type: p.type,
            target: p.target,
            group: p.group,
            dependsOn: deps,
            source: { system: p.system, ref: p.ref },
            ...(p.type === "http" ? { http: { health: !!p.health } as never } : {}),
          }),
        );
        pending.splice(pending.indexOf(p), 1);
      }
    return json({ created: created.length, monitors: created.map((m) => monitorView(m, me)) }, 201);
  });
  on(
    "GET",
    "/api/about",
    async (req) => (
      need(req, "viewer"),
      { name: engine.branding.name, roles: ROLES, ...(host.about?.() ?? {}) }
    ),
  );

  return async function handle(req: ApiRequest): Promise<ApiResponse> {
    try {
      for (const r of routes) {
        if (r.method !== req.method && !(req.method === "HEAD" && r.method === "GET")) continue;
        const m = r.pattern.exec(req.path);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
        const out = await r.fn(req, params);
        if (
          out &&
          typeof out === "object" &&
          "status" in out &&
          "body" in out &&
          Object.keys(out).every((k) => ["status", "body", "type", "headers"].includes(k))
        )
          return out as ApiResponse;
        return json(out);
      }
      return json({ error: `There is no ${req.method} ${req.path}` }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, issues: e.details }, e.status);
      console.error(e);
      return json({ error: "Something went wrong; the server log has the details" }, 500);
    }
  };
}

export type Api = ReturnType<typeof createApi>;
export { isUp };
