import { useState } from "react";
import { CHANNEL_TYPE_LABELS, CHANNEL_TYPES, ROLE_LABELS, ROLES } from "@watchkeeper/core/constants";
import type { Channel, ChannelType, Role, User } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { confirmDelete } from "../actions.js";
import { copy, menuFor, More, type Items } from "../menu.js";
import { act, Avatar, Empty, Field, Icon, Loading, Modal, useData, useSubmit } from "../ui.js";

const TARGET: Record<ChannelType, { label: string; placeholder: string; hint: string } | null> = {
  email: { label: "Addresses", placeholder: "ops@example.com, cto@example.com", hint: "Comma separated." },
  webhook: {
    label: "URL",
    placeholder: "https://example.com/hooks/watchkeeper",
    hint: "Watchkeeper POSTs a JSON event, signed in the x-watchkeeper-signature header.",
  },
  slack: {
    label: "Incoming webhook URL",
    placeholder: "https://hooks.slack.com/services/…",
    hint: "In Slack: Apps → Incoming Webhooks → Add to a channel.",
  },
  teams: {
    label: "Workflow webhook URL",
    placeholder: "https://….logic.azure.com/…",
    hint: "In Teams: Workflows → Post to a channel when a webhook request is received.",
  },
  discord: {
    label: "Webhook URL",
    placeholder: "https://discord.com/api/webhooks/…",
    hint: "Channel settings → Integrations → Webhooks.",
  },
  ntfy: {
    label: "Topic URL",
    placeholder: "https://ntfy.sh/my-secret-topic",
    hint: "Install the ntfy app and subscribe to the same topic for phone pushes.",
  },
  atrium: null,
};

const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Two pages on one data load: Channels (team places for alerts) and People (accounts, roles, how each is paged). */
export function Channels({ ctx, view }: { ctx: Ctx; view: "channels" | "people" }) {
  const { data, error, reload } = useData(async () => {
    const [channels, users] = await Promise.all([
      api.get<Channel[]>("/api/channels"),
      api.get<User[]>("/api/users"),
    ]);
    return { channels, users };
  }, []);
  const [editC, setEditC] = useState<Channel | "new" | null>(null);
  const [editU, setEditU] = useState<User | "new" | null>(null);
  if (!data) return <Loading error={error} />;
  const admin = ctx.can("admin");
  const test = (c: Channel) => act(() => api.post(`/api/channels/${c.id}/test`), `Test sent to ${c.name}`);
  const testUser = (u: User) => act(() => api.post(`/api/users/${u.id}/test`), `Test sent to ${u.name}`);

  return (
    <>
      <div className="page-head">
        <h1>{view === "people" ? "People" : "Channels"}</h1>
        <div className="actions">
          {admin && view === "people" && (
            <button className="btn primary" onClick={() => setEditU("new")}>
              <Icon name="plus" />
              Add a person
            </button>
          )}
          {admin && view === "channels" && (
            <button className="btn primary" onClick={() => setEditC("new")}>
              <Icon name="plus" />
              Add a channel
            </button>
          )}
        </div>
      </div>
      {view === "channels" && (
        <div className="card flush">
          <h2>Channels</h2>
          <p className="muted small" style={{ padding: "0 16px" }}>
            Team places to post alerts. Escalation policies decide which ones hear about what.
          </p>
          {data.channels.length ? (
            <table>
              <tbody>
                {data.channels.map((c) => {
                  const menu = (): Items => [
                    ctx.can("responder") && {
                      label: "Send a test",
                      icon: "send",
                      onSelect: () => void test(c),
                    },
                    admin && { label: "Edit", icon: "edit", onSelect: () => setEditC(c) },
                    "-",
                    c.target && {
                      label: c.type === "email" ? "Copy the address" : "Copy the URL",
                      icon: "copy",
                      onSelect: () => void copy(c.target, "Copied"),
                    },
                    "-",
                    admin && {
                      label: "Delete",
                      icon: "delete",
                      danger: true,
                      onSelect: confirmDelete(c.name, `/api/channels/${c.id}`),
                    },
                  ];
                  return (
                    <tr key={c.id} {...menuFor(menu, c.name)}>
                      <td className="fill">
                        <strong>{c.name}</strong>
                        <div className="small faint ellipsis">
                          {CHANNEL_TYPE_LABELS[c.type]}
                          {c.target ? ` · ${c.type === "email" ? c.target : host(c.target)}` : ""}
                        </div>
                      </td>
                      <td className="act-cell">
                        <span className="acts">
                          {ctx.can("responder") && (
                            <button
                              className="q"
                              aria-label={`Send a test to ${c.name}`}
                              data-tip="Send a test"
                              onClick={() => void test(c)}
                            >
                              <Icon name="send" />
                            </button>
                          )}
                          {admin && (
                            <button
                              className="q"
                              aria-label={`Edit ${c.name}`}
                              data-tip="Edit"
                              onClick={() => setEditC(c)}
                            >
                              <Icon name="edit" />
                            </button>
                          )}
                          <More items={menu} title={c.name} />
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <Empty title="No channels">Slack, Teams, Discord, email, ntfy or any webhook.</Empty>
          )}
        </div>
      )}
      {view === "people" && (
        <div className="card flush">
          <p className="muted small" style={{ padding: "12px 16px 0" }}>
            Everyone who signs in appears here. <strong>Administrators</strong> set up monitors, channels,
            on-call and people; <strong>responders</strong> work incidents, maintenance and on-call overrides;{" "}
            <strong>viewers</strong> only look. Signing in through Atrium or another provider sets the role
            from it each time, when it sends one. People are paged by email, and by phone push with a ntfy
            topic; each alert has a link to acknowledge it.
          </p>
          <table>
            <tbody>
              {data.users.map((u) => {
                const self = u.id === ctx.me.id;
                const menu = (): Items => [
                  (admin || self) && {
                    label: "Send a test alert",
                    icon: "send",
                    onSelect: () => void testUser(u),
                  },
                  (admin || self) && { label: "Edit", icon: "edit", onSelect: () => setEditU(u) },
                  "-",
                  {
                    label: "Copy the email address",
                    icon: "copy",
                    onSelect: () => void copy(u.email, "Address copied"),
                  },
                  {
                    label: "Email them",
                    icon: "external",
                    onSelect: () => void (location.href = `mailto:${u.email}`),
                  },
                  "-",
                  admin &&
                    !self && {
                      label: "Delete",
                      icon: "delete",
                      danger: true,
                      onSelect: confirmDelete(u.name, `/api/users/${u.id}`),
                    },
                ];
                return (
                  <tr key={u.id} {...menuFor(menu, u.name)}>
                    <td className="fill">
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        <Avatar id={u.id} name={u.name} />
                        <div style={{ minWidth: 0 }}>
                          <strong>{u.name}</strong> {self && <span className="faint small">(you)</span>}
                          <div className="small faint ellipsis">
                            {ROLE_LABELS[u.role]} · {u.email}
                            {u.notify.ntfyTopic ? " · phone push" : ""}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="act-cell">
                      <span className="acts">
                        {(admin || self) && (
                          <>
                            <button
                              className="q"
                              aria-label={`Send a test to ${u.name}`}
                              data-tip="Send a test alert"
                              onClick={() => void testUser(u)}
                            >
                              <Icon name="send" />
                            </button>
                            <button
                              className="q"
                              aria-label={`Edit ${u.name}`}
                              data-tip="Edit"
                              onClick={() => setEditU(u)}
                            >
                              <Icon name="edit" />
                            </button>
                          </>
                        )}
                        <More items={menu} title={u.name} />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editC && (
        <ChannelForm c={editC === "new" ? null : editC} onClose={() => setEditC(null)} onSaved={reload} />
      )}
      {editU && (
        <PersonForm
          u={editU === "new" ? null : editU}
          ctx={ctx}
          onClose={() => setEditU(null)}
          onSaved={reload}
        />
      )}
    </>
  );
}

function ChannelForm({
  c,
  onClose,
  onSaved,
}: {
  c: Channel | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(c?.name ?? "");
  const [type, setType] = useState<ChannelType>(c?.type ?? "slack");
  const [target, setTarget] = useState(c?.target ?? "");
  const [followUps, setFollowUps] = useState(c?.followUps ?? true);
  const sub = useSubmit();
  const t = TARGET[type];
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = { name, type, target: t ? target : "", followUps };
    if (await sub.run(() => (c ? api.put(`/api/channels/${c.id}`, body) : api.post("/api/channels", body)))) {
      onSaved();
      onClose();
    }
  };
  return (
    <Modal title={c ? `Edit ${c.name}` : "Add a channel"} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        {sub.general && <div className="form-error">{sub.general}</div>}
        <Field label="Type">
          <div className="choices">
            {CHANNEL_TYPES.map((k) => (
              <button type="button" key={k} className={type === k ? "on" : ""} onClick={() => setType(k)}>
                {CHANNEL_TYPE_LABELS[k]}
              </button>
            ))}
          </div>
        </Field>
        <Field label="Name" error={sub.field("name")}>
          <input value={name} onChange={(e) => setName(e.target.value)} required placeholder="#ops" />
        </Field>
        {t ? (
          <Field label={t.label} hint={t.hint} error={sub.field("target")}>
            <input
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              required
              placeholder={t.placeholder}
            />
          </Field>
        ) : (
          <p className="muted small">
            Sent through Atrium's notify@1 to the people Atrium chooses. Needs Watchkeeper connected to
            Atrium.
          </p>
        )}
        <label className="check">
          <input type="checkbox" checked={followUps} onChange={(e) => setFollowUps(e.target.checked)} />
          <span>Also post acknowledgements and recoveries</span>
        </label>
        <div className="foot">
          {c && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: "auto" }}
              onClick={() =>
                confirm(`Delete ${c.name}?`) &&
                void act(() => api.del(`/api/channels/${c.id}`), "Deleted").then(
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
          <button className="btn primary" disabled={sub.busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function PersonForm({
  u,
  ctx,
  onClose,
  onSaved,
}: {
  u: User | null;
  ctx: Ctx;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(u?.name ?? "");
  const [email, setEmail] = useState(u?.email ?? "");
  const [role, setRole] = useState<Role>(u?.role ?? "responder");
  const [emailOn, setEmailOn] = useState(u?.notify.email ?? true);
  const [ntfyTopic, setNtfy] = useState(u?.notify.ntfyTopic ?? "");
  const [password, setPassword] = useState("");
  const sub = useSubmit();
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      name,
      email,
      role,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      notify: { email: emailOn, ntfyTopic: ntfyTopic || undefined },
      ...(!u && password ? { password } : {}),
    };
    if (await sub.run(() => (u ? api.put(`/api/users/${u.id}`, body) : api.post("/api/users", body)))) {
      onSaved();
      onClose();
    }
  };
  return (
    <Modal title={u ? `Edit ${u.name}` : "Add a person"} onClose={onClose}>
      <form onSubmit={(e) => void save(e)}>
        {sub.general && <div className="form-error">{sub.general}</div>}
        <div className="row">
          <Field label="Name" error={sub.field("name")}>
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="Email" error={sub.field("email")}>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
          </Field>
        </div>
        <Field label="Role" error={sub.field("role")}>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={!ctx.can("admin")}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
          <small>
            Viewers see everything; responders also acknowledge and post updates; administrators change setup.
          </small>
        </Field>
        <label className="check">
          <input type="checkbox" checked={emailOn} onChange={(e) => setEmailOn(e.target.checked)} />
          <span>Page by email</span>
        </label>
        <Field
          label="ntfy topic for phone pushes"
          hint="Such as https://ntfy.sh/a-long-secret-name. Pushes are sent as urgent."
        >
          <input
            value={ntfyTopic}
            onChange={(e) => setNtfy(e.target.value)}
            placeholder="https://ntfy.sh/…"
          />
        </Field>
        {!u && (
          <Field
            label="Password"
            hint="Optional with single sign-on. At least 10 characters."
            error={sub.field("password")}
          >
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </Field>
        )}
        <div className="foot">
          {u && ctx.can("admin") && u.id !== ctx.me.id && (
            <button
              type="button"
              className="btn danger"
              style={{ marginRight: "auto" }}
              onClick={() =>
                confirm(`Delete ${u.name}?`) &&
                void act(() => api.del(`/api/users/${u.id}`), "Deleted").then(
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
          <button className="btn primary" disabled={sub.busy}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
