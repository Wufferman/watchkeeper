/**
 * Watchkeeper's tools for AI clients, for the person Atrium calls for: their Watchkeeper role decides what they may do.
 * A model reads every answer in full, so answers are short lines with names and incident numbers instead of ids, and say
 * the totals, so that nothing has to be listed just to count it.
 */
import type { AtriumToken, McpTool } from "@atrium/sdk";
import type { Engine, Incident } from "@watchkeeper/core";
import { RANK, roleOf, uptimeStatus } from "./atrium.js";

const text = { type: "string" };
const incidentArg = { type: "string", description: "Its number, e.g. 12" };
const MAX_ROWS = 200;

const when = (iso: string) => iso.slice(0, 16).replace("T", " ");
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
/** A target can be a URL with a user name and password in it: those are not for an AI client. */
const withoutLogin = (target: string) => target.replace(/\/\/[^/@\s]+@/, "//");
const words = (v: unknown) =>
  String(v ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
const rowsAsked = (v: unknown, fallback: number) =>
  Math.min(MAX_ROWS, Math.max(1, Math.trunc(Number(v ?? fallback)) || fallback));
const more = (all: number, shown: number) =>
  all > shown ? [`(${all - shown} more not shown: narrow with query, or raise limit)`] : [];

export function mcpTools(engine: () => Engine, who: AtriumToken): McpTool<AtriumToken>[] {
  const role = roleOf(who);
  if (!role) return [];
  const users = () => engine().store.all("user");
  const actor = async () => {
    const u = (await users()).find((x) => x.email.toLowerCase() === (who.person?.email ?? "").toLowerCase());
    if (!u)
      throw new Error("You have no Watchkeeper account yet: sign in to Watchkeeper through Atrium once");
    return u;
  };
  const monitorNames = (i: Incident) => {
    const names = new Map(
      engine()
        .listMonitors()
        .map((m) => [m.id, m.name]),
    );
    return i.monitorIds.map((id) => names.get(id) ?? "a deleted monitor").join(", ");
  };
  const incidents = async () =>
    (await engine().store.all("incident")).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const find = async (ref: unknown) => {
    const wanted = String(ref ?? "").trim();
    const all = await incidents();
    const i = all.find((x) => x.id === wanted || `${x.number}` === wanted.replace(/^#/, ""));
    if (i) return i;
    const active = all.filter((x) => x.status !== "resolved").map((x) => `#${x.number} ${x.title}`);
    throw new Error(`There is no incident "${wanted}". Active now: ${active.join("; ") || "none"}`);
  };
  /** What people wrote: notes, and what they said when they resolved it. */
  const notes = (i: Incident) =>
    i.timeline.filter((t) => t.kind === "note" || (t.kind === "resolved" && t.by)).map((t) => t.text);
  const line = (i: Incident) => {
    const monitors = monitorNames(i);
    // The last one: for a resolved incident usually the cause and the fix.
    const note = notes(i).at(-1);
    return [
      `#${i.number} ${i.title}`,
      `${i.status}, ${i.severity}`,
      `${when(i.openedAt)}${i.resolvedAt ? ` to ${when(i.resolvedAt)}` : ""}`,
      ...(monitors ? [`monitors: ${monitors}`] : []),
      ...(note ? [`last note: ${oneLine(note).slice(0, 160)}`] : []),
    ].join(" | ");
  };

  const ro = { readOnlyHint: true };
  const tools: McpTool<AtriumToken>[] = [
    {
      name: "status",
      title: "What is down",
      description: "What is down or not normal now, the active incidents, and how many monitors there are.",
      inputSchema: { type: "object" },
      annotations: ro,
      call: async () => {
        const s = await uptimeStatus(engine(), (p) => p);
        const count = new Map<string, number>();
        for (const m of s.monitors) count.set(m.status, (count.get(m.status) ?? 0) + 1);
        // Paused ones and ones not checked yet are only counted.
        const bad = s.monitors.filter((m) => !["up", "paused", "pending"].includes(m.status));
        const active = (await incidents()).filter((i) => i.status !== "resolved" && !i.mergedInto);
        return [
          `Overall: ${s.status}. ${s.monitors.length} monitors: ${[...count].map(([k, n]) => `${n} ${k}`).join(", ") || "none"}`,
          ...bad
            .slice(0, 50)
            .map(
              (m) => `${m.status}: ${m.name}${m.group ? ` (${m.group})` : ""}, since ${when(m.since)} UTC`,
            ),
          ...more(bad.length, 50),
          active.length ? "Active incidents:" : "No active incidents.",
          ...active.slice(0, 50).map(line),
          ...more(active.length, 50),
        ].join("\n");
      },
    },
    {
      name: "list_monitors",
      title: "Monitors",
      description: "Monitors with status, uptime over 30 days and target.",
      inputSchema: {
        type: "object",
        properties: {
          query: { ...text, description: "Words in the name, group or target" },
          status: { enum: ["up", "down", "degraded", "maintenance", "paused", "pending"] },
          limit: { type: "integer", description: "Default 50" },
        },
      },
      annotations: ro,
      call: async (args) => {
        const q = words(args.query);
        const byId = new Map(
          engine()
            .listMonitors()
            .map((m) => [m.id, m]),
        );
        const s = await uptimeStatus(engine(), (p) => p);
        const found = s.monitors.filter((m) => {
          const t = `${m.name} ${m.group ?? ""} ${byId.get(m.id)?.target ?? ""}`.toLowerCase();
          return (!args.status || m.status === args.status) && q.every((w) => t.includes(w));
        });
        const shown = found.slice(0, rowsAsked(args.limit, 50));
        return [
          `${found.length} of ${s.monitors.length} monitors.`,
          ...(shown.length ? ["name | group | status | uptime 30 days | type and target"] : []),
          ...shown.map((m) => {
            const x = byId.get(m.id);
            const uptime = m.uptime30d === null ? "-" : `${m.uptime30d}%`;
            return `${m.name} | ${m.group ?? "-"} | ${m.status} | ${uptime} | ${x?.type ?? ""} ${withoutLogin(x?.target ?? "")}`.trim();
          }),
          ...more(found.length, shown.length),
        ].join("\n");
      },
    },
    {
      name: "list_incidents",
      title: "Incidents",
      description:
        "Incidents, newest first, with their last note (for a resolved one usually the cause and the fix).",
      inputSchema: {
        type: "object",
        properties: {
          status: { enum: ["active", "resolved", "all"], description: "Default all" },
          query: { ...text, description: "Words in the title, monitors, notes or postmortem" },
          limit: { type: "integer", description: "Default 20" },
        },
      },
      annotations: ro,
      call: async (args) => {
        const q = words(args.query);
        const st = args.status ?? "all";
        const found = (await incidents()).filter((i) => {
          if (st !== "all" && (i.status === "resolved") !== (st === "resolved")) return false;
          const t = [i.title, monitorNames(i), ...notes(i), i.postmortem].join(" ").toLowerCase();
          return q.every((w) => t.includes(w));
        });
        const shown = found.slice(0, rowsAsked(args.limit, 20));
        return [
          `${found.length} incident${found.length === 1 ? "" : "s"}. Times are UTC.`,
          ...shown.map(line),
          ...more(found.length, shown.length),
        ].join("\n");
      },
    },
    {
      name: "get_incident",
      title: "One incident",
      description: "One incident with its timeline, status updates and postmortem.",
      inputSchema: { type: "object", properties: { incident: incidentArg }, required: ["incident"] },
      annotations: ro,
      call: async (args) => {
        const i = await find(args.incident);
        const names = new Map((await users()).map((u) => [u.id, u.name]));
        const entries = i.timeline.slice(-100);
        return [
          line(i),
          ...(i.acknowledgedBy ? [`Acknowledged by ${names.get(i.acknowledgedBy) ?? i.acknowledgedBy}`] : []),
          "Timeline (UTC):",
          ...entries.map(
            (t) => `${when(t.at)} ${t.kind}: ${t.text}${t.by ? ` (${names.get(t.by) ?? t.by})` : ""}`,
          ),
          ...i.updates.map((u) => `${when(u.at)} on the status page, ${u.status}: ${u.message}`),
          ...(i.postmortem ? ["Postmortem:", i.postmortem] : []),
          ...i.links.map((l) => `Also in ${l.system}${l.url ? `: ${l.url}` : ""}`),
        ].join("\n");
      },
    },
  ];
  if (RANK[role] >= RANK.responder)
    tools.push(
      {
        name: "acknowledge_incident",
        title: "Acknowledge an incident",
        description: "Acknowledge an open incident as yourself: escalation stops.",
        inputSchema: { type: "object", properties: { incident: incidentArg }, required: ["incident"] },
        annotations: { idempotentHint: true },
        call: async (args) => {
          const inc = await engine().acknowledge((await find(args.incident)).id, await actor());
          return `#${inc.number} ${inc.title} is ${inc.status}`;
        },
      },
      {
        name: "add_incident_note",
        title: "Add a note",
        description: "Add a note to an incident's timeline.",
        inputSchema: {
          type: "object",
          properties: { incident: incidentArg, text },
          required: ["incident", "text"],
        },
        call: async (args) => {
          const i = await find(args.incident);
          const note = String(args.text ?? "").trim();
          if (!note) throw new Error("text: what the note should say");
          await engine().addNote(i.id, await actor(), note.slice(0, 5000));
          return `Added to #${i.number} ${i.title}`;
        },
      },
      {
        name: "resolve_incident",
        title: "Resolve an incident",
        description: "Resolve an incident, with an optional note.",
        inputSchema: {
          type: "object",
          properties: { incident: incidentArg, note: text },
          required: ["incident"],
        },
        call: async (args) => {
          const inc = await engine().resolve(
            (await find(args.incident)).id,
            await actor(),
            args.note ? String(args.note) : undefined,
          );
          return `#${inc.number} ${inc.title} is ${inc.status}`;
        },
      },
    );
  return tools;
}
