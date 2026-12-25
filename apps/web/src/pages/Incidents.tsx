import { useEffect, useState } from "react";
import { PUBLIC_STATUSES, SEVERITIES } from "@watchkeeper/core/constants";
import type { PublicStatus, Severity } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { appUrl, incidentMenu, incidentRun } from "../actions.js";
import { copy, menuFor, More, useKeys } from "../menu.js";
import { Link, navigate } from "../router.js";
import type { IncidentDetail, IncidentSummary, MonitorRow } from "../types.js";
import {
  act,
  ago,
  dateTime,
  Dot,
  duration,
  Empty,
  Field,
  Icon,
  Loading,
  Modal,
  StatusPill,
  useData,
  useSubmit,
} from "../ui.js";

const TABS = [
  ["active", "Active"],
  ["resolved", "Resolved"],
  ["", "All"],
] as const;

export function Incidents({ ctx }: { ctx: Ctx }) {
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("active");
  const [creating, setCreating] = useState(() => new URLSearchParams(window.location.search).has("new"));
  useKeys({ n: ctx.can("responder") && (() => setCreating(true)) });
  const { data, error } = useData(
    () => api.quiet<IncidentSummary[]>(`/api/incidents${tab ? `?status=${tab}` : ""}`),
    [tab],
    15_000,
  );

  return (
    <>
      <div className="page-head">
        <h1>Incidents</h1>
        <div className="actions">
          {ctx.can("responder") && (
            <button
              className="btn primary"
              onClick={() => setCreating(true)}
              data-tip="Pages whoever is on call  (N)"
            >
              <Icon name="plus" />
              Open an incident
            </button>
          )}
        </div>
      </div>
      <div className="tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>
            {label}
          </button>
        ))}
      </div>
      {!data ? (
        <Loading error={error} />
      ) : !data.length ? (
        <div className="card">
          <Empty title={tab === "active" ? "No open incidents" : "No incidents"}>
            <p>Monitors open incidents by themselves when they go down; you can also open one by hand.</p>
          </Empty>
        </div>
      ) : (
        <div className="card flush">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Incident</th>
                  <th>Status</th>
                  <th className="hide-sm">Severity</th>
                  <th className="hide-sm">Opened</th>
                  <th className="num">Duration</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.map((i) => (
                  <tr
                    key={i.id}
                    className="click"
                    data-s={i.status}
                    onClick={() => navigate(`/incidents/${i.id}`)}
                    {...menuFor(() => incidentMenu(i, ctx), `#${i.number} ${i.title}`)}
                  >
                    <td>
                      <Link to={`/incidents/${i.id}`}>
                        <strong>
                          #{i.number} {i.title}
                        </strong>
                      </Link>
                      <div className="small faint">
                        {i.monitorIds.length} monitor{i.monitorIds.length === 1 ? "" : "s"}
                        {i.acknowledgedBy ? ` · acknowledged by ${i.acknowledgedBy}` : ""}
                        {i.public ? " · on status pages" : ""}
                        {i.mergedInto ? " · merged" : ""}
                      </div>
                    </td>
                    <td>
                      <StatusPill status={i.status} />
                    </td>
                    <td className="hide-sm">
                      <StatusPill status={i.severity} />
                    </td>
                    <td className="hide-sm faint nowrap">{ago(i.openedAt)}</td>
                    <td className="num">
                      {duration(
                        (i.resolvedAt ? Date.parse(i.resolvedAt) : Date.now()) - Date.parse(i.openedAt),
                      )}
                    </td>
                    <td className="act-cell">
                      <span className="acts">
                        {ctx.can("responder") && i.status === "open" && (
                          <button
                            className="q"
                            aria-label={`Acknowledge #${i.number}`}
                            data-tip="Acknowledge"
                            onClick={(e) => {
                              e.stopPropagation();
                              void incidentRun(i, "acknowledge");
                            }}
                          >
                            <Icon name="ack" />
                          </button>
                        )}
                        {ctx.can("responder") && i.status !== "resolved" && (
                          <button
                            className="q"
                            aria-label={`Resolve #${i.number}`}
                            data-tip="Resolve"
                            onClick={(e) => {
                              e.stopPropagation();
                              void incidentRun(i, "resolve");
                            }}
                          >
                            <Icon name="resolve" />
                          </button>
                        )}
                        <More items={() => incidentMenu(i, ctx)} title={`#${i.number} ${i.title}`} />
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {creating && <NewIncident onClose={() => setCreating(false)} />}
    </>
  );
}

function NewIncident({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState<Severity>("major");
  const [monitorIds, setMonitorIds] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [monitors, setMonitors] = useState<MonitorRow[]>([]);
  const s = useSubmit();
  useEffect(() => void api.get<MonitorRow[]>("/api/monitors").then(setMonitors), []);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const inc = await s.run(() =>
      api.post<{ id: string }>("/api/incidents", {
        title,
        severity,
        monitorIds,
        message: message || undefined,
      }),
    );
    if (inc) navigate(`/incidents/${inc.id}`);
  };
  return (
    <Modal title="Open an incident" onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        {s.general && <div className="form-error">{s.general}</div>}
        <Field label="What is wrong" error={s.field("title")}>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            autoFocus
            placeholder="Payments are slow for EU customers"
          />
        </Field>
        <Field label="Severity">
          <div className="choices">
            {SEVERITIES.map((v) => (
              <button
                type="button"
                key={v}
                className={severity === v ? "on" : ""}
                onClick={() => setSeverity(v)}
              >
                {v}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Affected monitors" hint="Optional. Hold Ctrl or ⌘ to pick several.">
          <select
            multiple
            value={monitorIds}
            onChange={(e) => setMonitorIds([...e.target.selectedOptions].map((o) => o.value))}
            style={{ minHeight: 110 }}
          >
            {monitors.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Note" hint="Optional: what you know so far.">
          <textarea value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <p className="small muted">
          The escalation policy pages the on-call person until someone acknowledges.
        </p>
        <div className="foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={s.busy}>
            Open the incident
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function IncidentPage({ ctx, id }: { ctx: Ctx; id: string }) {
  const {
    data: inc,
    error,
    reload,
  } = useData(() => api.quiet<IncidentDetail>(`/api/incidents/${id}`), [id], 10_000);
  const [note, setNote] = useState("");
  const [update, setUpdate] = useState<{ status: PublicStatus; message: string } | null>(null);
  const [pm, setPm] = useState<string | null>(null);
  const responder = ctx.can("responder");
  useKeys({
    a: responder && inc?.status === "open" && (() => void incidentRun(inc, "acknowledge").then(reload)),
    r:
      responder &&
      !!inc &&
      inc.status !== "resolved" &&
      (() => void incidentRun(inc, "resolve").then(reload)),
    n: responder && (() => document.querySelector<HTMLInputElement>("input[aria-label=Note]")?.focus()),
  });
  if (!inc) return <Loading error={error} />;
  const menu = () => incidentMenu(inc, ctx, true);
  const who = (uid?: string | null) => (uid ? (inc.people[uid]?.name ?? "someone") : null);
  const can = ctx.can("responder");
  const end = inc.resolvedAt ? Date.parse(inc.resolvedAt) : Date.now();
  const run = (path: string, body: unknown, done: string) =>
    act(() => api.post(`/api/incidents/${id}/${path}`, body), done).then(reload);

  return (
    <>
      <div className="crumbs">
        <Link to="/incidents">Incidents</Link>
      </div>
      <div className="page-head" {...menuFor(menu, `#${inc.number} ${inc.title}`)}>
        <h1>
          #{inc.number} {inc.title}
        </h1>
        <StatusPill status={inc.status} />
        <div className="actions">
          {can && inc.status === "open" && (
            <button
              className="btn primary"
              data-tip="Stops the escalation: you are on it  (A)"
              onClick={() => void run("acknowledge", {}, "Acknowledged: escalation stops")}
            >
              <Icon name="ack" />
              Acknowledge
            </button>
          )}
          {can && inc.status !== "resolved" && (
            <button
              className="btn"
              data-tip="It works again  (R)"
              onClick={() => void run("resolve", {}, "Resolved")}
            >
              <Icon name="resolve" />
              Resolve
            </button>
          )}
          {can && inc.status === "resolved" && (
            <button className="btn" onClick={() => void run("reopen", {}, "Reopened")}>
              <Icon name="reopen" />
              Reopen
            </button>
          )}
          <More items={menu} title={`#${inc.number} ${inc.title}`} label="More actions" />
        </div>
      </div>

      {inc.mergedInto && (
        <div className="callout info">
          This incident was merged into <Link to={`/incidents/${inc.mergedInto}`}>another one</Link>, because
          a monitor it depends on went down.
        </div>
      )}

      <div className="grid side">
        <div className="stack">
          {can && inc.status !== "resolved" && (
            <div className="card">
              <h2>Tell your customers</h2>
              {update ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run("updates", update, "Posted to status pages").then(() => setUpdate(null));
                  }}
                >
                  <div className="choices" style={{ marginBottom: 10 }}>
                    {PUBLIC_STATUSES.map((st) => (
                      <button
                        type="button"
                        key={st}
                        className={update.status === st ? "on" : ""}
                        onClick={() => setUpdate({ ...update, status: st })}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                  <textarea
                    value={update.message}
                    onChange={(e) => setUpdate({ ...update, message: e.target.value })}
                    required
                    autoFocus
                    placeholder="We are investigating slow responses from the payments API."
                  />
                  <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                    <button className="btn primary">Post the update</button>
                    <button type="button" className="btn" onClick={() => setUpdate(null)}>
                      Cancel
                    </button>
                  </div>
                  <p className="small faint">
                    Shown on the status pages of the affected monitors, and sent to their subscribers.
                  </p>
                </form>
              ) : (
                <>
                  <p className="muted small">
                    {inc.updates.length
                      ? `${inc.updates.length} update${inc.updates.length === 1 ? "" : "s"} posted.`
                      : "Internal so far: no status page shows it."}
                  </p>
                  <button
                    className="btn"
                    onClick={() =>
                      setUpdate({ status: inc.updates.length ? "identified" : "investigating", message: "" })
                    }
                  >
                    Post a status update
                  </button>
                </>
              )}
            </div>
          )}

          <div className="card">
            <h2>Timeline</h2>
            <ul className="timeline">
              {[...inc.timeline].reverse().map((t, i) => (
                <li
                  key={i}
                  className={t.kind}
                  {...menuFor(
                    () => [
                      {
                        label: "Copy this entry",
                        icon: "copy",
                        onSelect: () => void copy(`${dateTime(t.at)} ${t.text}`, "Entry copied"),
                      },
                      {
                        label: "Copy the whole timeline",
                        icon: "copy",
                        onSelect: () =>
                          void copy(
                            inc.timeline.map((x) => `${dateTime(x.at)} ${x.text}`).join("\n"),
                            "Timeline copied",
                          ),
                      },
                      can && {
                        label: "Add a note",
                        icon: "note",
                        hint: "N",
                        onSelect: () =>
                          document.querySelector<HTMLInputElement>("input[aria-label=Note]")?.focus(),
                      },
                    ],
                    dateTime(t.at),
                  )}
                >
                  <time data-tip={dateTime(t.at)}>{ago(t.at)}</time>
                  <div>
                    {t.kind === "update" ? (
                      <strong>Status update: </strong>
                    ) : t.kind === "note" ? (
                      <strong>{who(t.by)}: </strong>
                    ) : null}
                    {t.text}
                    {t.by && t.kind !== "note" && who(t.by) && !t.text.includes(who(t.by)!) ? (
                      <span className="faint"> ({who(t.by)})</span>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
            {can && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (note.trim()) void run("notes", { text: note }, "Note added").then(() => setNote(""));
                }}
                style={{ display: "flex", gap: 8, marginTop: 8 }}
              >
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Add a note for the team  (N)"
                  aria-label="Note"
                />
                <button className="btn" disabled={!note.trim()}>
                  Add
                </button>
              </form>
            )}
          </div>

          <div className="card">
            <div className="toolbar">
              <h2 style={{ margin: 0 }}>Postmortem</h2>
              {can && pm === null && (
                <button
                  className="btn small"
                  style={{ marginLeft: "auto" }}
                  onClick={() => setPm(inc.postmortem || template(inc))}
                >
                  {inc.postmortem ? "Edit" : "Write one"}
                </button>
              )}
            </div>
            {pm !== null ? (
              <>
                <textarea
                  value={pm}
                  onChange={(e) => setPm(e.target.value)}
                  style={{ minHeight: 260 }}
                  className="mono"
                />
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button
                    className="btn primary"
                    onClick={() =>
                      void act(() => api.put(`/api/incidents/${id}/postmortem`, { text: pm }), "Saved")
                        .then(reload)
                        .then(() => setPm(null))
                    }
                  >
                    Save
                  </button>
                  <button className="btn" onClick={() => setPm(null)}>
                    Cancel
                  </button>
                </div>
              </>
            ) : inc.postmortem ? (
              <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: 14, margin: 0 }}>
                {inc.postmortem}
              </pre>
            ) : (
              <p className="muted">
                None yet. A short write-up of cause, impact and follow-ups helps the next person.
              </p>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <h2>Details</h2>
            <dl className="kv">
              <dt>Severity</dt>
              <dd>
                {can ? (
                  <select
                    value={inc.severity}
                    onChange={(e) =>
                      void act(
                        () => api.put(`/api/incidents/${id}/severity`, { severity: e.target.value }),
                        "Severity changed",
                      ).then(reload)
                    }
                    style={{ width: "auto", padding: "2px 8px" }}
                    aria-label="Severity"
                  >
                    {SEVERITIES.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                ) : (
                  <StatusPill status={inc.severity} />
                )}
              </dd>
              <dt>Opened</dt>
              <dd>{dateTime(inc.openedAt)}</dd>
              <dt>Acknowledged</dt>
              <dd>
                {inc.acknowledgedAt
                  ? `${who(inc.acknowledgedBy)}, after ${duration(Date.parse(inc.acknowledgedAt) - Date.parse(inc.openedAt))}`
                  : "not yet"}
              </dd>
              <dt>{inc.resolvedAt ? "Lasted" : "Open for"}</dt>
              <dd>{duration(end - Date.parse(inc.openedAt))}</dd>
              {inc.status === "open" && inc.escalation.nextAt && (
                <>
                  <dt>Escalates</dt>
                  <dd>
                    {ago(inc.escalation.nextAt)} (step {inc.escalation.step + 2})
                  </dd>
                </>
              )}
            </dl>
          </div>
          <div className="card">
            <h2>Monitors</h2>
            {inc.monitors.length ? (
              <div className="lines">
                {inc.monitors.map((m) => (
                  <Link
                    key={m.id}
                    to={`/monitors/${m.id}`}
                    {...menuFor(
                      () => [
                        { label: "Open", icon: "open", to: `/monitors/${m.id}` },
                        {
                          label: "Copy a link",
                          icon: "link",
                          onSelect: () => void copy(appUrl(`/monitors/${m.id}`), "Link copied"),
                        },
                      ],
                      m.name,
                    )}
                  >
                    <Dot status={m.status ?? "pending"} />
                    <span className="grow">{m.name}</span>
                    {m.id === inc.rootMonitorId && inc.monitors.length > 1 && (
                      <span className="tag" data-tip="The others depend on it">
                        probable cause
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="muted">None: opened by hand.</p>
            )}
            {inc.autoResolve && inc.status !== "resolved" && (
              <p className="small faint">Resolves by itself when all of them are up again.</p>
            )}
          </div>
          <div className="card">
            <h2>Records</h2>
            {inc.links.map((l) => (
              <div key={l.ref}>
                {l.system}: {l.url ? <a href={l.url}>{l.ref}</a> : l.ref}
              </div>
            ))}
            {!inc.links.length && <p className="muted small">Not recorded elsewhere.</p>}
            {can && (
              <button
                className="btn small"
                onClick={() =>
                  void act(() => api.post(`/api/incidents/${id}/record`), "Recorded").then(reload)
                }
              >
                Record in the compliance system
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function template(inc: IncidentDetail) {
  const mins = Math.round(
    ((inc.resolvedAt ? Date.parse(inc.resolvedAt) : Date.now()) - Date.parse(inc.openedAt)) / 60000,
  );
  return `## Summary
${inc.title}. Lasted ${mins} minutes.

## Impact
Who was affected, and how.

## Cause
What went wrong. ${inc.monitors.length > 1 ? `Probable cause: ${inc.monitors.find((m) => m.id === inc.rootMonitorId)?.name ?? "?"}.` : ""}

## Timeline
${inc.timeline.map((t) => `- ${new Date(t.at).toISOString().slice(11, 16)} ${t.text}`).join("\n")}

## Follow-ups
- [ ] `;
}
