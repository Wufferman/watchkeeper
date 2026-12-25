/**
 * Watchkeeper's domain: what is watched (monitors), who is told (channels, people, schedules, escalation policies),
 * what happened (incidents) and what the outside world sees (status pages). Inputs are validated with zod; stored
 * entities are the parsed inputs plus ids and times.
 */
import { z } from "zod";

export const ROLES = ["admin", "responder", "viewer"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrator",
  responder: "Responder",
  viewer: "Viewer",
};

const id = z.string().min(1).max(64);
const name = z.string().trim().min(1, "is required").max(120);

// ── Monitors ────────────────────────────────────────────────────────────────────────────────────────────────

export const MONITOR_TYPES = ["http", "tcp", "dns", "ping", "heartbeat"] as const;
export type MonitorType = (typeof MONITOR_TYPES)[number];
export const MONITOR_TYPE_LABELS: Record<MonitorType, string> = {
  http: "HTTP(S)",
  tcp: "TCP port",
  dns: "DNS record",
  ping: "Ping",
  heartbeat: "Heartbeat (push)",
};

export const DNS_RECORD_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "NS"] as const;

export const httpOptions = z.object({
  method: z.enum(["GET", "HEAD", "POST"]).default("GET"),
  /** Status codes that count as up, such as "200-299" or "200,301". */
  expectStatus: z.string().trim().max(60).default("200-399"),
  /** Text the body must contain. */
  keyword: z.string().max(200).optional(),
  /** The body must not contain this text. */
  keywordAbsent: z.string().max(200).optional(),
  /** Reads the body as Atrium's health@1: "down" is down, "degraded" is degraded. */
  health: z.boolean().default(false),
  followRedirects: z.boolean().default(true),
  headers: z.record(z.string(), z.string()).default({}),
  body: z.string().max(10_000).optional(),
  /** Warn this many days before the TLS certificate expires. 0 turns it off. */
  certificateDays: z.number().int().min(0).max(365).default(14),
});
export type HttpOptions = z.infer<typeof httpOptions>;

export const monitorInput = z
  .object({
    name,
    type: z.enum(MONITOR_TYPES),
    /** A URL (http), host:port (tcp), host name (dns, ping); unused for heartbeats. */
    target: z.string().trim().max(2000).default(""),
    intervalSeconds: z.number().int().min(10).max(86_400).default(60),
    timeoutSeconds: z.number().int().min(1).max(120).default(10),
    /** Failed checks in a row before the monitor is down. */
    confirmations: z.number().int().min(1).max(10).default(3),
    /** Slower than this is degraded (not down). 0 turns it off. */
    degradedMs: z.number().int().min(0).max(120_000).default(0),
    /** A heartbeat may be this late before it counts as missed. */
    graceSeconds: z.number().int().min(0).max(86_400).default(60),
    http: httpOptions.optional(),
    dns: z
      .object({
        recordType: z.enum(DNS_RECORD_TYPES).default("A"),
        /** One of the answers must equal this. Empty: any answer is up. */
        expected: z.string().trim().max(500).optional(),
      })
      .optional(),
    group: z.string().trim().max(80).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
    /** Monitors this one depends on: while one of them is down, this one is part of its incident. */
    dependsOn: z.array(id).max(50).default([]),
    /** The escalation policy for its incidents; the default policy when unset. */
    policyId: id.optional(),
    /** Where it is checked from: "local" (this server) and remote probe ids. A majority must agree on down. */
    locations: z.array(id).min(1).max(10).default(["local"]),
    /** Availability target in percent, for reports. */
    sloTarget: z.number().min(50).max(100).default(99.9),
    /** Where the monitor came from, such as an archlens service. */
    source: z.object({ system: z.string().max(64), ref: z.string().max(200) }).optional(),
    paused: z.boolean().default(false),
  })
  .superRefine((m, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (m.type === "http") {
      try {
        const u = new URL(m.target);
        if (!/^https?:$/.test(u.protocol)) issue("target", "must be an http:// or https:// URL");
      } catch {
        issue("target", "must be a URL, such as https://example.com/health");
      }
    } else if (m.type === "tcp") {
      if (!/^[^\s:]+:\d{1,5}$/.test(m.target) && !/^\[[0-9a-f:]+\]:\d{1,5}$/i.test(m.target))
        issue("target", "must be host:port, such as db.internal:5432");
    } else if (m.type === "dns" || m.type === "ping") {
      if (!/^[a-z0-9.-]+$/i.test(m.target) && !/^[0-9a-f:]+$/i.test(m.target))
        issue("target", "must be a host name or IP address, such as example.com");
    }
    if (m.timeoutSeconds >= m.intervalSeconds) issue("timeoutSeconds", "must be shorter than the interval");
  });
export type MonitorInput = z.input<typeof monitorInput>;

export interface Monitor extends z.infer<typeof monitorInput> {
  id: string;
  /** The secret in a heartbeat monitor's push URL. */
  heartbeatToken?: string;
  createdAt: string;
  updatedAt: string;
}

export const MONITOR_STATUSES = ["up", "degraded", "down", "pending", "paused", "maintenance"] as const;
export type MonitorStatus = (typeof MONITOR_STATUSES)[number];

/** One location's view of a monitor. */
export interface LocationState {
  ok: boolean;
  /** Failed checks in a row. */
  failures: number;
  lastAt: string;
  message: string;
}

export interface MonitorState {
  id: string;
  status: MonitorStatus;
  /** When the status last changed. */
  since: string;
  lastCheckAt: string | null;
  nextCheckAt: string;
  latencyMs: number | null;
  message: string;
  locations: Record<string, LocationState>;
  /** Status changes in the flapping window (timestamps). */
  changes: string[];
  flapping: boolean;
  /** For heartbeats: the last ping. */
  lastPingAt?: string | null;
  certificate?: { expiresAt: string; issuer?: string; warnedAt?: string | null } | null;
  /** The open incident this monitor is part of. */
  incidentId?: string | null;
  /** The last up result said degraded (for example a health endpoint). */
  degradedHint?: boolean;
}

export interface CheckResult {
  monitorId: string;
  at: string;
  location: string;
  ok: boolean;
  /** Up but slow, or a health endpoint said degraded. */
  degraded?: boolean;
  latencyMs: number | null;
  message: string;
  certificate?: { expiresAt: string; issuer?: string } | null;
}

/** An hour of results for a monitor, kept for reports. */
export interface Rollup {
  monitorId: string;
  /** Start of the hour, ISO. */
  hour: string;
  total: number;
  up: number;
  latencySum: number;
  latencyMax: number;
  /** Seconds the monitor was down in this hour (from status changes, not samples). */
  downSeconds: number;
}

// ── People and notifications ────────────────────────────────────────────────────────────────────────────────

export const userInput = z.object({
  email: z.email().max(200),
  name,
  role: z.enum(ROLES).default("responder"),
  timezone: z.string().max(60).default("UTC"),
  /** Where this person is told: email, plus a ntfy topic for phone pushes. */
  notify: z
    .object({
      email: z.boolean().default(true),
      ntfyTopic: z.string().trim().max(200).optional(),
    })
    .default({ email: true }),
});
export interface User extends z.infer<typeof userInput> {
  id: string;
  passwordHash?: string | null;
  createdAt: string;
}

export const CHANNEL_TYPES = ["email", "webhook", "slack", "teams", "discord", "ntfy", "atrium"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];
export const CHANNEL_TYPE_LABELS: Record<ChannelType, string> = {
  email: "Email",
  webhook: "Webhook",
  slack: "Slack",
  teams: "Microsoft Teams",
  discord: "Discord",
  ntfy: "ntfy (phone push)",
  atrium: "Atrium notifications",
};

export const channelInput = z
  .object({
    name,
    type: z.enum(CHANNEL_TYPES),
    /** Email: addresses; ntfy: topic URL; the others: webhook URL. Atrium needs nothing. */
    target: z.string().trim().max(2000).default(""),
    /** Also tell this channel about recoveries and acknowledgements. */
    followUps: z.boolean().default(true),
  })
  .superRefine((c, ctx) => {
    if (c.type === "atrium") return;
    if (c.type === "email") {
      const bad = c.target.split(/[,\s]+/).filter((a) => a && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a));
      if (!c.target.trim() || bad.length)
        ctx.addIssue({ code: "custom", path: ["target"], message: "must be one or more email addresses" });
      return;
    }
    try {
      const u = new URL(c.target);
      if (!/^https?:$/.test(u.protocol)) throw new Error();
    } catch {
      ctx.addIssue({ code: "custom", path: ["target"], message: "must be an https:// URL" });
    }
  });
export interface Channel extends z.infer<typeof channelInput> {
  id: string;
  createdAt: string;
}

export const overrideInput = z.object({
  userId: id,
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});

export const scheduleInput = z.object({
  name,
  timezone: z.string().max(60).default("UTC"),
  /** People in turn, each for one shift. */
  rotation: z.array(id).min(1).max(50),
  /** When the first person's first shift starts (ISO). */
  startsAt: z.iso.datetime({ offset: true }),
  shiftHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 28)
    .default(168),
  overrides: z.array(overrideInput).max(200).default([]),
});
export interface Schedule extends z.infer<typeof scheduleInput> {
  id: string;
  createdAt: string;
}

export const targetRef = z.object({ kind: z.enum(["schedule", "user", "channel"]), id });
export type TargetRef = z.infer<typeof targetRef>;

export const policyInput = z.object({
  name,
  steps: z
    .array(
      z.object({
        /** Minutes after the previous step without an acknowledgement. The first step's is ignored. */
        afterMinutes: z.number().int().min(0).max(1440).default(10),
        targets: z.array(targetRef).min(1).max(20),
      }),
    )
    .min(1)
    .max(10),
  /** Run the steps again this many times while nobody acknowledges. */
  repeat: z.number().int().min(0).max(10).default(1),
});
export interface Policy extends z.infer<typeof policyInput> {
  id: string;
  createdAt: string;
}

// ── Incidents, maintenance, status pages ────────────────────────────────────────────────────────────────────

export const SEVERITIES = ["critical", "major", "minor"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const INCIDENT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
/** What a status page shows for an incident. */
export const PUBLIC_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type PublicStatus = (typeof PUBLIC_STATUSES)[number];

export interface TimelineEntry {
  at: string;
  kind:
    | "opened"
    | "down"
    | "up"
    | "notified"
    | "escalated"
    | "acknowledged"
    | "resolved"
    | "note"
    | "update"
    | "merged"
    | "reopened"
    | "linked";
  text: string;
  by?: string | null;
}

export interface PublicUpdate {
  at: string;
  status: PublicStatus;
  message: string;
}

export interface Incident {
  id: string;
  number: number;
  title: string;
  status: IncidentStatus;
  severity: Severity;
  /** The monitor that went down first (the probable cause), if any. */
  rootMonitorId: string | null;
  monitorIds: string[];
  openedAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedAt: string | null;
  /** Resolve by itself when all its monitors are up again. */
  autoResolve: boolean;
  escalation: {
    policyId: string | null;
    step: number;
    round: number;
    nextAt: string | null;
    /** Who was told so far ("user:<id>", "channel:<id>"), for follow-ups. */
    notified: string[];
  };
  timeline: TimelineEntry[];
  /** Shown on status pages; empty keeps it internal. */
  updates: PublicUpdate[];
  postmortem: string;
  /** Records in other systems, such as the Fathom incident. */
  links: { system: string; ref: string; url?: string }[];
  mergedInto?: string | null;
}

export const incidentInput = z.object({
  title: name,
  severity: z.enum(SEVERITIES).default("major"),
  monitorIds: z.array(id).max(100).default([]),
  policyId: id.optional(),
  message: z.string().max(5000).optional(),
});

export const maintenanceInput = z
  .object({
    title: name,
    description: z.string().max(5000).default(""),
    monitorIds: z.array(id).min(1, "pick at least one monitor").max(500),
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
  })
  .refine((m) => Date.parse(m.endsAt) > Date.parse(m.startsAt), {
    path: ["endsAt"],
    message: "must be after the start",
  });
export interface Maintenance extends z.infer<typeof maintenanceInput> {
  id: string;
  createdAt: string;
}

export const pageInput = z.object({
  title: name,
  /** The page's address: /status/<slug>. */
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "must be lower-case letters, digits and -"),
  public: z.boolean().default(true),
  description: z.string().max(2000).default(""),
  /** Served at the root of this host name too, such as status.example.com. */
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, "must be a host name, such as status.example.com")
    .optional()
    .or(z.literal("").transform(() => undefined)),
  brand: z
    .object({
      color: z
        .string()
        .regex(/^#[0-9a-f]{6}$/i, "must be a colour such as #0b7285")
        .default("#0b7285"),
      logoUrl: z
        .url()
        .max(2000)
        .optional()
        .or(z.literal("").transform(() => undefined)),
    })
    .default({ color: "#0b7285" }),
  components: z
    .array(
      z.object({
        monitorId: id,
        label: z.string().trim().max(120).optional(),
        group: z.string().trim().max(80).optional(),
      }),
    )
    .max(500)
    .default([]),
  /** Show response times as well as status. */
  showLatency: z.boolean().default(false),
});
export interface StatusPage extends z.infer<typeof pageInput> {
  id: string;
  createdAt: string;
}

export interface Subscriber {
  id: string;
  pageId: string;
  kind: "email" | "webhook";
  target: string;
  confirmed: boolean;
  /** Secret for confirming and unsubscribing. */
  token: string;
  createdAt: string;
}

export const probeInput = z.object({ name, location: z.string().trim().min(1).max(80) });
export interface Probe extends z.infer<typeof probeInput> {
  id: string;
  tokenHash: string;
  lastSeenAt: string | null;
  version: string | null;
  createdAt: string;
}

/** A notification as it was sent, for the delivery log. */
export interface Delivery {
  id: string;
  at: string;
  channel: string;
  channelType: ChannelType | "user";
  to: string;
  subject: string;
  ok: boolean;
  error: string | null;
  incidentId: string | null;
}

export const settingsInput = z.object({
  name: z.string().trim().min(1).max(60).default("Watchkeeper"),
  defaultPolicyId: id.nullable().default(null),
  /** Raw results are kept this many days; hourly rollups 400 days. */
  retentionDays: z.number().int().min(1).max(90).default(30),
  /** Status changes in 30 minutes before a monitor counts as flapping. */
  flapThreshold: z.number().int().min(3).max(50).default(6),
});
export type Settings = z.infer<typeof settingsInput>;
export const DEFAULT_SETTINGS: Settings = settingsInput.parse({});

/** The kinds kept in the document store, with their shapes. */
export interface Entities {
  user: User;
  monitor: Monitor;
  state: MonitorState;
  channel: Channel;
  schedule: Schedule;
  policy: Policy;
  incident: Incident;
  maintenance: Maintenance;
  page: StatusPage;
  subscriber: Subscriber;
  probe: Probe;
  delivery: Delivery;
  session: { id: string; userId: string; csrf: string; createdAt: string; expiresAt: string };
  meta: { id: string; value: unknown };
}
export type Kind = keyof Entities;
