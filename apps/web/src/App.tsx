import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { logoOf, useBranding } from "./brand.js";
import { openMenu, type Items } from "./menu.js";
import { Palette, showPalette } from "./palette.js";
import { setTheme, theme } from "./theme.js";
import { api, isDemo, setCsrf } from "./api.js";
import { Link, match, navigate, usePath } from "./router.js";
import type { Me, Overview, Session } from "./types.js";
import { Avatar, Dot, Icon, ProgressBar, type IconName } from "./ui.js";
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
  return <Shell me={session.user} path={path} onSignOut={load} />;
}

const ROLE_NAMES = { admin: "Administrator", responder: "Responder", viewer: "Viewer" } as const;

function Shell({ me, path, onSignOut }: { me: Me; path: string; onSignOut: () => void }) {
  const brand = useBranding();
  const name = brand.name;
  const ctx: Ctx = { me, can: (r) => RANK[me.role] >= RANK[r] };
  useEffect(() => {
    // Warm the pages people open most, after the first one has drawn.
    const t = setTimeout(() => {
      for (const load of [pages.overview, pages.monitor, pages.incidents, pages.oncall]) void load();
    }, 1500);
    return () => clearTimeout(t);
  }, []);
  // The watch bar: how many monitors are up, degraded and down, and how many incidents are open, kept current.
  const [watch, setWatch] = useState<{ up: number; degraded: number; down: number; open: number } | null>(
    null,
  );
  useEffect(() => {
    const load = () => {
      // A tab nobody looks at does not ask; it catches up when it is shown again.
      if (document.hidden) return;
      void api
        .quiet<Overview>("/api/overview")
        .then((o) =>
          setWatch({
            up: o.counts.up,
            degraded: o.counts.degraded,
            down: o.counts.down,
            open: o.incidents.filter((i) => i.status === "open").length,
          }),
        )
        .catch(() => {});
    };
    load();
    const t = setInterval(load, 15000);
    window.addEventListener("wk:changed", load);
    document.addEventListener("visibilitychange", load);
    return () => {
      clearInterval(t);
      window.removeEventListener("wk:changed", load);
      document.removeEventListener("visibilitychange", load);
    };
  }, [path]);
  const active = watch?.open ?? 0;
  useEffect(() => {
    document.title = active ? `(${active}) ${name}` : name;
  }, [active, name]);
  const [, setThemeShown] = useState(theme());
  useEffect(() => {
    const on = () => setThemeShown(theme());
    window.addEventListener("wk:theme", on);
    return () => window.removeEventListener("wk:theme", on);
  }, []);

  const nav: [string, string, IconName][] = [
    ["/", "Overview", "overview"],
    ["/incidents", "Incidents", "incidents"],
    ["/oncall", "On-call", "oncall"],
    ["/pages", "Status pages", "pages"],
    ["/maintenance", "Maintenance", "maintenance"],
    ["/channels", "Channels", "channels"],
    ["/people", "People", "people"],
    ["/reports", "Reports", "reports"],
    ["/settings", "Settings", "settings"],
  ];
  const on = (to: string) =>
    to === "/" ? path === "/" || path.startsWith("/monitors") : path.startsWith(to);
  const count = (to: string) =>
    to === "/incidents" && active ? <span className="count">{active}</span> : null;

  const signOut = async () => {
    await api.post("/api/logout");
    onSignOut();
    navigate("/");
  };
  const dark = theme() === "dark";
  const toggleTheme = () => setTheme(dark ? "light" : "dark");
  const meMenu = (): Items => [
    { label: "Your account", icon: "key", to: "/settings/account" },
    { label: "Search and commands", icon: "search", hint: "Ctrl K", onSelect: showPalette },
    { label: dark ? "Light theme" : "Dark theme", icon: dark ? "light" : "dark", onSelect: toggleTheme },
    "-",
    !isDemo && { label: "Sign out", icon: "logout", onSelect: () => void signOut() },
  ];
  // On a phone the bottom bar has room for four places; the rest are under "More".
  const moreMenu = (): Items => [
    ...nav.slice(4).map(([to, label, icon]) => ({ label, icon, to })),
    "-",
    ...meMenu(),
  ];

  let page: ReactNode;
  let m: Record<string, string> | null;
  if (path === "/") page = <OverviewPage ctx={ctx} />;
  else if (path === "/monitors/new") page = <MonitorForm ctx={ctx} />;
  else if ((m = match("/monitors/:id/edit", path))) page = <MonitorForm ctx={ctx} id={m.id} />;
  else if ((m = match("/monitors/:id", path))) page = <MonitorPage ctx={ctx} id={m.id!} />;
  else if (path === "/incidents") page = <Incidents ctx={ctx} />;
  else if ((m = match("/incidents/:id", path))) page = <IncidentPage ctx={ctx} id={m.id!} />;
  else if (path === "/oncall") page = <OnCall ctx={ctx} />;
  else if (path === "/channels") page = <Channels ctx={ctx} view="channels" />;
  else if (path === "/people") page = <Channels ctx={ctx} view="people" />;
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

  const strip: [keyof NonNullable<typeof watch>, string, string][] = [
    ["down", "down", "down"],
    ["degraded", "degraded", "degraded"],
    ["up", "up", "up"],
  ];

  return (
    <>
      {isDemo && <DemoBanner />}
      <header className="top">
        <div className="bar">
          <Link to="/" className="brand" aria-label={`${name}: overview`}>
            <img src={logoOf(brand)} alt="" />
            <span>{name}</span>
          </Link>
          {/* The overview says it itself. */}
          {watch && path !== "/" && (
            <div className="watch" role="group" aria-label="Monitors by status">
              {strip
                .filter(([k]) => (k === "up" ? !watch.down && !watch.degraded : watch[k]))
                .map(([k, label, status]) => (
                  <button
                    key={k}
                    data-tip={`Show the monitors that are ${label}`}
                    onClick={() => navigate(`/?status=${status}`)}
                  >
                    <Dot status={status} title={`${watch[k]} ${label}`} />
                    {watch[k]}
                    <span className="lbl">{label}</span>
                  </button>
                ))}
            </div>
          )}
          <div className="grow" />
          <button
            className="search-btn"
            onClick={showPalette}
            aria-label="Search and commands"
            data-tip="Search and commands"
          >
            <Icon name="search" />
            <span>Search or jump to…</span>
            <kbd>Ctrl K</kbd>
          </button>
          <button
            className="icon-btn hide-sm"
            onClick={toggleTheme}
            aria-label={dark ? "Light theme" : "Dark theme"}
            data-tip={dark ? "Light theme" : "Dark theme"}
          >
            <Icon name={dark ? "light" : "dark"} />
          </button>
          <button
            className="me-btn"
            aria-haspopup="menu"
            aria-label={`${me.name}, ${ROLE_NAMES[me.role]}`}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openMenu(
                { x: r.right, y: r.bottom, anchor: r },
                meMenu(),
                `${me.name} · ${ROLE_NAMES[me.role]}`,
              );
            }}
          >
            <Avatar id={me.id} name={me.name} />
            <span className="name">{me.name}</span>
          </button>
        </div>
        <nav className="tabs-main" aria-label="Sections">
          {nav.map(([to, label, icon]) => (
            <Link
              key={to}
              to={to}
              className={on(to) ? "active" : ""}
              aria-current={on(to) ? "page" : undefined}
            >
              <Icon name={icon} />
              {label}
              {count(to)}
            </Link>
          ))}
        </nav>
      </header>
      <main>
        <Suspense fallback={<div className="page-loading" aria-busy="true" />}>{page}</Suspense>
      </main>
      <nav className="bottom-nav" aria-label="Sections">
        {nav.slice(0, 4).map(([to, label, icon]) => (
          <Link
            key={to}
            to={to}
            className={on(to) ? "active" : ""}
            aria-current={on(to) ? "page" : undefined}
          >
            <Icon name={icon} />
            {label === "Status pages" ? "Pages" : label}
            {count(to)}
          </Link>
        ))}
        <button
          className={nav.slice(4).some(([to]) => on(to)) ? "active" : ""}
          aria-haspopup="menu"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            openMenu({ x: r.right, y: r.top, anchor: r }, moreMenu(), `${me.name} · ${ROLE_NAMES[me.role]}`);
          }}
        >
          <Icon name="menu" />
          More
        </button>
      </nav>
      <Palette ctx={ctx} nav={nav} />
    </>
  );
}
