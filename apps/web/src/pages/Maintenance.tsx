import { useEffect, useState } from "react";
import type { Maintenance } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { confirmDelete } from "../actions.js";
import { copy, menuFor, More, type Items } from "../menu.js";
import type { MonitorRow } from "../types.js";
import {
  act,
  dateTime,
  Empty,
  Field,
  fromLocalInput,
  Icon,
  Loading,
  Modal,
  StatusPill,
  toLocalInput,
  useData,
  useSubmit,
} from "../ui.js";

export function MaintenancePage({ ctx }: { ctx: Ctx }) {
  const { data, error, reload } = useData(() => api.get<Maintenance[]>("/api/maintenance"), []);
  // "Schedule maintenance" in a monitor's menu opens the form with that monitor chosen.
  const [edit, setEdit] = useState<Maintenance | "new" | null>(() =>
    new URLSearchParams(location.search).has("new") ? "new" : null,
  );
  if (!data) return <Loading error={error} />;
  const now = Date.now();
  const state = (w: Maintenance) =>
    Date.parse(w.endsAt) < now ? "done" : Date.parse(w.startsAt) <= now ? "now" : "planned";
  const sorted = [...data].sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  return (
    <>
      <div className="page-head">
        <h1>Maintenance</h1>
        <div className="actions">
          {ctx.can("responder") && (
            <button className="btn primary" onClick={() => setEdit("new")}>
              <Icon name="plus" />
              Plan maintenance
            </button>
          )}
        </div>
      </div>
      <p className="muted" style={{ marginTop: -8 }}>
        During a window, failures of its monitors alert nobody and don't count against uptime targets. Status
        pages announce it.
      </p>
      {!sorted.length ? (
        <div className="card">
          <Empty title="No maintenance planned" />
        </div>
      ) : (
        <div className="card flush">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Window</th>
                  <th className="hide-sm">When</th>
                  <th className="num hide-sm">Monitors</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {sorted.map((w) => {
                  const st = state(w);
                  const can = ctx.can("responder");
                  const endNow = () =>
                    act(
                      () => api.put(`/api/maintenance/${w.id}`, { ...w, endsAt: new Date().toISOString() }),
                      "Ended: alerts are on again",
                    );
                  const startNow = () =>
                    act(
                      () => api.put(`/api/maintenance/${w.id}`, { ...w, startsAt: new Date().toISOString() }),
                      "Started: alerts are off for its monitors",
                    );
                  const extend = () =>
                    act(
                      () =>
                        api.put(`/api/maintenance/${w.id}`, {
                          ...w,
                          endsAt: new Date(Date.parse(w.endsAt) + 3_600_000).toISOString(),
                        }),
                      "One hour longer",
                    );
                  const menu = (): Items => [
                    can && st === "now" && { label: "End now", icon: "stop", onSelect: () => void endNow() },
                    can &&
                      st === "now" && {
                        label: "One hour longer",
                        icon: "plus",
                        onSelect: () => void extend(),
                      },
                    can &&
                      st === "planned" && {
                        label: "Start now",
                        icon: "play",
                        onSelect: () => void startNow(),
                      },
                    can && st !== "done" && { label: "Edit", icon: "edit", onSelect: () => setEdit(w) },
                    can && {
                      label: "Plan one like it",
                      icon: "duplicate",
                      onSelect: () => setEdit({ ...w, id: "", title: `${w.title} (again)` }),
                    },
                    "-",
                    {
                      label: "Copy as text",
                      icon: "copy",
                      onSelect: () =>
                        void copy(`${w.title}: ${dateTime(w.startsAt)} – ${dateTime(w.endsAt)}`),
                    },
                    "-",
                    can && {
                      label: st === "done" ? "Delete" : "Cancel the window",
                      icon: "delete",
                      danger: true,
                      onSelect: confirmDelete(w.title, `/api/maintenance/${w.id}`),
                    },
                  ];
                  return (
                    <tr
                      key={w.id}
                      data-s={st === "now" ? "maintenance" : undefined}
                      {...menuFor(menu, w.title)}
                    >
                      <td className="fill">
                        <strong>{w.title}</strong>{" "}
                        {st === "now" ? (
                          <StatusPill status="maintenance" label="Now" />
                        ) : st === "planned" ? (
                          <StatusPill status="pending" label="Planned" />
                        ) : null}
                        {w.description && <div className="small faint ellipsis">{w.description}</div>}
                        <div className="small faint show-sm">
                          {dateTime(w.startsAt)} – {dateTime(w.endsAt)}
                        </div>
                      </td>
                      <td className="small nowrap hide-sm">
                        {dateTime(w.startsAt)} – {dateTime(w.endsAt)}
                      </td>
                      <td className="num hide-sm">{w.monitorIds.length}</td>
                      <td className="act-cell">
                        <span className="acts">
                          {can && st === "now" && (
                            <button
                              className="q"
                              aria-label={`End ${w.title} now`}
                              data-tip="End now"
                              onClick={() => void endNow()}
                            >
                              <Icon name="stop" />
                            </button>
                          )}
                          {can && st !== "done" && (
                            <button
                              className="q"
                              aria-label={`Edit ${w.title}`}
                              data-tip="Edit"
                              onClick={() => setEdit(w)}
                            >
                              <Icon name="edit" />
                            </button>
                          )}
                          <More items={menu} title={w.title} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {edit && (
        <WindowForm
          w={edit === "new" || !edit.id ? null : edit}
          copyOf={edit !== "new" && !edit.id ? edit : undefined}
          onClose={() => setEdit(null)}
          onSaved={reload}
        />
      )}
    </>
  );
}

function WindowForm({
  w,
  copyOf,
  onClose,
  onSaved,
}: {
  w: Maintenance | null;
  copyOf?: Maintenance;
  onClose: () => void;
  onSaved: () => void;
}) {
  const start = new Date(Date.now() + 3_600_000);
  start.setMinutes(0, 0, 0);
  const from = w ?? copyOf;
  const asked = new URLSearchParams(location.search).get("monitor");
  const [title, setTitle] = useState(from?.title ?? "");
  const [description, setDescription] = useState(from?.description ?? "");
  const [monitorIds, setMonitorIds] = useState<string[]>(from?.monitorIds ?? (asked ? [asked] : []));
  const [startsAt, setStartsAt] = useState(toLocalInput(w?.startsAt ?? start.toISOString()));
  const [endsAt, setEndsAt] = useState(
    toLocalInput(w?.endsAt ?? new Date(start.getTime() + 3_600_000).toISOString()),
  );
  const [monitors, setMonitors] = useState<MonitorRow[]>([]);
  const s = useSubmit();
  useEffect(() => void api.get<MonitorRow[]>("/api/monitors").then(setMonitors), []);
  const groups = [...new Set(monitors.map((m) => m.group).filter((g): g is string => !!g))];
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      title,
      description,
      monitorIds,
      startsAt: fromLocalInput(startsAt),
      endsAt: fromLocalInput(endsAt),
    };
    if (
      await s.run(() => (w ? api.put(`/api/maintenance/${w.id}`, body) : api.post("/api/maintenance", body)))
    ) {
      onSaved();
      onClose();
    }
  };
  return (
    <Modal title={w ? `Edit ${w.title}` : "Plan maintenance"} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        {s.general && <div className="form-error">{s.general}</div>}
        <Field label="Title" error={s.field("title")}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            placeholder="Database upgrade"
            autoFocus
          />
        </Field>
        <div className="row">
          <Field label="Starts">
            <input
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              required
            />
          </Field>
          <Field label="Ends" error={s.field("endsAt")}>
            <input
              type="datetime-local"
              value={endsAt}
              onChange={(e) => setEndsAt(e.target.value)}
              required
            />
          </Field>
        </div>
        <Field label="Monitors" error={s.field("monitorIds")}>
          <div>
            {groups.length > 0 && (
              <div className="choices" style={{ marginBottom: 6 }}>
                {groups.map((g) => (
                  <button
                    type="button"
                    key={g}
                    onClick={() =>
                      setMonitorIds([
                        ...new Set([
                          ...monitorIds,
                          ...monitors.filter((m) => m.group === g).map((m) => m.id),
                        ]),
                      ])
                    }
                  >
                    + {g}
                  </button>
                ))}
              </div>
            )}
            <select
              multiple
              value={monitorIds}
              onChange={(e) => setMonitorIds([...e.target.selectedOptions].map((o) => o.value))}
              style={{ minHeight: 120 }}
            >
              {monitors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.group ? `${m.group} / ` : ""}
                  {m.name}
                </option>
              ))}
            </select>
          </div>
        </Field>
        <Field label="What customers are told" hint="Shown on status pages.">
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Payments may be unavailable for up to 10 minutes."
          />
        </Field>
        <div className="foot">
          {w && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: "auto" }}
              onClick={() =>
                void act(() => api.del(`/api/maintenance/${w.id}`), "Cancelled").then(
                  (r) => r !== undefined && (onSaved(), onClose()),
                )
              }
            >
              Cancel the window
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary" disabled={s.busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
