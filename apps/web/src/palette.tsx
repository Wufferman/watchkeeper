/**
 * The command palette: ⌘K, Ctrl+K or "/" from anywhere. Jump to any monitor, incident or page, or run an action,
 * by typing a few letters of it.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Ctx } from "./App.js";
import { api } from "./api.js";
import { Icon, type IconName } from "./icons.js";
import { navigate } from "./router.js";
import { setTheme, theme } from "./theme.js";
import type { Overview } from "./types.js";
import { Dot } from "./ui.js";

interface Entry {
  group: string;
  label: string;
  hint?: string;
  icon?: IconName;
  status?: string;
  run: () => void;
}

let openPalette: () => void = () => {};
export const showPalette = () => openPalette();

export function Palette({ ctx, nav }: { ctx: Ctx; nav: [string, string, IconName][] }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [data, setData] = useState<Overview | null>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    openPalette = () => setOpen(true);
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest?.("input, textarea, select, [contenteditable]");
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!open) return;
    setQ("");
    setAt(0);
    void api.quiet<Overview>("/api/overview").then(setData, () => {});
  }, [open]);

  const entries = useMemo(() => {
    const e: Entry[] = [];
    const go = (to: string) => () => navigate(to);
    if (ctx.can("admin"))
      e.push({ group: "Actions", label: "Add a monitor", icon: "plus", run: go("/monitors/new") });
    if (ctx.can("responder"))
      e.push({ group: "Actions", label: "Open an incident", icon: "incidents", run: go("/incidents?new=1") });
    if (ctx.can("admin"))
      e.push({
        group: "Actions",
        label: "Schedule maintenance",
        icon: "wrench",
        run: go("/maintenance?new=1"),
      });
    e.push({
      group: "Actions",
      label: theme() === "dark" ? "Switch to the light theme" : "Switch to the dark theme",
      icon: theme() === "dark" ? "light" : "dark",
      run: () => setTheme(theme() === "dark" ? "light" : "dark"),
    });
    for (const i of data?.incidents ?? [])
      e.push({
        group: "Open incidents",
        label: `#${i.number} ${i.title}`,
        status: i.status === "open" ? "down" : "degraded",
        run: go(`/incidents/${i.id}`),
      });
    for (const m of data?.monitors ?? [])
      e.push({
        group: "Monitors",
        label: m.name,
        hint: m.group ?? undefined,
        status: m.state.status,
        run: go(`/monitors/${m.id}`),
      });
    for (const [to, label, icon] of nav) e.push({ group: "Go to", label, icon, run: go(to) });
    return e;
  }, [data, ctx, nav, open]);

  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (x: Entry) =>
      words.every((w) => `${x.label} ${x.hint ?? ""} ${x.group}`.toLowerCase().includes(w));
    const r = entries.filter(hit);
    // With nothing typed, the list stays short: actions, open incidents and the places to go.
    return words.length ? r.slice(0, 50) : r.filter((x) => x.group !== "Monitors" || x.status === "down");
  }, [entries, q]);

  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  if (!open) return null;
  const close = () => setOpen(false);
  const run = (x: Entry | undefined) => {
    if (!x) return;
    close();
    x.run();
  };
  let last = "";
  return (
    <div className="palette-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
        <div className="palette-input">
          <Icon name="search" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a monitor, incident or page, or type a command"
            aria-label="Search"
            aria-controls="palette-list"
            aria-activedescendant={`pal-${at}`}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setAt((a) => Math.min(shown.length - 1, a + 1));
              else if (e.key === "ArrowUp") setAt((a) => Math.max(0, a - 1));
              else if (e.key === "Enter") run(shown[at]);
              else if (e.key === "Escape") close();
              else return;
              e.preventDefault();
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <ul id="palette-list" role="listbox" ref={list}>
          {shown.flatMap((x, i) => {
            const head =
              x.group !== last ? (
                <li key={`g-${x.group}`} className="group" role="presentation">
                  {x.group}
                </li>
              ) : null;
            last = x.group;
            return [
              head,
              <li
                key={i}
                id={`pal-${i}`}
                role="option"
                aria-selected={i === at}
                className={`item${i === at ? " on" : ""}`}
                onPointerMove={() => setAt(i)}
                onClick={() => run(x)}
              >
                {x.status ? <Dot status={x.status} /> : <Icon name={x.icon ?? "open"} />}
                <span className="grow">{x.label}</span>
                {x.hint && <span className="faint small">{x.hint}</span>}
              </li>,
            ];
          })}
          {!shown.length && <li className="group">Nothing matches “{q}”.</li>}
        </ul>
        <div className="foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>Enter</kbd> to open
          </span>
          <span>
            <kbd>/</kbd> or <kbd>Ctrl K</kbd> from anywhere
          </span>
        </div>
      </div>
    </div>
  );
}
