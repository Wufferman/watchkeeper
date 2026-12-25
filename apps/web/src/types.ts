import type {
  CheckResult,
  Incident,
  IncidentStatus,
  Maintenance,
  Monitor,
  MonitorState,
  MonitorStatus,
  PageStatus,
  Severity,
  Slo,
  Uptime,
  User,
} from "@watchkeeper/core";

export type Me = Omit<User, "passwordHash"> & { hasPassword?: boolean };

export interface Session {
  user: Me | null;
  csrf: string | null;
  setupNeeded: boolean;
  sso: { name: string; start: string } | null;
  name: string;
  demo?: boolean;
}

export interface MonitorRow {
  id: string;
  name: string;
  type: Monitor["type"];
  target: string;
  group: string | null;
  tags: string[];
  paused: boolean;
  dependsOn: string[];
  intervalSeconds: number;
  state: MonitorState;
  spark: (number | null)[];
  uptime24h: number | null;
  uptime30d: number | null;
  sloTarget: number;
}

export interface IncidentSummary {
  id: string;
  number: number;
  title: string;
  status: IncidentStatus;
  severity: Severity;
  openedAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedAt: string | null;
  monitorIds: string[];
  rootMonitorId: string | null;
  public: boolean;
  mergedInto: string | null;
}

export interface Overview {
  name: string;
  counts: Record<MonitorStatus, number>;
  monitors: MonitorRow[];
  incidents: IncidentSummary[];
  onCall: { scheduleId: string; schedule: string; user: { id: string; name: string } | null }[];
  maintenance: Maintenance[];
}

export type MonitorView = Monitor & { heartbeatUrl?: string; state: MonitorState };

export interface MonitorDetail {
  monitor: MonitorView;
  chart: { at: string; up: number | null; latencyMs: number | null }[];
  recent: CheckResult[];
  uptime: Record<"24h" | "7d" | "30d" | "90d", Uptime>;
  slo: Slo;
  bars: { day: string; percent: number | null; downSeconds: number }[];
  incidents: IncidentSummary[];
  dependsOn: { id: string; name: string; status?: MonitorStatus }[];
  dependents: { id: string; name: string; status: MonitorStatus }[];
  inMaintenance: boolean;
}

export type IncidentDetail = Incident & {
  people: Record<string, { id: string; name: string }>;
  monitors: { id: string; name: string; status: MonitorStatus | null }[];
};

export interface PublicPage {
  page: {
    title: string;
    slug: string;
    description: string;
    brand: { color: string; logoUrl?: string };
    public: boolean;
    showLatency: boolean;
  };
  overall: PageStatus;
  groups: {
    name: string | null;
    components: {
      id: string;
      label: string;
      status: PageStatus;
      bars: { day: string; percent: number | null; downSeconds: number }[];
      uptime90: number | null;
      latencyMs?: number | null;
    }[];
  }[];
  incidents: {
    id: string;
    title: string;
    resolved: boolean;
    openedAt: string;
    resolvedAt: string | null;
    updates: { at: string; status: string; message: string }[];
    components: string[];
  }[];
  maintenance: {
    id: string;
    title: string;
    description: string;
    startsAt: string;
    endsAt: string;
    active: boolean;
  }[];
  updatedAt: string;
}
