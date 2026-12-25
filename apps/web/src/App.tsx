import { useEffect, useState, type ReactNode } from "react";
import { api, isDemo, setCsrf } from "./api.js";
import { Link, match, navigate, usePath } from "./router.js";
import type { Me, Overview, Session } from "./types.js";
import { Icon } from "./ui.js";
import { AckPage } from "./pages/Ack.js";
import { Channels } from "./pages/Channels.js";
import { IncidentPage, Incidents } from "./pages/Incidents.js";
import { MaintenancePage } from "./pages/Maintenance.js";
import { MonitorForm } from "./pages/MonitorForm.js";
import { MonitorPage } from "./pages/Monitor.js";
import { OnCall } from "./pages/OnCall.js";
import { OverviewPage } from "./pages/Overview.js";
import { PageEditor, StatusPages } from "./pages/StatusPages.js";
import { PublicStatusPage } from "./pages/PublicStatus.js";
import { Reports } from "./pages/Reports.js";
import { SettingsPage } from "./pages/Settings.js";
import { SignIn } from "./pages/SignIn.js";
import { DemoBanner } from "./pages/DemoBanner.js";

export interface Ctx {
  me: Me;
  can: (role: "admin" | "responder") => boolean;
}

const RANK = { viewer: 0, responder: 1, admin: 2 } as const;

export function App() {
  const path = usePath();
  const [session, setSession] = useState<Session | null>(null);
  const [hostPage, setHostPage] = useState<string | null | undefined>(undefined);

  const load = async () => {
    const s = await api.get<Session>("/api/session");
    setCsrf(s.csrf);
    setSession(s);
  };
  useEffect(() => {
    // A status page on its own domain is served at the root of that domain.
    api
      .quiet<{ slug: string | null }>("/api/public/host")
      .then((r) => setHostPage(r.slug))
      .catch(() => setHostPage(null));
    void load();
  }, []);

  const publicSlug = match("/status/:slug", path)?.slug ?? (path === "/" && hostPage ? hostPage : null);
  if (publicSlug) return <PublicStatusPage slug={publicSlug} />;
  const ack = match("/ack/:token", path);
  if (ack) return <AckPage token={ack.token!} signedIn={!!session?.user} />;
  if (!session || hostPage === undefined) return null;
  if (!session.user) return <SignIn session={session} onDone={load} />;
  return <Shell me={session.user} name={session.name} path={path} onSignOut={load} />;
}

function Shell({ me, name, path, onSignOut }: { me: Me; name: string; path: string; onSignOut: () => void }) {
  const ctx: Ctx = { me, can: (r) => RANK[me.role] >= RANK[r] };
  const [active, setActive] = useState(0);
  useEffect(() => {
    const load = () =>
      api
        .quiet<Overview>("/api/overview")
        .then((o) => setActive(o.incidents.filter((i) => i.status === "open").length))
        .catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [path]);
  useEffect(() => {
    document.title = active ? `(${active}) ${name}` : name;
  }, [active, name]);

  const nav: [string, string, Parameters<typeof Icon>[0]["name"], ReactNode?][] = [
    ["/", "Overview", "overview"],
    ["/incidents", "Incidents", "incidents", active ? <span className="count">{active}</span> : null],
    ["/oncall", "On-call", "oncall"],
    ["/pages", "Status pages", "pages"],
    ["/maintenance", "Maintenance", "maintenance"],
    ["/channels", "Channels", "channels"],
    ["/reports", "Reports", "reports"],
    ["/settings", "Settings", "settings"],
  ];
  const on = (to: string) =>
    to === "/" ? path === "/" || path.startsWith("/monitors") : path.startsWith(to);

  const signOut = async () => {
    await api.post("/api/logout");
    onSignOut();
    navigate("/");
  };

  let page: ReactNode;
  let m: Record<string, string> | null;
  if (path === "/") page = <OverviewPage ctx={ctx} />;
  else if (path === "/monitors/new") page = <MonitorForm ctx={ctx} />;
  else if ((m = match("/monitors/:id/edit", path))) page = <MonitorForm ctx={ctx} id={m.id} />;
  else if ((m = match("/monitors/:id", path))) page = <MonitorPage ctx={ctx} id={m.id!} />;
  else if (path === "/incidents") page = <Incidents ctx={ctx} />;
  else if ((m = match("/incidents/:id", path))) page = <IncidentPage ctx={ctx} id={m.id!} />;
  else if (path === "/oncall") page = <OnCall ctx={ctx} />;
  else if (path === "/channels") page = <Channels ctx={ctx} />;
  else if (path === "/pages") page = <StatusPages ctx={ctx} />;
  else if (path === "/pages/new") page = <PageEditor ctx={ctx} />;
  else if ((m = match("/pages/:id", path))) page = <PageEditor ctx={ctx} id={m.id} />;
  else if (path === "/maintenance") page = <MaintenancePage ctx={ctx} />;
  else if (path === "/reports") page = <Reports />;
  else if (path.startsWith("/settings"))
    page = <SettingsPage ctx={ctx} tab={path.split("/")[2] ?? "general"} />;
  else
    page = (
      <div className="empty">
        <strong>There is no page here</strong>
        <Link to="/">Go to the overview</Link>
      </div>
    );

  return (
    <>
      {isDemo && <DemoBanner />}
      <div className="layout">
        <aside className="sidebar">
          <Link to="/" className="brand" aria-label={name}>
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" />
            <span>{name}</span>
          </Link>
          <nav className="nav">
            {nav.map(([to, label, icon, extra]) => (
              <Link key={to} to={to} className={on(to) ? "active" : ""} aria-label={label}>
                <Icon name={icon} />
                <span className="label">{label}</span>
                {extra}
              </Link>
            ))}
          </nav>
          <div className="grow" />
          <div className="me">
            <strong>{me.name}</strong>
            <span>
              {me.role === "admin" ? "Administrator" : me.role === "responder" ? "Responder" : "Viewer"}
            </span>
            {!isDemo && (
              <>
                {" · "}
                <button onClick={() => void signOut()}>Sign out</button>
              </>
            )}
          </div>
        </aside>
        <main>{page}</main>
      </div>
    </>
  );
}
