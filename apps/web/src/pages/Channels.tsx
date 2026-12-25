import { useState } from "react";
import { CHANNEL_TYPE_LABELS, CHANNEL_TYPES, ROLE_LABELS, ROLES } from "@watchkeeper/core/constants";
import type { Channel, ChannelType, Role, User } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api } from "../api.js";
import { act, Avatar, Empty, Field, Loading, Modal, useData, useSubmit } from "../ui.js";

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

export function Channels({ ctx }: { ctx: Ctx }) {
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

  return (
    <>
      <div className="page-head">
        <h1>Channels and people</h1>
        <div className="actions">
          {admin && (
            <>
              <button className="btn" onClick={() => setEditU("new")}>
                Add a person
              </button>
              <button className="btn primary" onClick={() => setEditC("new")}>
                Add a channel
              </button>
            </>
          )}
        </div>
      </div>
      <div className="grid two">
        <div className="card" style={{ padding: 0 }}>
          <h2 style={{ padding: "14px 16px 0" }}>Channels</h2>
          <p className="muted small" style={{ padding: "0 16px" }}>
            Team places to post alerts. Escalation policies decide which ones hear about what.
          </p>
          {data.channels.length ? (
            <table>
              <tbody>
                {data.channels.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong>{c.name}</strong>
                      <div className="small faint ellipsis" style={{ maxWidth: 260 }}>
                        {CHANNEL_TYPE_LABELS[c.type]}
                        {c.target ? ` · ${c.type === "email" ? c.target : new URL(c.target).host}` : ""}
                      </div>
                    </td>
                    <td className="num nowrap">
                      {ctx.can("responder") && (
                        <button
                          className="btn small"
                          onClick={() =>
                            void act(() => api.post(`/api/channels/${c.id}/test`), `Test sent to ${c.name}`)
                          }
                        >
                          Test
                        </button>
                      )}{" "}
                      {admin && (
                        <button className="btn small" onClick={() => setEditC(c)}>
                          Edit
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <Empty title="No channels">Slack, Teams, Discord, email, ntfy or any webhook.</Empty>
          )}
        </div>
        <div className="card" style={{ padding: 0 }}>
          <h2 style={{ padding: "14px 16px 0" }}>People</h2>
          <p className="muted small" style={{ padding: "0 16px" }}>
            People are paged by email, and by phone push with a ntfy topic. Each alert has a link to
            acknowledge it.
          </p>
          <table>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td>
                    <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                      <Avatar id={u.id} name={u.name} />
                      <div>
                        <strong>{u.name}</strong>{" "}
                        {u.id === ctx.me.id && <span className="faint small">(you)</span>}
                        <div className="small faint">
                          {ROLE_LABELS[u.role]} · {u.email}
                          {u.notify.ntfyTopic ? " · phone push" : ""}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="num nowrap">
                    {(admin || u.id === ctx.me.id) && (
                      <>
                        <button
                          className="btn small"
                          onClick={() =>
                            void act(() => api.post(`/api/users/${u.id}/test`), `Test sent to ${u.name}`)
                          }
                        >
                          Test
                        </button>{" "}
                        <button className="btn small" onClick={() => setEditU(u)}>
                          Edit
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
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
