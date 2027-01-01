import {
  DEFAULT_BRANDING,
  DEFAULT_SETTINGS,
  type Branding,
  type BrandingDefaults,
  type BrandingView,
  monitorInput,
  publicTarget,
  type Channel,
  type CheckResult,
  type Incident,
  type Maintenance,
  type Monitor,
  type MonitorInput,
  type MonitorState,
  type Policy,
  type PublicStatus,
  type Settings,
  type Severity,
  type StatusPage,
  type Subscriber,
  type TargetRef,
  type User,
} from "./model.js";
import { onCallAt } from "./oncall.js";
import { applyResult, initialState, settle } from "./state.js";
import { hourOf, type Store } from "./store.js";

export type CheckOutcome = Omit<CheckResult, "monitorId" | "at" | "location">;
/** Runs one check of a monitor from this server. */
export type Checker = (m: Monitor, signal: AbortSignal) => Promise<CheckOutcome>;

export type MessageKind =
  "down" | "up" | "acknowledged" | "resolved" | "escalated" | "certificate" | "test" | "update" | "confirm";

export interface Message {
  kind: MessageKind;
  subject: string;
  text: string;
  severity: Severity | "info";
  incident?: Incident;
  monitor?: Monitor;
  /** The incident (or monitor) in Watchkeeper. */
  url?: string;
}

export type Recipient =
  | { kind: "channel"; channel: Channel }
  | { kind: "user"; user: User; ackUrl?: string }
  | { kind: "subscriber"; subscriber: Subscriber; page: StatusPage; unsubscribeUrl: string };

/** Sends a message; throws when it could not. */
export interface Notifier {
  send(to: Recipient, msg: Message): Promise<void>;
}

export type EngineEvent =
  | { type: "monitor.down" | "monitor.up"; monitor: Monitor; state: MonitorState; incident: Incident | null }
  | {
      type: "incident.opened" | "incident.acknowledged" | "incident.resolved" | "incident.updated";
      incident: Incident;
    };

export interface EngineOptions {
  store: Store;
  checker: Checker;
  notifier: Notifier;
  /** The address people use, for links in messages. */
  publicUrl: string;
  /** Signs acknowledgement links (HMAC on the server). */
  sign: (data: string) => string;
  clock?: () => Date;
  onEvent?: (e: EngineEvent) => void | Promise<void>;
  log?: (msg: string, err?: unknown) => void;
  /** Checks run at once at most. */
  concurrency?: number;
  /** The installation's branding defaults, and whether administrators may change them. */
  branding?: BrandingDefaults;
  newId?: () => string;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

const ACK_LINK_HOURS = 24;
const DELIVERY_LOG = 500;

export class Engine {
  readonly store: Store;
  private monitors = new Map<string, Monitor>();
  private states = new Map<string, MonitorState>();
  private maintenance: Maintenance[] = [];
  private settingsValue: Settings = DEFAULT_SETTINGS;
  private savedBranding: Partial<Branding> | null = null;
  private running = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastPrune = 0;
  readonly now: () => Date;
  readonly id: () => string;

  constructor(private o: EngineOptions) {
    this.store = o.store;
    this.now = o.clock ?? (() => new Date());
    this.id = o.newId ?? (() => crypto.randomUUID());
  }

  /** Loads monitors and their state. Call once before tick. */
  async start() {
    const now = this.now();
    this.settingsValue = {
      ...DEFAULT_SETTINGS,
      ...((await this.store.get("meta", "settings"))?.value as object),
    };
    this.savedBranding = ((await this.store.get("meta", "branding"))?.value as Partial<Branding>) ?? null;
    this.maintenance = await this.store.all("maintenance");
    for (const m of await this.store.all("monitor")) this.monitors.set(m.id, m);
    for (const s of await this.store.all("state")) if (this.monitors.has(s.id)) this.states.set(s.id, s);
    for (const m of this.monitors.values())
      if (!this.states.has(m.id)) {
        const s = initialState(m, now, Math.random() * m.intervalSeconds * 1000);
        this.states.set(m.id, s);
        await this.store.put("state", s);
      }
  }

  /** Runs `fn` after every earlier change, so changes never interleave. */
  lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private log(msg: string, err?: unknown) {
    (this.o.log ?? ((m, e) => console.error(`[watchkeeper] ${m}`, e ?? "")))(msg, err);
  }
  private emit(e: EngineEvent) {
    if (!this.o.onEvent) return;
    Promise.resolve()
      .then(() => this.o.onEvent!(e))
      .catch((err) => this.log(`event ${e.type} failed`, err));
  }

  // ── Reading ──────────────────────────────────────────────────────────────────────────────────────────────

  get settings() {
    return this.settingsValue;
  }
  /** Saved by an administrator, over the installation's defaults, over Watchkeeper's own; locked ignores saved. */
  get branding(): BrandingView {
    const { locked = false, ...defaults } = this.o.branding ?? {};
    const saved = locked ? null : this.savedBranding;
    return {
      ...DEFAULT_BRANDING,
      ...defined(defaults),
      ...defined(saved ?? {}),
      locked,
      customised: !!saved,
    };
  }
  listMonitors() {
    return [...this.monitors.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  monitor(id: string) {
    const m = this.monitors.get(id);
    if (!m) throw new HttpError(404, `There is no monitor ${id}`);
    return m;
  }
  state(id: string) {
    return this.states.get(id)!;
  }
  inMaintenance(monitorId: string, at = this.now()) {
    const t = at.getTime();
    return this.maintenance.some(
      (w) => w.monitorIds.includes(monitorId) && Date.parse(w.startsAt) <= t && t < Date.parse(w.endsAt),
    );
  }
  maintenanceWindows() {
    return [...this.maintenance];
  }
  link(path: string) {
    return new URL(path.replace(/^\//, ""), this.o.publicUrl.replace(/\/?$/, "/")).href;
  }

  // ── Monitors ─────────────────────────────────────────────────────────────────────────────────────────────

  private check(input: unknown) {
    const parsed = monitorInput.safeParse(input);
    if (!parsed.success) throw new HttpError(400, "The monitor is not valid", parsed.error.issues);
    const m = parsed.data;
    for (const d of m.dependsOn)
      if (!this.monitors.has(d)) throw new HttpError(400, `dependsOn: there is no monitor ${d}`);
    return m;
  }

  createMonitor(input: MonitorInput) {
    return this.lock(async () => {
      const at = this.now().toISOString();
      const m: Monitor = { ...this.check(input), id: this.id(), createdAt: at, updatedAt: at };
      if (m.type === "heartbeat") m.heartbeatToken = randomToken();
      this.monitors.set(m.id, m);
      const s = initialState(m, this.now());
      this.states.set(m.id, s);
      await this.store.put("monitor", m);
      await this.store.put("state", s);
      return m;
    });
  }

  updateMonitor(id: string, input: MonitorInput) {
    return this.lock(async () => {
      const old = this.monitor(id);
      const next: Monitor = {
        ...old,
        ...this.check(input),
        id,
        createdAt: old.createdAt,
        updatedAt: this.now().toISOString(),
      };
      if (next.dependsOn.includes(id) || this.dependsOnTransitively(next, id))
        throw new HttpError(400, "dependsOn: a monitor cannot depend on itself, directly or through others");
      if (next.type === "heartbeat" && !next.heartbeatToken) next.heartbeatToken = randomToken();
      this.monitors.set(id, next);
      const s = this.states.get(id)!;
      // A changed check starts afresh.
      if (
        old.type !== next.type ||
        old.target !== next.target ||
        old.locations.join() !== next.locations.join()
      ) {
        s.locations = {};
        s.nextCheckAt = this.now().toISOString();
      }
      const ev = settle(next, s, s.status, this.settleOpts(id));
      await this.store.put("monitor", next);
      await this.commit(next, ev.state, ev.change);
      return next;
    });
  }

  private dependsOnTransitively(m: Monitor, target: string, seen = new Set<string>()): boolean {
    for (const d of m.dependsOn) {
      if (d === target) return true;
      if (seen.has(d)) continue;
      seen.add(d);
      const dm = this.monitors.get(d);
      if (dm && this.dependsOnTransitively(dm, target, seen)) return true;
    }
    return false;
  }

  deleteMonitor(id: string) {
    return this.lock(async () => {
      this.monitor(id);
      this.monitors.delete(id);
      this.states.delete(id);
      for (const m of this.monitors.values())
        if (m.dependsOn.includes(id)) {
          m.dependsOn = m.dependsOn.filter((d) => d !== id);
          await this.store.put("monitor", m);
        }
      await this.store.remove("monitor", id);
      await this.store.remove("state", id);
    });
  }

  setPaused(id: string, paused: boolean) {
    return this.lock(async () => {
      const m = { ...this.monitor(id), paused, updatedAt: this.now().toISOString() };
      this.monitors.set(id, m);
      const s = this.states.get(id)!;
      if (!paused) {
        s.locations = {};
        s.nextCheckAt = this.now().toISOString();
      }
      const ev = settle(m, s, s.status, this.settleOpts(id));
      await this.store.put("monitor", m);
      await this.commit(m, ev.state, ev.change);
      return m;
    });
  }

  /** Checks a monitor now, from this server, and waits for the result. */
  async checkNow(id: string) {
    const m = this.monitor(id);
    if (m.type === "heartbeat") return this.state(id);
    await this.runCheck(m);
    return this.state(id);
  }

  // ── The loop ─────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Runs due checks, escalations and maintenance changes. With `wait` (the default, for tests and the demo) it
   * resolves when the started checks are done; the server does not wait, so one slow target delays nothing else.
   */
  async tick({ wait = true }: { wait?: boolean } = {}) {
    const now = this.now();
    const due: Promise<void>[] = [];
    const limit = this.o.concurrency ?? 50;
    for (const m of this.monitors.values()) {
      const s = this.states.get(m.id)!;
      const inMaint = this.inMaintenance(m.id, now);
      if ((s.status === "maintenance") !== inMaint && !m.paused)
        await this.lock(async () => {
          const ev = settle(m, s, s.status, this.settleOpts(m.id));
          await this.commit(m, ev.state, ev.change);
        });
      if (m.paused || this.running.has(m.id) || Date.parse(s.nextCheckAt) > now.getTime()) continue;
      if (this.running.size >= limit) break;
      if (m.type === "heartbeat") due.push(this.heartbeatCheck(m));
      else if (m.locations.includes("local")) due.push(this.runCheck(m));
      else
        await this.lock(async () => {
          // Checked only by probes: just move the schedule on.
          s.nextCheckAt = new Date(now.getTime() + m.intervalSeconds * 1000).toISOString();
          await this.store.put("state", s);
        });
    }
    if (wait) await Promise.all(due);
    await this.escalate();
    if (now.getTime() - this.lastPrune > 3_600_000) {
      this.lastPrune = now.getTime();
      const day = 86_400_000;
      await this.store
        .prune({
          results: new Date(now.getTime() - this.settings.retentionDays * day).toISOString(),
          rollups: new Date(now.getTime() - 400 * day).toISOString(),
        })
        .catch((e) => this.log("pruning failed", e));
    }
  }

  private async runCheck(m: Monitor) {
    this.running.add(m.id);
    const started = this.now();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), m.timeoutSeconds * 1000);
    let outcome: CheckOutcome;
    try {
      outcome = await this.o.checker(m, ctl.signal);
    } catch (e) {
      outcome = {
        ok: false,
        latencyMs: null,
        message: ctl.signal.aborted ? `No answer within ${m.timeoutSeconds} s` : errorText(e),
      };
    } finally {
      clearTimeout(timer);
    }
    try {
      await this.ingest({ ...outcome, monitorId: m.id, at: started.toISOString(), location: "local" });
    } finally {
      this.running.delete(m.id);
    }
  }

  private async heartbeatCheck(m: Monitor) {
    const s = this.states.get(m.id)!;
    const now = this.now();
    const last = s.lastPingAt ? Date.parse(s.lastPingAt) : Date.parse(m.createdAt);
    const late = now.getTime() - last > (m.intervalSeconds + m.graceSeconds) * 1000;
    // Before the first ping, a new heartbeat stays pending rather than down.
    if (!s.lastPingAt && !late) {
      await this.lock(async () => {
        s.nextCheckAt = new Date(now.getTime() + 15_000).toISOString();
      });
      return;
    }
    await this.ingest({
      monitorId: m.id,
      at: now.toISOString(),
      location: "local",
      ok: !late,
      latencyMs: null,
      message: late
        ? `No ping since ${s.lastPingAt ? new Date(last).toISOString() : "it was created"}`
        : `Last ping ${Math.round((now.getTime() - last) / 1000)} s ago`,
    });
  }

  /** A heartbeat ping. Returns false for an unknown token. */
  ping(token: string, message = "") {
    const m = [...this.monitors.values()].find((x) => x.type === "heartbeat" && x.heartbeatToken === token);
    if (!m) return Promise.resolve(false);
    return this.lock(async () => {
      const s = this.states.get(m.id)!;
      s.lastPingAt = this.now().toISOString();
      await this.store.put("state", s);
      return true;
    }).then(async (ok) => {
      if (!m.paused)
        await this.ingest({
          monitorId: m.id,
          at: this.now().toISOString(),
          location: "local",
          ok: true,
          latencyMs: null,
          message: message ? `Ping: ${message.slice(0, 200)}` : "Ping received",
        });
      return ok;
    });
  }

  private settleOpts(monitorId: string) {
    return {
      now: this.now(),
      inMaintenance: this.inMaintenance(monitorId),
      flapThreshold: this.settings.flapThreshold,
    };
  }

  /** Takes in a check result, from this server or a probe. */
  ingest(r: CheckResult) {
    return this.lock(async () => {
      const m = this.monitors.get(r.monitorId);
      if (!m || m.paused || !m.locations.includes(r.location)) return;
      const prev = this.states.get(m.id)!;
      const ev = applyResult(m, prev, r, this.settleOpts(m.id));
      if (r.location === "local" || !m.locations.includes("local"))
        // A heartbeat is looked at every minute, so a missed ping shows soon after its grace period.
        ev.state.nextCheckAt = new Date(
          Date.parse(r.at) +
            (m.type === "heartbeat" ? Math.min(60, m.intervalSeconds) : m.intervalSeconds) * 1000,
        ).toISOString();
      await this.store.addResults([r]);
      const downSeconds =
        prev.status === "down" && prev.lastCheckAt
          ? Math.min(3600, Math.max(0, (Date.parse(r.at) - Date.parse(prev.lastCheckAt)) / 1000))
          : 0;
      await this.store.addRollup({
        monitorId: m.id,
        hour: hourOf(r.at),
        total: 1,
        up: r.ok ? 1 : 0,
        latencySum: r.latencyMs ?? 0,
        latencyMax: r.latencyMs ?? 0,
        downSeconds,
      });
      await this.commit(m, ev.state, ev.change);
      await this.certificateWarning(m, ev.state);
    });
  }

  /** Stores a new state and acts on a status change. Runs inside the lock. */
  private async commit(m: Monitor, s: MonitorState, change?: { from: string; to: string }) {
    this.states.set(m.id, s);
    if (change?.to === "down") await this.wentDown(m, s);
    else if (change?.from === "down") await this.cameUp(m, s);
    await this.store.put("state", s);
  }

  // ── Incidents ────────────────────────────────────────────────────────────────────────────────────────────

  private ancestors(m: Monitor, seen = new Set<string>()): Monitor[] {
    const out: Monitor[] = [];
    for (const d of m.dependsOn) {
      if (seen.has(d)) continue;
      seen.add(d);
      const dm = this.monitors.get(d);
      if (dm) out.push(dm, ...this.ancestors(dm, seen));
    }
    return out;
  }

  private async nextNumber() {
    const n = (((await this.store.get("meta", "incident-number"))?.value as number) ?? 0) + 1;
    await this.store.put("meta", { id: "incident-number", value: n });
    return n;
  }

  private async wentDown(m: Monitor, s: MonitorState) {
    const at = this.now().toISOString();
    // A dependency is down already: this monitor is part of that incident, and nobody is told again.
    for (const a of this.ancestors(m)) {
      const as = this.states.get(a.id);
      if (as?.status !== "down" || !as.incidentId) continue;
      const inc = await this.store.get("incident", as.incidentId);
      if (!inc || inc.status === "resolved") continue;
      if (!inc.monitorIds.includes(m.id)) inc.monitorIds.push(m.id);
      inc.timeline.push({
        at,
        kind: "down",
        text: `${m.name} is down too (it depends on ${a.name}): ${s.message}`,
      });
      await this.store.put("incident", inc);
      s.incidentId = inc.id;
      this.emit({ type: "monitor.down", monitor: m, state: s, incident: inc });
      return;
    }
    // Flapping: reopen the recent incident quietly instead of a new alert every few minutes.
    if (s.flapping) {
      const recent = (await this.store.all("incident"))
        .filter((i) => i.monitorIds.includes(m.id) && !i.mergedInto)
        .sort((a, b) => b.openedAt.localeCompare(a.openedAt))[0];
      if (
        recent &&
        (recent.status !== "resolved" || this.now().getTime() - Date.parse(recent.resolvedAt!) < 3_600_000)
      ) {
        if (recent.status === "resolved") {
          recent.status = recent.acknowledgedAt ? "acknowledged" : "open";
          recent.resolvedAt = null;
          recent.timeline.push({
            at,
            kind: "reopened",
            text: `${m.name} is down again; it is flapping, so nobody was told`,
          });
        } else recent.timeline.push({ at, kind: "down", text: `${m.name} is down again (flapping)` });
        await this.store.put("incident", recent);
        s.incidentId = recent.id;
        this.emit({ type: "monitor.down", monitor: m, state: s, incident: recent });
        return;
      }
    }
    const inc = await this.openIncident({
      title: `${m.name} is down`,
      severity: "major",
      monitorIds: [m.id],
      rootMonitorId: m.id,
      policyId: m.policyId ?? null,
      text: s.message,
      autoResolve: true,
    });
    s.incidentId = inc.id;
    // Incidents opened just before for monitors that depend on this one now belong to this one.
    const dependents = [...this.monitors.values()].filter((x) =>
      this.ancestors(x).some((a) => a.id === m.id),
    );
    for (const d of dependents) {
      const ds = this.states.get(d.id);
      if (!ds?.incidentId || ds.incidentId === inc.id) continue;
      const other = await this.store.get("incident", ds.incidentId);
      if (!other || other.status !== "open" || other.rootMonitorId !== d.id) continue;
      other.status = "resolved";
      other.resolvedAt = at;
      other.mergedInto = inc.id;
      other.escalation.nextAt = null;
      other.timeline.push({
        at,
        kind: "merged",
        text: `Part of incident #${inc.number}: ${m.name}, which ${d.name} depends on, is down`,
      });
      await this.store.put("incident", other);
      for (const id of other.monitorIds) {
        if (!inc.monitorIds.includes(id)) inc.monitorIds.push(id);
        const st = this.states.get(id);
        if (st) {
          st.incidentId = inc.id;
          await this.store.put("state", st);
        }
      }
      inc.timeline.push({
        at,
        kind: "merged",
        text: `Incident #${other.number} (${d.name}) merged in: it depends on ${m.name}`,
      });
    }
    await this.store.put("incident", inc);
    this.emit({ type: "monitor.down", monitor: m, state: s, incident: inc });
  }

  private async cameUp(m: Monitor, s: MonitorState) {
    const at = this.now().toISOString();
    const incId = s.incidentId;
    s.incidentId = null;
    const inc = incId ? await this.store.get("incident", incId) : undefined;
    this.emit({ type: "monitor.up", monitor: m, state: s, incident: inc ?? null });
    if (!inc || inc.status === "resolved") return;
    const downFor = humanDuration(Date.parse(at) - Date.parse(inc.openedAt));
    inc.timeline.push({ at, kind: "up", text: `${m.name} is up again: ${s.message}` });
    const stillDown = inc.monitorIds.filter((id) => id !== m.id && this.states.get(id)?.status === "down");
    if (!stillDown.length && inc.autoResolve) {
      await this.resolveIn(inc, null, `Everything is up again after ${downFor}`);
    } else await this.store.put("incident", inc);
  }

  private async openIncident(o: {
    title: string;
    severity: Severity;
    monitorIds: string[];
    rootMonitorId: string | null;
    policyId: string | null;
    text: string;
    autoResolve: boolean;
    by?: string | null;
  }) {
    const at = this.now().toISOString();
    const policyId = o.policyId ?? this.settings.defaultPolicyId;
    const inc: Incident = {
      id: this.id(),
      number: await this.nextNumber(),
      title: o.title,
      status: "open",
      severity: o.severity,
      rootMonitorId: o.rootMonitorId,
      monitorIds: o.monitorIds,
      openedAt: at,
      acknowledgedAt: null,
      acknowledgedBy: null,
      resolvedAt: null,
      autoResolve: o.autoResolve,
      escalation: { policyId, step: 0, round: 0, nextAt: at, notified: [] },
      timeline: [{ at, kind: "opened", text: o.text || o.title, by: o.by ?? null }],
      updates: [],
      postmortem: "",
      links: [],
      mergedInto: null,
    };
    await this.store.put("incident", inc);
    // The first step goes out now.
    await this.runStep(inc);
    await this.store.put("incident", inc);
    this.emit({ type: "incident.opened", incident: inc });
    return inc;
  }

  /** Opens an incident by hand. */
  createIncident(
    input: { title: string; severity: Severity; monitorIds: string[]; policyId?: string; message?: string },
    by: string,
  ) {
    return this.lock(async () => {
      for (const id of input.monitorIds) this.monitor(id);
      return this.openIncident({
        title: input.title,
        severity: input.severity,
        monitorIds: input.monitorIds,
        rootMonitorId: null,
        policyId: input.policyId ?? null,
        text: input.message ?? "",
        autoResolve: false,
        by,
      });
    });
  }

  private async escalate() {
    const now = this.now().getTime();
    const due = (await this.store.all("incident")).filter(
      (i) => i.status === "open" && i.escalation.nextAt && Date.parse(i.escalation.nextAt) <= now,
    );
    for (const i of due)
      await this.lock(async () => {
        const inc = await this.store.get("incident", i.id);
        if (
          !inc ||
          inc.status !== "open" ||
          !inc.escalation.nextAt ||
          Date.parse(inc.escalation.nextAt) > now
        )
          return;
        await this.runStep(inc);
        await this.store.put("incident", inc);
      });
  }

  private async policyOf(inc: Incident): Promise<Policy | null> {
    return inc.escalation.policyId
      ? ((await this.store.get("policy", inc.escalation.policyId)) ?? null)
      : null;
  }

  /** Sends the current escalation step and schedules the next one. */
  private async runStep(inc: Incident) {
    const at = this.now();
    const policy = await this.policyOf(inc);
    const e = inc.escalation;
    const steps = policy?.steps ?? [{ afterMinutes: 0, targets: [] as TargetRef[] }];
    const step = steps[e.step]!;
    // Without a policy, every channel is told once.
    const targets: TargetRef[] = policy
      ? step.targets
      : (await this.store.all("channel")).map((c) => ({ kind: "channel", id: c.id }));
    const first = e.step === 0 && e.round === 0;
    const root = inc.rootMonitorId ? this.monitors.get(inc.rootMonitorId) : undefined;
    const msg: Message = {
      kind: first ? "down" : "escalated",
      subject: first ? `#${inc.number} ${inc.title}` : `#${inc.number} still not acknowledged: ${inc.title}`,
      text:
        (root
          ? `${root.name} (${publicTarget(root.target) || root.type}): ${this.states.get(root.id)?.message ?? ""}`
          : (inc.timeline[0]?.text ?? "")) +
        (first
          ? ""
          : `\nNobody has acknowledged it for ${humanDuration(at.getTime() - Date.parse(inc.openedAt))}.`),
      severity: inc.severity,
      incident: inc,
      monitor: root,
      url: this.link(`incidents/${inc.id}`),
    };
    const told = await this.deliver(targets, msg, inc);
    inc.timeline.push({
      at: at.toISOString(),
      kind: first ? "notified" : "escalated",
      text: told.length
        ? `Told ${told.join(", ")}`
        : policy
          ? "Nobody could be told: check the escalation policy"
          : "No channels to tell",
    });
    // The next step, or the next round.
    if (policy && e.step + 1 < steps.length) {
      e.step++;
      e.nextAt = new Date(at.getTime() + steps[e.step]!.afterMinutes * 60_000).toISOString();
    } else if (policy && e.round < policy.repeat) {
      e.round++;
      e.step = 0;
      e.nextAt = new Date(
        at.getTime() + Math.max(steps[0]!.afterMinutes, steps[1]?.afterMinutes ?? 10, 5) * 60_000,
      ).toISOString();
    } else e.nextAt = null;
  }

  /** Sends to targets, recording deliveries. Returns who was told. */
  private async deliver(targets: TargetRef[], msg: Message, inc: Incident | null): Promise<string[]> {
    const told: string[] = [];
    const seen = new Set<string>();
    for (const t of targets) {
      if (t.kind === "channel") {
        const c = await this.store.get("channel", t.id);
        if (!c || seen.has(`channel:${c.id}`)) continue;
        seen.add(`channel:${c.id}`);
        if (await this.send({ kind: "channel", channel: c }, msg, inc)) told.push(c.name);
        if (inc && !inc.escalation.notified.includes(`channel:${c.id}`))
          inc.escalation.notified.push(`channel:${c.id}`);
        continue;
      }
      const userId = t.kind === "user" ? t.id : await this.onCall(t.id);
      const u = userId ? await this.store.get("user", userId) : undefined;
      if (!u || seen.has(`user:${u.id}`)) continue;
      seen.add(`user:${u.id}`);
      const ackUrl = inc && inc.status === "open" ? this.ackLink(inc.id, u.id) : undefined;
      if (await this.send({ kind: "user", user: u, ackUrl }, msg, inc))
        told.push(t.kind === "schedule" ? `${u.name} (on call)` : u.name);
      if (inc && !inc.escalation.notified.includes(`user:${u.id}`))
        inc.escalation.notified.push(`user:${u.id}`);
    }
    return told;
  }

  private async onCall(scheduleId: string) {
    const s = await this.store.get("schedule", scheduleId);
    return s ? onCallAt(s, this.now()) : null;
  }

  /** Sends one message and records the delivery. Returns whether it went out. */
  async send(to: Recipient, msg: Message, inc: Incident | null) {
    const d = {
      id: this.id(),
      at: this.now().toISOString(),
      channel:
        to.kind === "channel" ? to.channel.name : to.kind === "user" ? to.user.name : to.subscriber.target,
      channelType: to.kind === "channel" ? to.channel.type : ("user" as const),
      to:
        to.kind === "channel"
          ? to.channel.target || to.channel.type
          : to.kind === "user"
            ? to.user.email
            : to.subscriber.target,
      subject: msg.subject,
      ok: true,
      error: null as string | null,
      incidentId: inc?.id ?? null,
    };
    try {
      await this.o.notifier.send(to, msg);
    } catch (e) {
      d.ok = false;
      d.error = errorText(e);
      this.log(`sending to ${d.channel} failed`, e);
    }
    await this.store.put("delivery", d);
    await this.trimDeliveries();
    return d.ok;
  }

  private deliveriesSincePrune = 0;
  private async trimDeliveries() {
    if (++this.deliveriesSincePrune < 50) return;
    this.deliveriesSincePrune = 0;
    const all = (await this.store.all("delivery")).sort((a, b) => b.at.localeCompare(a.at));
    for (const d of all.slice(DELIVERY_LOG)) await this.store.remove("delivery", d.id);
  }

  /** Tells everyone told so far about a follow-up (acknowledged, resolved). */
  private async followUp(inc: Incident, kind: "acknowledged" | "resolved", text: string) {
    const targets: TargetRef[] = [];
    for (const n of inc.escalation.notified) {
      const [k, id] = n.split(":") as ["user" | "channel", string];
      if (k === "channel") {
        const c = await this.store.get("channel", id);
        if (c && !c.followUps) continue;
      }
      targets.push({ kind: k, id });
    }
    if (!targets.length) return;
    await this.deliver(
      targets,
      {
        kind,
        subject: `#${inc.number} ${kind === "acknowledged" ? "acknowledged" : "resolved"}: ${inc.title}`,
        text,
        severity: "info",
        incident: inc,
        url: this.link(`incidents/${inc.id}`),
      },
      null,
    );
  }

  async incident(id: string) {
    const inc = await this.store.get("incident", id);
    if (!inc) throw new HttpError(404, `There is no incident ${id}`);
    return inc;
  }

  acknowledge(id: string, by: User) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      if (inc.status !== "open") return inc;
      const at = this.now().toISOString();
      inc.status = "acknowledged";
      inc.acknowledgedAt = at;
      inc.acknowledgedBy = by.id;
      inc.escalation.nextAt = null;
      inc.timeline.push({ at, kind: "acknowledged", text: `${by.name} is on it`, by: by.id });
      await this.store.put("incident", inc);
      await this.followUp(
        inc,
        "acknowledged",
        `${by.name} acknowledged it after ${humanDuration(Date.parse(at) - Date.parse(inc.openedAt))}.`,
      );
      this.emit({ type: "incident.acknowledged", incident: inc });
      return inc;
    });
  }

  resolve(id: string, by: User, note?: string) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      if (inc.status === "resolved") return inc;
      await this.resolveIn(inc, by, note || `Resolved by ${by.name}`);
      return inc;
    });
  }

  private async resolveIn(inc: Incident, by: User | null, text: string) {
    const at = this.now().toISOString();
    inc.status = "resolved";
    inc.resolvedAt = at;
    inc.escalation.nextAt = null;
    inc.timeline.push({ at, kind: "resolved", text, by: by?.id ?? null });
    // A status page that showed it shows it resolved.
    if (inc.updates.length && inc.updates[inc.updates.length - 1]!.status !== "resolved")
      inc.updates.push({ at, status: "resolved", message: "This incident has been resolved." });
    for (const id of inc.monitorIds) {
      const s = this.states.get(id);
      if (s?.incidentId === inc.id) {
        s.incidentId = null;
        await this.store.put("state", s);
      }
    }
    await this.store.put("incident", inc);
    await this.followUp(inc, "resolved", text);
    this.emit({ type: "incident.resolved", incident: inc });
    if (inc.updates.length) await this.tellSubscribers(inc);
  }

  /** Reopens a resolved incident by hand. */
  reopen(id: string, by: User) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      if (inc.status !== "resolved") return inc;
      inc.status = inc.acknowledgedAt ? "acknowledged" : "open";
      inc.resolvedAt = null;
      inc.mergedInto = null;
      inc.timeline.push({
        at: this.now().toISOString(),
        kind: "reopened",
        text: `Reopened by ${by.name}`,
        by: by.id,
      });
      await this.store.put("incident", inc);
      return inc;
    });
  }

  addNote(id: string, by: User, text: string) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      inc.timeline.push({ at: this.now().toISOString(), kind: "note", text, by: by.id });
      await this.store.put("incident", inc);
      return inc;
    });
  }

  /** Posts an update to status pages (and their subscribers). */
  publish(id: string, by: User, status: PublicStatus, message: string) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      const at = this.now().toISOString();
      inc.updates.push({ at, status, message });
      inc.timeline.push({ at, kind: "update", text: `Status page: ${status}. ${message}`, by: by.id });
      await this.store.put("incident", inc);
      this.emit({ type: "incident.updated", incident: inc });
      await this.tellSubscribers(inc);
      if (status === "resolved" && inc.status !== "resolved")
        await this.resolveIn(inc, by, `Resolved by ${by.name}: ${message}`);
      return inc;
    });
  }

  setPostmortem(id: string, text: string) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      inc.postmortem = text;
      await this.store.put("incident", inc);
      return inc;
    });
  }

  setSeverity(id: string, severity: Severity) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      inc.severity = severity;
      await this.store.put("incident", inc);
      return inc;
    });
  }

  /** Records a link to the incident in another system, such as Fathom. */
  addLink(id: string, link: Incident["links"][number]) {
    return this.lock(async () => {
      const inc = await this.incident(id);
      if (inc.links.some((l) => l.system === link.system && l.ref === link.ref)) return inc;
      inc.links.push(link);
      inc.timeline.push({
        at: this.now().toISOString(),
        kind: "linked",
        text: `Recorded in ${link.system} as ${link.ref}`,
      });
      await this.store.put("incident", inc);
      return inc;
    });
  }

  private async tellSubscribers(inc: Incident) {
    const pages = (await this.store.all("page")).filter((p) =>
      p.components.some((c) => inc.monitorIds.includes(c.monitorId)),
    );
    if (!pages.length) return;
    const subs = (await this.store.all("subscriber")).filter(
      (s) => s.confirmed && pages.some((p) => p.id === s.pageId),
    );
    const last = inc.updates[inc.updates.length - 1];
    if (!last) return;
    for (const sub of subs) {
      const page = pages.find((p) => p.id === sub.pageId)!;
      await this.send(
        {
          kind: "subscriber",
          subscriber: sub,
          page,
          unsubscribeUrl: this.link(`api/public/unsubscribe/${sub.token}`),
        },
        {
          kind: "update",
          subject: `${page.title}: ${inc.title} (${last.status})`,
          text: last.message,
          severity: "info",
          incident: inc,
          url: this.link(`status/${page.slug}`),
        },
        null,
      );
    }
  }

  // ── Acknowledgement links ────────────────────────────────────────────────────────────────────────────────

  ackLink(incidentId: string, userId: string) {
    const exp = Math.floor(this.now().getTime() / 1000) + ACK_LINK_HOURS * 3600;
    const data = `${incidentId}.${userId}.${exp}`;
    return this.link(`ack/${data}.${this.o.sign(`ack:${data}`)}`);
  }

  /** Checks a signed acknowledgement link and says what it is for. */
  ackTarget(token: string) {
    const parts = token.split(".");
    if (parts.length !== 4) throw new HttpError(400, "This acknowledgement link is not valid");
    const [incidentId, userId, exp, sig] = parts as [string, string, string, string];
    if (!sameString(this.o.sign(`ack:${incidentId}.${userId}.${exp}`), sig))
      throw new HttpError(400, "This acknowledgement link is not valid");
    if (Number(exp) * 1000 < this.now().getTime())
      throw new HttpError(410, "This acknowledgement link has expired; open the incident instead");
    return { incidentId, userId };
  }

  /** Acknowledges from a signed link. */
  async acknowledgeByLink(token: string) {
    const { incidentId, userId } = this.ackTarget(token);
    const user = await this.store.get("user", userId);
    if (!user) throw new HttpError(400, "This acknowledgement link is not valid");
    return this.acknowledge(incidentId, user);
  }

  // ── Certificates, maintenance, settings, tests ───────────────────────────────────────────────────────────

  private async certificateWarning(m: Monitor, s: MonitorState) {
    const days = m.http?.certificateDays ?? 0;
    if (m.type !== "http" || !days || !s.certificate) return;
    const left = (Date.parse(s.certificate.expiresAt) - this.now().getTime()) / 86_400_000;
    const warned = s.certificate.warnedAt ? Date.parse(s.certificate.warnedAt) : 0;
    if (left > days || this.now().getTime() - warned < 86_400_000) return;
    s.certificate.warnedAt = this.now().toISOString();
    await this.store.put("state", s);
    const policy = m.policyId ?? this.settings.defaultPolicyId;
    const p = policy ? await this.store.get("policy", policy) : null;
    const targets: TargetRef[] = p
      ? p.steps[0]!.targets
      : (await this.store.all("channel")).map((c) => ({ kind: "channel", id: c.id }));
    await this.deliver(
      targets,
      {
        kind: "certificate",
        subject: `The TLS certificate of ${m.name} expires ${left < 1 ? "today" : `in ${Math.floor(left)} days`}`,
        text: `${publicTarget(m.target)}: the certificate${s.certificate.issuer ? ` from ${s.certificate.issuer}` : ""} expires ${s.certificate.expiresAt.slice(0, 10)}. Renew it before then.`,
        severity: left < 3 ? "critical" : "minor",
        monitor: m,
        url: this.link(`monitors/${m.id}`),
      },
      null,
    );
  }

  saveMaintenance(w: Maintenance) {
    return this.lock(async () => {
      for (const id of w.monitorIds) this.monitor(id);
      await this.store.put("maintenance", w);
      this.maintenance = await this.store.all("maintenance");
    });
  }
  removeMaintenance(id: string) {
    return this.lock(async () => {
      await this.store.remove("maintenance", id);
      this.maintenance = await this.store.all("maintenance");
    });
  }

  /** Changes some of the branding, or with null goes back to the installation's defaults. */
  saveBranding(patch: Partial<Branding> | null) {
    return this.lock(async () => {
      if (this.o.branding?.locked) throw new Error("branding is locked by the installation");
      this.savedBranding = patch ? { ...this.savedBranding, ...patch } : null;
      if (this.savedBranding) await this.store.put("meta", { id: "branding", value: this.savedBranding });
      else await this.store.remove("meta", "branding");
      return this.branding;
    });
  }

  saveSettings(s: Settings) {
    return this.lock(async () => {
      this.settingsValue = s;
      await this.store.put("meta", { id: "settings", value: s });
      return s;
    });
  }

  /** Sends a test message to a channel or a person. */
  async test(to: { channel?: Channel; user?: User }) {
    const msg: Message = {
      kind: "test",
      subject: `Test from ${this.branding.name}`,
      text: "This is a test. If you can read it, Watchkeeper can reach you here.",
      severity: "info",
      url: this.link(""),
    };
    const r: Recipient = to.channel
      ? { kind: "channel", channel: to.channel }
      : { kind: "user", user: to.user! };
    const ok = await this.send(r, msg, null);
    if (!ok) {
      const last = (await this.store.all("delivery")).sort((a, b) => b.at.localeCompare(a.at))[0];
      throw new HttpError(502, `Sending failed: ${last?.error ?? "unknown error"}`);
    }
  }
}

/** Compares secrets in constant time. */
export function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function randomToken(bytes = 24) {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function errorText(e: unknown): string {
  if (e instanceof Error) {
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    const code = cause?.code ?? (e as { code?: string }).code;
    const known: Record<string, string> = {
      ENOTFOUND: "The host name does not resolve",
      ECONNREFUSED: "The connection was refused",
      ECONNRESET: "The connection was reset",
      ETIMEDOUT: "The connection timed out",
      EHOSTUNREACH: "The host is unreachable",
      CERT_HAS_EXPIRED: "The TLS certificate has expired",
      DEPTH_ZERO_SELF_SIGNED_CERT: "The TLS certificate is self-signed",
      ERR_TLS_CERT_ALTNAME_INVALID: "The TLS certificate is for another host name",
      UNABLE_TO_VERIFY_LEAF_SIGNATURE: "The TLS certificate cannot be verified",
    };
    if (code && known[code]) return known[code]!;
    return cause?.message && cause.message !== e.message ? `${e.message}: ${cause.message}` : e.message;
  }
  return String(e);
}

export function humanDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
  return `${Math.round(h / 24)} days`;
}

const defined = <T extends object>(o: T): Partial<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
