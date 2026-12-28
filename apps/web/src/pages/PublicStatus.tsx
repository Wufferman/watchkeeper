import { useEffect, useState } from "react";
import { useBranding } from "../brand.js";
import { api, isDemo } from "../api.js";
import { Link } from "../router.js";
import type { PublicPage } from "../types.js";
import { dateTime, DayBars, Dot, duration, pct, useData, useSubmit } from "../ui.js";

const OVERALL: Record<string, string> = {
  operational: "All systems operational",
  degraded: "Some systems are degraded",
  outage: "Some systems are down",
  maintenance: "Maintenance in progress",
  unknown: "No data yet",
};
const COMPONENT: Record<string, string> = {
  operational: "Operational",
  degraded: "Degraded",
  outage: "Outage",
  maintenance: "Maintenance",
  unknown: "No data",
};
const pill = (s: string) => (s === "operational" ? "up" : s === "outage" ? "down" : s === "unknown" ? "" : s);
const dot = (s: string) =>
  s === "operational" ? "up" : s === "outage" ? "down" : s === "unknown" ? "pending" : s;

/** The page customers see. No app chrome; refreshes every 30 seconds. */
export function PublicStatusPage({ slug }: { slug: string }) {
  const { data, error } = useData(() => api.quiet<PublicPage>(`/api/public/pages/${slug}`), [slug], 30_000);
  const [open, setOpen] = useState<string | null>(null);
  const brand = useBranding();
  useEffect(() => {
    if (data) document.title = `${data.page.title}: ${OVERALL[data.overall]}`;
  }, [data]);

  if (error)
    return (
      <div className="center">
        <div className="card">
          <h2>No status page here</h2>
          <p className="muted">{error}</p>
        </div>
      </div>
    );
  if (!data) return <div className="sp" />;
  const { page } = data;
  const active = data.incidents.filter((i) => !i.resolved);
  const past = data.incidents.filter((i) => i.resolved);

  return (
    <div className="sp" style={{ "--brand": page.brand.color } as React.CSSProperties}>
      <header className="sp-head">
        <div className="sp-wrap">
          {page.brand.logoUrl && <img src={page.brand.logoUrl} alt="" />}
          <div>
            <h1>{page.title}</h1>
            {page.description && <p>{page.description}</p>}
          </div>
        </div>
      </header>
      <div className="sp-body">
        <div className="sp-wrap stack">
          <div className={`card sp-overall ${data.overall}`}>
            <Dot status={dot(data.overall)} />
            {OVERALL[data.overall]}
          </div>

          {active.map((i) => (
            <div className="card sp-inc" key={i.id}>
              <h2>{i.title}</h2>
              {i.components.length > 0 && (
                <div className="small faint">Affects {i.components.join(", ")}</div>
              )}
              {i.updates.map((u, k) => (
                <div className="sp-update" key={k}>
                  <b>{u.status}</b> <span className="faint small">{dateTime(u.at)}</span>
                  <div>{u.message}</div>
                </div>
              ))}
            </div>
          ))}

          {data.maintenance.map((w) => (
            <div className="card" key={w.id} style={{ borderLeft: "3px solid var(--maint)" }}>
              <strong>{w.active ? "Maintenance now: " : "Planned maintenance: "}</strong>
              {w.title}
              <div className="small faint">
                {dateTime(w.startsAt)} – {dateTime(w.endsAt)}
              </div>
              {w.description && <p style={{ marginBottom: 0 }}>{w.description}</p>}
            </div>
          ))}

          <div className="card">
            {data.groups.map((g) => (
              <div key={g.name ?? "_"}>
                {g.name && <h3 style={{ marginTop: 12 }}>{g.name}</h3>}
                {g.components.map((c) => (
                  <div className="sp-comp" key={c.id}>
                    <button
                      className="top link"
                      style={{ width: "100%", color: "inherit", textAlign: "left" }}
                      onClick={() => setOpen(open === c.id ? null : c.id)}
                      aria-expanded={open === c.id}
                    >
                      <Dot status={dot(c.status)} />
                      <strong>{c.label}</strong>
                      <span className="faint small">
                        {pct(c.uptime90)}
                        <span className="hide-sm"> in 90 days</span>
                      </span>
                      <span className={`pill ${pill(c.status)}`}>{COMPONENT[c.status]}</span>
                    </button>
                    <DayBars bars={c.bars} />
                    {open === c.id && (
                      <div className="small muted" style={{ marginTop: 8 }}>
                        Down {duration(c.bars.reduce((a, b) => a + b.downSeconds, 0) * 1000)} in total over 90
                        days, on {c.bars.filter((b) => b.downSeconds > 0).length} days.
                        {c.latencyMs != null && ` Responds in ${c.latencyMs} ms now.`}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
            {!data.groups.length && <p className="muted">No components yet.</p>}
          </div>

          {past.length > 0 && (
            <div className="card">
              <h2>Past week</h2>
              {past.map((i) => (
                <div className="sp-inc resolved" key={i.id} style={{ marginBottom: 14 }}>
                  <strong>{i.title}</strong>
                  <div className="small faint">
                    {dateTime(i.openedAt)}
                    {i.resolvedAt
                      ? `, resolved after ${duration(Date.parse(i.resolvedAt) - Date.parse(i.openedAt))}`
                      : ""}
                  </div>
                  <div className="small">{i.updates[0]?.message}</div>
                </div>
              ))}
            </div>
          )}

          <Subscribe slug={slug} />
          <div className="sp-foot">
            Updated {dateTime(data.updatedAt)} ·{" "}
            {isDemo ? (
              <Link to="/">Back to the demo</Link>
            ) : (
              <a href={`/api/public/pages/${slug}/feed.xml`}>Atom feed</a>
            )}
            {!brand.hidePoweredBy && <div>Powered by {brand.name}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

function Subscribe({ slug }: { slug: string }) {
  const [email, setEmail] = useState("");
  const [done, setDone] = useState<string | null>(null);
  const s = useSubmit();
  return (
    <div className="card">
      <h2>Get updates</h2>
      {done ? (
        <p>{done}</p>
      ) : (
        <form
          style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
          onSubmit={(e) => {
            e.preventDefault();
            void s
              .run(() => api.post<{ confirm: boolean }>(`/api/public/pages/${slug}/subscribe`, { email }))
              .then(
                (r) =>
                  r &&
                  setDone(
                    r.confirm ? "Check your inbox: open the link we sent to confirm." : "You are subscribed.",
                  ),
              );
          }}
        >
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            aria-label="Email address"
            style={{ flex: 1, minWidth: 200 }}
          />
          <button className="btn primary" disabled={s.busy}>
            Subscribe by email
          </button>
          {s.general && (
            <div className="form-error" style={{ width: "100%" }}>
              {s.general}
            </div>
          )}
        </form>
      )}
    </div>
  );
}
