import { useEffect, useState } from "react";
import type { StatusPage, Subscriber } from "@watchkeeper/core";
import type { Ctx } from "../App.js";
import { api, isDemo } from "../api.js";
import { confirmDelete } from "../actions.js";
import { copy, menuFor, More, type Items } from "../menu.js";
import { Link, navigate } from "../router.js";
import type { MonitorRow } from "../types.js";
import { act, Dot, Empty, Field, Icon, Loading, toast, useData, useSubmit } from "../ui.js";

const base = import.meta.env.BASE_URL.replace(/\/$/, "");
export const publicUrl = (slug: string) => `${window.location.origin}${base}/status/${slug}`;

export function StatusPages({ ctx }: { ctx: Ctx }) {
  const { data, error } = useData(() => api.get<StatusPage[]>("/api/pages"), []);
  if (!data) return <Loading error={error} />;
  return (
    <>
      <div className="page-head">
        <h1>Status pages</h1>
        <div className="actions">
          {ctx.can("admin") && (
            <Link to="/pages/new" className="btn primary">
              <Icon name="plus" />
              New status page
            </Link>
          )}
        </div>
      </div>
      {!data.length ? (
        <div className="card">
          <Empty title="No status pages yet">
            <p>
              Show customers what is up, what is not, and what you are doing about it, so they stop asking
              support.
            </p>
          </Empty>
        </div>
      ) : (
        <div className="grid two">
          {data.map((p) => {
            const menu = (): Items => [
              { label: "Open the public page", icon: "external", href: publicUrl(p.slug) },
              ctx.can("admin") && { label: "Edit", icon: "edit", to: `/pages/${p.id}` },
              "-",
              {
                label: "Copy the public link",
                icon: "link",
                onSelect: () => void copy(publicUrl(p.slug), "Link copied"),
              },
              p.domain && {
                label: `Copy https://${p.domain}`,
                icon: "link",
                onSelect: () => void copy(`https://${p.domain}`, "Link copied"),
              },
              "-",
              ctx.can("admin") && {
                label: "Delete",
                icon: "delete",
                danger: true,
                onSelect: confirmDelete(p.title, `/api/pages/${p.id}`, undefined, "Its subscribers go too."),
              },
            ];
            return (
              <div
                className="card hover-host"
                key={p.id}
                style={{ borderTop: `3px solid ${p.brand.color}` }}
                {...menuFor(menu, p.title)}
              >
                <div className="card-head">
                  <h2 className="title">{p.title}</h2>
                  <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <span className={`pill ${p.public ? "up" : ""}`}>
                      {p.public ? "Public" : "Signed-in only"}
                    </span>
                    <More items={menu} title={p.title} />
                  </span>
                </div>
                <p className="muted small">
                  {p.components.length} component{p.components.length === 1 ? "" : "s"}
                  {p.domain ? ` · also at ${p.domain}` : ""} · <span className="mono">/status/{p.slug}</span>
                </p>
                <div style={{ display: "flex", gap: 8 }}>
                  <Link to={`/status/${p.slug}`} className="btn small">
                    <Icon name="external" />
                    Open
                  </Link>
                  {ctx.can("admin") && (
                    <Link to={`/pages/${p.id}`} className="btn small">
                      <Icon name="edit" />
                      Edit
                    </Link>
                  )}
                  <button
                    className="btn small"
                    onClick={() => void copy(publicUrl(p.slug), "Link copied")}
                    data-tip="Copy the public link"
                  >
                    <Icon name="link" />
                    Copy link
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

type Comp = StatusPage["components"][number];

export function PageEditor({ ctx, id }: { ctx: Ctx; id?: string }) {
  const [p, setP] = useState<Omit<StatusPage, "id" | "createdAt"> | null>(
    id
      ? null
      : {
          title: "Status",
          slug: "status",
          public: true,
          description: "",
          brand: { color: "#0b7285" },
          components: [],
          showLatency: false,
        },
  );
  const [monitors, setMonitors] = useState<MonitorRow[]>([]);
  const [subs, setSubs] = useState<Omit<Subscriber, "token">[]>([]);
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const s = useSubmit();
  useEffect(() => {
    void api.get<MonitorRow[]>("/api/monitors").then(setMonitors);
    if (id) {
      void api.get<StatusPage>(`/api/pages/${id}`).then(setP);
      void api.get<Omit<Subscriber, "token">[]>(`/api/pages/${id}/subscribers`).then(setSubs);
    }
  }, [id]);
  if (!ctx.can("admin"))
    return <div className="form-error">Only an administrator can change status pages.</div>;
  if (!p) return <Loading />;
  const set = (v: Partial<typeof p>) => setP({ ...p, ...v });
  const setComp = (i: number, v: Partial<Comp>) =>
    set({ components: p.components.map((c, j) => (j === i ? { ...c, ...v } : c)) });
  const move = (i: number, d: number) => moveTo(i, i + d);
  const moveTo = (from: number, to: number) => {
    const c = [...p.components];
    const [it] = c.splice(from, 1);
    c.splice(to, 0, it!);
    set({ components: c });
  };
  const unused = monitors.filter((m) => !p.components.some((c) => c.monitorId === m.id));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = {
      ...p,
      domain: p.domain || "",
      brand: { color: p.brand.color, logoUrl: p.brand.logoUrl || "" },
    };
    const r = await s.run(() =>
      id ? api.put<StatusPage>(`/api/pages/${id}`, body) : api.post<StatusPage>("/api/pages", body),
    );
    if (r) {
      toast("Saved");
      navigate(`/pages/${r.id}`);
    }
  };
  const addAll = () =>
    set({
      components: [...p.components, ...unused.map((m) => ({ monitorId: m.id, group: m.group ?? undefined }))],
    });

  return (
    <form onSubmit={(e) => void save(e)}>
      <div className="crumbs">
        <Link to="/pages">Status pages</Link>
      </div>
      <div className="page-head">
        <h1>{id ? p.title : "New status page"}</h1>
        <div className="actions">
          {id && (
            <a
              href={publicUrl(p.slug)}
              target="_blank"
              rel="noreferrer"
              className="btn"
              data-tip="Opens in a new tab"
            >
              <Icon name="external" />
              View
            </a>
          )}
          <button className="btn primary" disabled={s.busy}>
            Save
          </button>
        </div>
      </div>
      {s.general && <div className="form-error">{s.general}</div>}
      <div className="grid side">
        <div className="stack">
          <div className="card">
            <div className="row">
              <Field label="Title" error={s.field("title")}>
                <input value={p.title} onChange={(e) => set({ title: e.target.value })} required />
              </Field>
              <Field label="Address" hint={publicUrl(p.slug || "…")} error={s.field("slug")}>
                <input
                  value={p.slug}
                  onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })}
                  required
                />
              </Field>
            </div>
            <Field label="Description" hint="Shown under the title.">
              <input
                value={p.description}
                onChange={(e) => set({ description: e.target.value })}
                placeholder="Live status of Example's services"
              />
            </Field>
            <label className="check">
              <input type="checkbox" checked={p.public} onChange={(e) => set({ public: e.target.checked })} />
              <span>Public: anyone with the address can see it (otherwise only people signed in)</span>
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={p.showLatency}
                onChange={(e) => set({ showLatency: e.target.checked })}
              />
              <span>Show response times</span>
            </label>
          </div>
          <div className="card">
            <div className="toolbar">
              <h2 style={{ margin: 0 }}>Components</h2>
              {unused.length > 0 && (
                <button type="button" className="btn small" style={{ marginLeft: "auto" }} onClick={addAll}>
                  <Icon name="plus" />
                  Add all monitors
                </button>
              )}
            </div>
            <p className="muted small">
              Each is a monitor, with the name customers see. Groups become sections.
            </p>
            {p.components.map((c, i) => {
              const m = monitors.find((x) => x.id === c.monitorId);
              const last = p.components.length - 1;
              const remove = () => set({ components: p.components.filter((_, j) => j !== i) });
              const menu = (): Items => [
                i > 0 && { label: "Move to the top", icon: "top", onSelect: () => moveTo(i, 0) },
                i > 0 && { label: "Move up", icon: "up", onSelect: () => move(i, -1) },
                i < last && { label: "Move down", icon: "down", onSelect: () => move(i, 1) },
                i < last && { label: "Move to the bottom", icon: "bottom", onSelect: () => moveTo(i, last) },
                "-",
                m && { label: "Open the monitor", icon: "open", to: `/monitors/${m.id}` },
                "-",
                { label: "Remove from the page", icon: "close", danger: true, onSelect: remove },
              ];
              return (
                <div
                  key={c.monitorId}
                  className={`row comp-row${dragging === i ? " dragging" : ""}${over === i && dragging !== i ? " over" : ""}`}
                  style={{ alignItems: "center", marginBottom: 6 }}
                  draggable
                  onDragStart={(e) => {
                    setDragging(i);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOver(i);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (dragging !== null) moveTo(dragging, i);
                    setDragging(null);
                    setOver(null);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setOver(null);
                  }}
                  {...menuFor(menu, m?.name ?? "Component")}
                >
                  <span className="auto drag" data-tip="Drag to reorder" aria-hidden="true">
                    <Icon name="drag" />
                  </span>
                  <span className="auto ellipsis" style={{ width: 170 }}>
                    <Dot status={m?.state.status ?? "pending"} /> {m?.name ?? "(deleted)"}
                  </span>
                  <input
                    value={c.label ?? ""}
                    onChange={(e) => setComp(i, { label: e.target.value || undefined })}
                    placeholder={m?.name ?? "Label"}
                    aria-label="Shown as"
                  />
                  <input
                    value={c.group ?? ""}
                    onChange={(e) => setComp(i, { group: e.target.value || undefined })}
                    placeholder="Group"
                    aria-label="Group"
                  />
                  <span className="auto acts">
                    <button
                      type="button"
                      className="q"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                      aria-label="Move up"
                      data-tip="Move up"
                    >
                      <Icon name="up" />
                    </button>
                    <button
                      type="button"
                      className="q"
                      disabled={i === last}
                      onClick={() => move(i, 1)}
                      aria-label="Move down"
                      data-tip="Move down"
                    >
                      <Icon name="down" />
                    </button>
                    <button
                      type="button"
                      className="q"
                      onClick={remove}
                      aria-label="Remove"
                      data-tip="Remove from the page"
                    >
                      <Icon name="close" />
                    </button>
                  </span>
                </div>
              );
            })}
            {unused.length > 0 && (
              <select
                value=""
                onChange={(e) =>
                  e.target.value &&
                  set({
                    components: [
                      ...p.components,
                      {
                        monitorId: e.target.value,
                        group: monitors.find((m) => m.id === e.target.value)?.group ?? undefined,
                      },
                    ],
                  })
                }
                aria-label="Add a monitor"
              >
                <option value="">Add a monitor…</option>
                {unused.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <div className="stack">
          <div className="card">
            <h2>Look</h2>
            <Field label="Colour" error={s.field("brand")}>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  type="color"
                  value={p.brand.color}
                  onChange={(e) => set({ brand: { ...p.brand, color: e.target.value } })}
                  style={{ width: 48, padding: 2 }}
                  aria-label="Colour"
                />
                <input
                  value={p.brand.color}
                  onChange={(e) => set({ brand: { ...p.brand, color: e.target.value } })}
                  className="mono"
                />
              </div>
            </Field>
            <Field label="Logo URL" hint="A white or transparent logo looks best on the colour.">
              <input
                value={p.brand.logoUrl ?? ""}
                onChange={(e) => set({ brand: { ...p.brand, logoUrl: e.target.value } })}
                placeholder="https://example.com/logo.svg"
              />
            </Field>
            <div
              style={{
                background: p.brand.color,
                color: "#fff",
                borderRadius: 8,
                padding: "14px 16px",
                fontWeight: 650,
              }}
            >
              {p.title}
            </div>
          </div>
          <div className="card">
            <h2>Own domain</h2>
            <Field
              label="Host name"
              hint="Point a CNAME at this server, and the page is served at the root of that name."
              error={s.field("domain")}
            >
              <input
                value={p.domain ?? ""}
                onChange={(e) => set({ domain: e.target.value })}
                placeholder="status.example.com"
              />
            </Field>
          </div>
          {id && (
            <div className="card">
              <h2>Subscribers</h2>
              <p className="small muted">
                {subs.filter((x) => x.confirmed).length} confirmed
                {subs.some((x) => !x.confirmed)
                  ? `, ${subs.filter((x) => !x.confirmed).length} waiting to confirm`
                  : ""}
                . They get each status update.
              </p>
              {!isDemo && (
                <p className="small">
                  Feed: <a href={`/api/public/pages/${p.slug}/feed.xml`}>Atom</a>
                </p>
              )}
              <button
                type="button"
                className="btn small danger"
                onClick={() =>
                  confirm(`Delete ${p.title}? Its subscribers go too.`) &&
                  void act(() => api.del(`/api/pages/${id}`), "Deleted").then(
                    (r) => r !== undefined && navigate("/pages"),
                  )
                }
              >
                Delete this page
              </button>
            </div>
          )}
        </div>
      </div>
    </form>
  );
}
