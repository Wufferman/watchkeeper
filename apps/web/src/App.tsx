import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { api, isDemo, setCsrf } from "./api.js";
import { Link, match, navigate, usePath } from "./router.js";
import type { Me, Overview, Session } from "./types.js";
import { Icon, ProgressBar } from "./ui.js";
import { SignIn } from "./pages/SignIn.js";
import { DemoBanner } from "./pages/DemoBanner.js";

// Pages load on first use: a status page's visitors get only the public page, and each part of the app comes when
// it is opened. The ones people open most are fetched in the background once someone has signed in.
const pages = {
  overview: () => import("./pages/Overview.js"),
  monitor: () => import("./pages/Monitor.js"),
  incidents: () => import("./pages/Incidents.js"),
  monitorForm: () => import("./pages/MonitorForm.js"),
  oncall: () => import("./pages/OnCall.js"),
  channels: () => import("./pages/Channels.js"),
  statusPages: () => import("./pages/StatusPages.js"),
  maintenance: () => import("./pages/Maintenance.js"),
  reports: () => import("./pages/Reports.js"),
  settings: () => import("./pages/Settings.js"),
};
const OverviewPage = lazy(() => pages.overview().then((m) => ({ default: m.OverviewPage })));
const MonitorPage = lazy(() => pages.monitor().then((m) => ({ default: m.MonitorPage })));
const Incidents = lazy(() => pages.incidents().then((m) => ({ default: m.Incidents })));
const IncidentPage = lazy(() => pages.incidents().then((m) => ({ default: m.IncidentPage })));
const MonitorForm = lazy(() => pages.monitorForm().then((m) => ({ default: m.MonitorForm })));
const OnCall = lazy(() => pages.oncall().then((m) => ({ default: m.OnCall })));
const Channels = lazy(() => pages.channels().then((m) => ({ default: m.Channels })));
const StatusPages = lazy(() => pages.statusPages().then((m) => ({ default: m.StatusPages })));
const PageEditor = lazy(() => pages.statusPages().then((m) => ({ default: m.PageEditor })));
const MaintenancePage = lazy(() => pages.maintenance().then((m) => ({ default: m.MaintenancePage })));
const Reports = lazy(() => pages.reports().then((m) => ({ default: m.Reports })));
const SettingsPage = lazy(() => pages.settings().then((m) => ({ default: m.SettingsPage })));
const PublicStatusPage = lazy(() =>
  import("./pages/PublicStatus.js").then((m) => ({ default: m.PublicStatusPage })),
);
const AckPage = lazy(() => import("./pages/Ack.js").then((m) => ({ default: m.AckPage })));

export interface Ctx {
  me: Me;
  can: (role: "admin" | "responder") => boolean;
}

const RANK = { viewer: 0, responder: 1, admin: 2 } as const;

export function App() {
  const [path, loading] = usePath();
  return (
    <>
      <ProgressBar busy={loading} />
      <Routes path={path} />
    </>
  );
}

function Routes({ path }: { path: string }) {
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
  if (publicSlug)
    return (
      <Suspense fallback={null}>
        <PublicStatusPage slug={publicSlug} />
      </Suspense>
    );
  const ack = match("/ack/:token", path);
  if (ack)
    return (
      <Suspense fallback={null}>
        <AckPage token={ack.token!} signedIn={!!session?.user} />
      </Suspense>
    );
  if (!session || hostPage === undefined) return null;
  if (!session.user) return <SignIn session={session} onDone={load} />;
  return <Shell me={session.user} name={session.name} path={path} onSignOut={load} />;
}

function Shell({ me, name, path, onSignOut }: { me: Me; name: string; path: string; onSignOut: () => void }) {
  const ctx: Ctx = { me, can: (r) => RANK[me.role] >= RANK[r] };
  useEffect(() => {
    // Warm the pages people open most, after the first one has drawn.
    const t = setTimeout(() => {
      for (const load of [pages.overview, pages.monitor, pages.incidents, pages.oncall]) void load();
    }, 1500);
    return () => clearTimeout(t);
  }, []);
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
        <main>
          <Suspense fallback={<div className="page-loading" aria-busy="true" />}>{page}</Suspense>
        </main>
      </div>
    </>
  );
}
