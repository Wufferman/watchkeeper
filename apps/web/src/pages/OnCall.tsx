import { useEffect, useState } from "react";
import type { Channel, Policy, Schedule, Shift, TargetRef, User } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { confirmDelete } from "../actions.js";
import { copy, menuFor, More, type Items } from "../menu.js";
import {
  act,
  Avatar,
  colorOf,
  day,
  Empty,
  Field,
  fromLocalInput,
  Icon,
  Loading,
  Modal,
  toLocalInput,
  useData,
  useSubmit,
} from "../ui.js";

const DAYS = 14;

export function OnCall({ ctx }: { ctx: Ctx }) {
  const { data, error, reload } = useData(async () => {
    const [schedules, policies, users, channels] = await Promise.all([
      api.get<Schedule[]>("/api/schedules"),
      api.get<Policy[]>("/api/policies"),
      api.get<User[]>("/api/users"),
      api.get<Channel[]>("/api/channels"),
    ]);
    return { schedules, policies, users, channels };
  }, []);
  const [editSchedule, setEditSchedule] = useState<Schedule | "new" | null>(null);
  const [editPolicy, setEditPolicy] = useState<Policy | "new" | null>(null);
  if (!data) return <Loading error={error} />;
  const people = new Map(data.users.map((u) => [u.id, u]));

  return (
    <>
      <div className="page-head">
        <h1>On-call</h1>
        <div className="actions">
          {ctx.can("admin") && (
            <>
              <button className="btn" onClick={() => setEditPolicy("new")}>
                <Icon name="plus" />
                New escalation policy
              </button>
              <button className="btn primary" onClick={() => setEditSchedule("new")}>
                <Icon name="plus" />
                New schedule
              </button>
            </>
          )}
        </div>
      </div>

      {!data.schedules.length && (
        <div className="card">
          <Empty title="No on-call schedules yet">
            <p>
              A schedule takes turns between people: a week each, a day each, or any length. Overrides cover
              holidays.
            </p>
          </Empty>
        </div>
      )}
      {data.schedules.map((s) => (
        <ScheduleCard
          key={s.id}
          s={s}
          people={people}
          ctx={ctx}
          onEdit={() => setEditSchedule(s)}
          onChange={reload}
        />
      ))}

      <h2 style={{ margin: "28px 0 12px" }}>Escalation policies</h2>
      <p className="muted small" style={{ marginTop: -6 }}>
        Who is told when an incident opens, and who next if nobody acknowledges.
      </p>
      {data.policies.map((p) => {
        const menu = (): Items => [
          ctx.can("admin") && { label: "Edit", icon: "edit", onSelect: () => setEditPolicy(p) },
          {
            label: "Copy the steps",
            icon: "copy",
            onSelect: () =>
              void copy(
                `${p.name}\n${p.steps.map((st, i) => `${i + 1}. ${i ? `after ${st.afterMinutes} min: ` : ""}${st.targets.map((t) => targetName(t, data)).join(", ")}`).join("\n")}`,
                "Steps copied",
              ),
          },
          "-",
          ctx.can("admin") && {
            label: "Delete",
            icon: "delete",
            danger: true,
            onSelect: confirmDelete(p.name, `/api/policies/${p.id}`),
          },
        ];
        return (
          <div className="card" key={p.id} {...menuFor(menu, p.name)}>
            <div className="card-head">
              <strong>{p.name}</strong>
              <span style={{ display: "flex", gap: 4 }}>
                {ctx.can("admin") && (
                  <button className="btn small" onClick={() => setEditPolicy(p)}>
                    <Icon name="edit" />
                    Edit
                  </button>
                )}
                <More items={menu} title={p.name} />
              </span>
            </div>
            <ol style={{ margin: 0, paddingLeft: 20 }}>
              {p.steps.map((st, i) => (
                <li key={i} style={{ marginBottom: 4 }}>
                  {i > 0 && (
                    <span className="faint">
                      After {st.afterMinutes} minutes without an acknowledgement:{" "}
                    </span>
                  )}
                  {st.targets.map((t) => targetName(t, data)).join(", ")}
                </li>
              ))}
            </ol>
            {p.repeat > 0 && (
              <div className="small faint">
                Then again from the top, {p.repeat} more time{p.repeat === 1 ? "" : "s"}.
              </div>
            )}
          </div>
        );
      })}
      {!data.policies.length && <p className="muted">None yet: incidents tell nobody until there is one.</p>}

      {editSchedule && (
        <ScheduleForm
          s={editSchedule === "new" ? null : editSchedule}
          users={data.users}
          onClose={() => setEditSchedule(null)}
          onSaved={reload}
        />
      )}
      {editPolicy && (
        <PolicyForm
          p={editPolicy === "new" ? null : editPolicy}
          data={data}
          onClose={() => setEditPolicy(null)}
          onSaved={reload}
        />
      )}
    </>
  );
}

type Data = { schedules: Schedule[]; users: User[]; channels: Channel[] };
const targetName = (t: TargetRef, d: Data) =>
  t.kind === "schedule"
    ? `whoever is on call for ${d.schedules.find((s) => s.id === t.id)?.name ?? "?"}`
    : t.kind === "user"
      ? (d.users.find((u) => u.id === t.id)?.name ?? "?")
      : `the ${d.channels.find((c) => c.id === t.id)?.name ?? "?"} channel`;

function ScheduleCard({
  s,
  people,
  ctx,
  onEdit,
  onChange,
}: {
  s: Schedule;
  people: Map<string, User>;
  ctx: Ctx;
  onEdit: () => void;
  onChange: () => void;
}) {
  const [shifts, setShifts] = useState<{ now: string | null; shifts: Shift[] } | null>(null);
  const [taking, setTaking] = useState<{ from?: string; to?: string } | null>(null);
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const span = DAYS * 86_400_000;
  useEffect(() => {
    void api
      .get<{ now: string | null; shifts: Shift[] }>(
        `/api/schedules/${s.id}/shifts?days=${DAYS}&from=${from.toISOString()}`,
      )
      .then(setShifts);
  }, [s]);
  const now = shifts?.now ? people.get(shifts.now) : null;
  const pos = (iso: string) => Math.max(0, Math.min(100, ((Date.parse(iso) - from.getTime()) / span) * 100));
  const nowPos = ((Date.now() - from.getTime()) / span) * 100;
  const menu = (): Items => [
    ctx.can("responder") && { label: "Take a shift", icon: "shift", onSelect: () => setTaking({}) },
    ctx.can("admin") && { label: "Edit the schedule", icon: "edit", onSelect: onEdit },
    "-",
    {
      label: "Copy who is on call",
      icon: "copy",
      onSelect: () => void copy(`${s.name}: ${now?.name ?? "nobody"} is on call`),
    },
    "-",
    ctx.can("admin") && {
      label: "Delete",
      icon: "delete",
      danger: true,
      onSelect: confirmDelete(s.name, `/api/schedules/${s.id}`),
    },
  ];

  return (
    <div className="card" {...menuFor(menu, s.name)}>
      <div className="toolbar">
        <h2 className="title" style={{ margin: 0 }}>
          {s.name}
        </h2>
        <span className="faint small">
          {s.shiftHours % 168 === 0
            ? `${s.shiftHours / 168} week`
            : s.shiftHours % 24 === 0
              ? `${s.shiftHours / 24} day`
              : `${s.shiftHours} hour`}{" "}
          shifts · {s.rotation.length} people
        </span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 6 }}>
          {ctx.can("responder") && (
            <button
              className="btn small"
              onClick={() => setTaking({})}
              data-tip="Cover for someone: an override"
            >
              <Icon name="shift" />
              Take a shift
            </button>
          )}
          {ctx.can("admin") && (
            <button className="btn small" onClick={onEdit}>
              <Icon name="edit" />
              Edit
            </button>
          )}
          <More items={menu} title={s.name} />
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
        {now ? <Avatar id={now.id} name={now.name} /> : null}
        <div>
          <div className="faint small">On call now</div>
          <strong>{now?.name ?? "Nobody"}</strong>
        </div>
      </div>
      <div className="shift-bar" aria-label={`Shifts for the next ${DAYS} days`}>
        {shifts?.shifts.map((sh, i) => {
          const u = people.get(sh.userId);
          return (
            <span
              key={i}
              className={sh.override ? "override" : ""}
              style={{
                left: `${pos(sh.from)}%`,
                width: `${pos(sh.to) - pos(sh.from)}%`,
                background: colorOf(sh.userId),
              }}
              data-tip={`${u?.name ?? "?"}${sh.override ? " (override)" : ""}\n${new Date(sh.from).toLocaleString()} –\n${new Date(sh.to).toLocaleString()}`}
              {...menuFor(
                () => [
                  ctx.can("responder") && {
                    label: "Take over this shift",
                    icon: "shift",
                    onSelect: () => setTaking({ from: sh.from, to: sh.to }),
                  },
                  {
                    label: "Copy the shift",
                    icon: "copy",
                    onSelect: () =>
                      void copy(
                        `${s.name}: ${u?.name ?? "?"}, ${new Date(sh.from).toLocaleString()} – ${new Date(sh.to).toLocaleString()}`,
                      ),
                  },
                ],
                `${u?.name ?? "?"} · ${day(sh.from)}`,
              )}
            >
              {u?.name}
            </span>
          );
        })}
        <i
          style={{
            position: "absolute",
            left: `${nowPos}%`,
            top: 0,
            bottom: 0,
            width: 2,
            background: "var(--text)",
          }}
          data-tip="Now"
        />
      </div>
      <div className="bars-legend">
        <span>{day(from.toISOString())}</span>
        <span>{day(new Date(from.getTime() + span / 2).toISOString())}</span>
        <span>{day(new Date(from.getTime() + span - 1).toISOString())}</span>
      </div>
      {s.overrides.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <h3>Overrides</h3>
          {s.overrides.map((o, i) => (
            <div
              key={i}
              className="small"
              style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}
            >
              <span>
                <strong>{people.get(o.userId)?.name ?? "?"}</strong> {new Date(o.from).toLocaleString()} –{" "}
                {new Date(o.to).toLocaleString()}
              </span>
              {ctx.can("responder") && (
                <button
                  className="link small"
                  onClick={() =>
                    void act(() => api.del(`/api/schedules/${s.id}/overrides/${i}`), "Override removed").then(
                      onChange,
                    )
                  }
                >
                  Remove
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {taking && (
        <OverrideForm
          s={s}
          ctx={ctx}
          people={[...people.values()]}
          initial={taking}
          onClose={() => setTaking(null)}
          onSaved={onChange}
        />
      )}
    </div>
  );
}

function OverrideForm({
  s,
  ctx,
  people,
  initial,
  onClose,
  onSaved,
}: {
  s: Schedule;
  ctx: Ctx;
  people: User[];
  initial: { from?: string; to?: string };
  onClose: () => void;
  onSaved: () => void;
}) {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  const [userId, setUserId] = useState(ctx.me.id);
  const [from, setFrom] = useState(toLocalInput(initial.from ?? start.toISOString()));
  const [to, setTo] = useState(
    toLocalInput(initial.to ?? new Date(start.getTime() + 24 * 3_600_000).toISOString()),
  );
  const sub = useSubmit();
  return (
    <Modal title={`Take a shift: ${s.name}`} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sub
            .run(() =>
              api.post(`/api/schedules/${s.id}/overrides`, {
                userId,
                from: fromLocalInput(from),
                to: fromLocalInput(to),
              }),
            )
            .then((r) => r && (onSaved(), onClose()));
        }}
      >
        {sub.general && <div className="form-error">{sub.general}</div>}
        <Field label="Who">
          <select value={userId} onChange={(e) => setUserId(e.target.value)} disabled={!ctx.can("admin")}>
            {people.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="row">
          <Field label="From">
            <input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} required />
          </Field>
          <Field label="To" error={sub.field("to")}>
            <input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} required />
          </Field>
        </div>
        <div className="foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={sub.busy}>
            Take it
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ScheduleForm({
  s,
  users,
  onClose,
  onSaved,
}: {
  s: Schedule | null;
  users: User[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const monday = new Date();
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  monday.setHours(9, 0, 0, 0);
  const [name, setName] = useState(s?.name ?? "Primary");
  const [rotation, setRotation] = useState<string[]>(s?.rotation ?? []);
  const [shiftHours, setShiftHours] = useState(s?.shiftHours ?? 168);
  const [startsAt, setStartsAt] = useState(toLocalInput(s?.startsAt ?? monday.toISOString()));
  const sub = useSubmit();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      name,
      rotation,
      shiftHours,
      startsAt: fromLocalInput(startsAt),
      overrides: s?.overrides ?? [],
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    if (
      await sub.run(() => (s ? api.put(`/api/schedules/${s.id}`, body) : api.post("/api/schedules", body)))
    ) {
      onSaved();
      onClose();
    }
  };
  const move = (i: number, d: number) => {
    const r = [...rotation];
    [r[i], r[i + d]] = [r[i + d]!, r[i]!];
    setRotation(r);
  };
  return (
    <Modal title={s ? `Edit ${s.name}` : "New on-call schedule"} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        {sub.general && <div className="form-error">{sub.general}</div>}
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label="Rotation" hint="People take turns in this order." error={sub.field("rotation")}>
          <div>
            {rotation.map((id, i) => (
              <div key={id} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 4 }}>
                <span className="faint" style={{ width: 18 }}>
                  {i + 1}.
                </span>
                <span style={{ flex: 1 }}>{users.find((u) => u.id === id)?.name}</span>
                <button
                  type="button"
                  className="btn small"
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                  aria-label="Move up"
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="btn small"
                  disabled={i === rotation.length - 1}
                  onClick={() => move(i, 1)}
                  aria-label="Move down"
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="btn small danger"
                  onClick={() => setRotation(rotation.filter((x) => x !== id))}
                >
                  Remove
                </button>
              </div>
            ))}
            <select
              value=""
              onChange={(e) => e.target.value && setRotation([...rotation, e.target.value])}
              aria-label="Add a person"
            >
              <option value="">Add a person…</option>
              {users
                .filter((u) => !rotation.includes(u.id))
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </select>
          </div>
        </Field>
        <div className="row">
          <Field label="Each shift lasts">
            <select value={shiftHours} onChange={(e) => setShiftHours(Number(e.target.value))}>
              <option value={12}>12 hours</option>
              <option value={24}>1 day</option>
              <option value={84}>3½ days</option>
              <option value={168}>1 week</option>
              <option value={336}>2 weeks</option>
            </select>
          </Field>
          <Field label="First hand-over">
            <input
              type="datetime-local"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
              required
            />
          </Field>
        </div>
        <div className="foot">
          {s && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: "auto" }}
              onClick={() =>
                confirm(`Delete ${s.name}?`) &&
                void act(() => api.del(`/api/schedules/${s.id}`), "Deleted").then(
                  (r) => r !== undefined && (onSaved(), onClose()),
                )
              }
            >
              Delete
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={sub.busy || !rotation.length}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PolicyForm({
  p,
  data,
  onClose,
  onSaved,
}: {
  p: Policy | null;
  data: Data;
  onClose: () => void;
  onSaved: () => void;
}) {
  const first = data.schedules[0]
    ? { kind: "schedule" as const, id: data.schedules[0].id }
    : data.users[0]
      ? { kind: "user" as const, id: data.users[0].id }
      : null;
  const [name, setName] = useState(p?.name ?? "Default");
  const [steps, setSteps] = useState<Policy["steps"]>(
    p?.steps ?? [{ afterMinutes: 0, targets: first ? [first] : [] }],
  );
  const [repeat, setRepeat] = useState(p?.repeat ?? 1);
  const sub = useSubmit();
  const options: { ref: TargetRef; label: string }[] = [
    ...data.schedules.map((s) => ({
      ref: { kind: "schedule" as const, id: s.id },
      label: `On call: ${s.name}`,
    })),
    ...data.users.map((u) => ({ ref: { kind: "user" as const, id: u.id }, label: u.name })),
    ...data.channels.map((c) => ({
      ref: { kind: "channel" as const, id: c.id },
      label: `Channel: ${c.name}`,
    })),
  ];
  const key = (r: TargetRef) => `${r.kind}:${r.id}`;
  const setStep = (i: number, v: Partial<Policy["steps"][number]>) =>
    setSteps(steps.map((s, j) => (j === i ? { ...s, ...v } : s)));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { name, steps, repeat };
    if (await sub.run(() => (p ? api.put(`/api/policies/${p.id}`, body) : api.post("/api/policies", body)))) {
      onSaved();
      onClose();
    }
  };
  return (
    <Modal title={p ? `Edit ${p.name}` : "New escalation policy"} onClose={onClose} wide>
      <form onSubmit={(e) => void save(e)}>
        {sub.general && <div className="form-error">{sub.general}</div>}
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        {steps.map((st, i) => (
          <fieldset key={i}>
            <legend>Step {i + 1}</legend>
            {i > 0 && (
              <Field label="After this many minutes without an acknowledgement">
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={st.afterMinutes}
                  onChange={(e) => setStep(i, { afterMinutes: Number(e.target.value) })}
                  style={{ maxWidth: 120 }}
                />
              </Field>
            )}
            <Field label="Tell">
              <div className="choices">
                {options.map((o) => {
                  const on = st.targets.some((t) => key(t) === key(o.ref));
                  return (
                    <button
                      type="button"
                      key={key(o.ref)}
                      className={on ? "on" : ""}
                      onClick={() =>
                        setStep(i, {
                          targets: on
                            ? st.targets.filter((t) => key(t) !== key(o.ref))
                            : [...st.targets, o.ref],
                        })
                      }
                    >
                      {o.label}
                    </button>
                  );
                })}
              </div>
            </Field>
            {steps.length > 1 && (
              <button
                type="button"
                className="link small"
                onClick={() => setSteps(steps.filter((_, j) => j !== i))}
                style={{ marginBottom: 10 }}
              >
                Remove this step
              </button>
            )}
          </fieldset>
        ))}
        <div className="row" style={{ alignItems: "center" }}>
          <button
            type="button"
            className="btn auto"
            onClick={() => setSteps([...steps, { afterMinutes: 15, targets: [] }])}
          >
            Add a step
          </button>
          <Field label="Then repeat">
            <select value={repeat} onChange={(e) => setRepeat(Number(e.target.value))}>
              {[0, 1, 2, 3, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? "Never" : `${n} more time${n === 1 ? "" : "s"}`}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="foot">
          {p && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: "auto" }}
              onClick={() =>
                confirm(`Delete ${p.name}?`) &&
                void act(() => api.del(`/api/policies/${p.id}`), "Deleted").then(
                  (r) => r !== undefined && (onSaved(), onClose()),
                )
              }
            >
              Delete
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={sub.busy || steps.some((s) => !s.targets.length)}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
