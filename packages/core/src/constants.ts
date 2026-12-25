/** Names and labels without zod, so the web app can import them without the validation code. */

export const ROLES = ["admin", "responder", "viewer"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrator",
  responder: "Responder",
  viewer: "Viewer",
};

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

export const MONITOR_STATUSES = ["up", "degraded", "down", "pending", "paused", "maintenance"] as const;
export type MonitorStatus = (typeof MONITOR_STATUSES)[number];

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

export const SEVERITIES = ["critical", "major", "minor"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const INCIDENT_STATUSES = ["open", "acknowledged", "resolved"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
/** What a status page shows for an incident. */
export const PUBLIC_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type PublicStatus = (typeof PUBLIC_STATUSES)[number];
