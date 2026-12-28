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

/**
 * White label: the name, tagline, colour and logo people see. An administrator sets them in Settings → Branding;
 * an installation can set defaults (BRAND_* on the server, VITE_BRAND_* for the static demo) and lock them.
 */
export interface Branding {
  name: string;
  /** Under the name on the sign-in page. */
  tagline: string;
  /** #rrggbb. Buttons, the chosen tab, links, focus rings: the shades for each theme are derived from it. */
  accent: string;
  /** data: URL (PNG, SVG, JPEG or WebP), or null for Watchkeeper's mark. */
  logo: string | null;
  /** For the dark theme, when the logo needs a light version. */
  logoDark: string | null;
  /** Hides "Powered by Watchkeeper" on the sign-in and public status pages. */
  hidePoweredBy: boolean;
}
export const DEFAULT_BRANDING: Branding = {
  name: "Watchkeeper",
  tagline: "Uptime, on-call and status pages",
  accent: "#f2a93b",
  logo: null,
  logoDark: null,
  hidePoweredBy: false,
};
export const MAX_LOGO_BYTES = 256 * 1024;
/** What the installation decides: defaults, and whether administrators may change them. */
export type BrandingDefaults = Partial<Branding> & { locked?: boolean };
/** Branding as the app uses it: what is in force, and whether it can be changed here. */
export type BrandingView = Branding & { locked: boolean; customised: boolean };
