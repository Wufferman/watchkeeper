/**
 * What can be done to each kind of thing, in one place: the right-click menu, the "⋯" button, long press, the
 * hover buttons and the command palette all use these, so an action works the same wherever it is started.
 */
import type { Ctx } from "./App.js";
import { api, isDemo } from "./api.js";
import { copy, type Items } from "./menu.js";
import { navigate } from "./router.js";
import { act } from "./ui.js";

const base = `${location.origin}${import.meta.env.BASE_URL.replace(/\/$/, "")}`;
export const appUrl = (path: string) => base + path;

interface MonitorLike {
  id: string;
  name: string;
  type: string;
  target: string;
  paused: boolean;
  state: { status: string; incidentId?: string | null };
  heartbeatUrl?: string;
}

export const monitorActs = (m: MonitorLike, ctx: Ctx) => ({
  check: () => act(() => api.post(`/api/monitors/${m.id}/check`), `${m.name} checked`),
  pause: () =>
    act(
      () => api.post(`/api/monitors/${m.id}/${m.paused ? "resume" : "pause"}`),
      `${m.name} ${m.paused ? "resumed" : "paused"}`,
    ),
  canCheck: ctx.can("responder") && m.type !== "heartbeat" && !m.paused,
  canPause: ctx.can("responder"),
  canEdit: ctx.can("admin"),
});

export function monitorMenu(m: MonitorLike, ctx: Ctx, here = false): Items {
  const a = monitorActs(m, ctx);
  return [
    !here && { label: "Open", icon: "open", to: `/monitors/${m.id}` },
    m.state.incidentId && {
      label: "Open its incident",
      icon: "incidents",
      to: `/incidents/${m.state.incidentId}`,
    },
    "-",
    a.canCheck && {
      label: "Check now",
      icon: "refresh",
      hint: here ? "C" : undefined,
      onSelect: () => void a.check(),
    },
    a.canPause && {
      label: m.paused ? "Resume checks" : "Pause checks",
      icon: m.paused ? "play" : "pause",
      hint: here ? "P" : undefined,
      onSelect: () => void a.pause(),
    },
    isDemo &&
      !m.paused && {
        label: m.state.status === "down" ? "End the simulated outage" : "Simulate an outage",
        icon: "bolt",
        onSelect: () => void act(() => api.post(`/api/demo/outage/${m.id}`), "Done: watch what happens"),
      },
    "-",
    a.canEdit && { label: "Edit", icon: "edit", hint: here ? "E" : undefined, to: `/monitors/${m.id}/edit` },
    a.canEdit && { label: "Duplicate", icon: "duplicate", to: `/monitors/new?from=${m.id}` },
    ctx.can("admin") && {
      label: "Schedule maintenance",
      icon: "wrench",
      to: `/maintenance?new=1&monitor=${m.id}`,
    },
    "-",
    m.target && {
      label: "Copy the target",
      icon: "copy",
      onSelect: () => void copy(m.target, "Target copied"),
    },
    m.heartbeatUrl && {
      label: "Copy the heartbeat URL",
      icon: "copy",
      onSelect: () => void copy(m.heartbeatUrl!, "Heartbeat URL copied"),
    },
    {
      label: "Copy a link",
      icon: "link",
      onSelect: () => void copy(appUrl(`/monitors/${m.id}`), "Link copied"),
    },
    /^https?:\/\//.test(m.target) && { label: "Open the target", icon: "external", href: m.target },
    "-",
    a.canEdit && {
      label: "Delete",
      icon: "delete",
      danger: true,
      onSelect: () => {
        if (!confirm(`Delete ${m.name}? Its history goes too.`)) return;
        void act(() => api.del(`/api/monitors/${m.id}`), `${m.name} deleted`).then(
          (r) => here && r !== undefined && navigate("/"),
        );
      },
    },
  ];
}

interface IncidentLike {
  id: string;
  number: number;
  title: string;
  status: string;
}

export const incidentRun = (i: IncidentLike, step: "acknowledge" | "resolve" | "reopen") =>
  act(
    () => api.post(`/api/incidents/${i.id}/${step}`, {}),
    { acknowledge: "Acknowledged: escalation stops", resolve: "Resolved", reopen: "Reopened" }[step],
  );

export function incidentMenu(i: IncidentLike, ctx: Ctx, here = false): Items {
  const can = ctx.can("responder");
  return [
    !here && { label: "Open", icon: "open", to: `/incidents/${i.id}` },
    "-",
    can &&
      i.status === "open" && {
        label: "Acknowledge",
        icon: "ack",
        hint: here ? "A" : undefined,
        onSelect: () => void incidentRun(i, "acknowledge"),
      },
    can &&
      i.status !== "resolved" && {
        label: "Resolve",
        icon: "resolve",
        hint: here ? "R" : undefined,
        onSelect: () => void incidentRun(i, "resolve"),
      },
    can &&
      i.status === "resolved" && {
        label: "Reopen",
        icon: "reopen",
        onSelect: () => void incidentRun(i, "reopen"),
      },
    "-",
    {
      label: "Copy a link",
      icon: "link",
      onSelect: () => void copy(appUrl(`/incidents/${i.id}`), "Link copied"),
    },
    {
      label: "Copy as text",
      icon: "copy",
      onSelect: () => void copy(`#${i.number} ${i.title} (${i.status}) ${appUrl(`/incidents/${i.id}`)}`),
    },
  ];
}

export const confirmDelete =
  (what: string, path: string, after?: () => void, note = "") =>
  () => {
    if (!confirm(`Delete ${what}?${note ? ` ${note}` : ""}`)) return;
    void act(() => api.del(path), `${what} deleted`).then((r) => r !== undefined && after?.());
  };
