/**
 * One action menu per thing (a monitor, an incident, a channel…), reached three ways: right-click, the "⋯" button
 * that shows on hover (always on touch screens), and a long press. On a phone it opens as a sheet from the bottom.
 * Also the tooltips: any element with `data-tip` gets one, styled and without the browser's delay.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from "react";
import { Icon, type IconName } from "./icons.js";
import { navigate } from "./router.js";
import { toast } from "./ui.js";

export type MenuItem =
  | {
      label: string;
      icon?: IconName;
      /** A keyboard shortcut or short note, shown on the right. */
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      /** Navigate inside the app. */
      to?: string;
      /** Open another site (a public status page, a record in another system). */
      href?: string;
      onSelect?: () => void;
    }
  | "-";
export type Items = (MenuItem | false | null | undefined | "")[];

type Open = { title?: string; items: MenuItem[]; x: number; y: number; anchor?: DOMRect };
let setOpen: (o: Open | null) => void = () => {};

const clean = (items: Items): MenuItem[] => {
  const list = items.filter((i): i is MenuItem => !!i);
  // No separator first, last or twice in a row.
  return list.filter((it, i) => it !== "-" || (i > 0 && i < list.length - 1 && list[i - 1] !== "-"));
};

export function openMenu(at: { x: number; y: number; anchor?: DOMRect }, items: Items, title?: string) {
  const list = clean(items);
  if (list.length) setOpen({ ...at, items: list, title });
}

const touch = () => window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 640;

/**
 * Props for the element the menu belongs to: right-click and long press open it. Shift + right-click keeps the
 * browser's own menu, for copying text.
 */
export function menuFor(items: () => Items, title?: string) {
  let timer: number | undefined;
  let start: { x: number; y: number } | null = null;
  let fired = false;
  return {
    onContextMenu: (e: MouseEvent) => {
      if (e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      openMenu({ x: e.clientX, y: e.clientY }, items(), title);
    },
    onTouchStart: (e: TouchEvent) => {
      // The innermost element with a menu takes the press (a shift inside a schedule's card, say).
      const native = e.nativeEvent as globalThis.TouchEvent & { wkMenu?: boolean };
      if (native.wkMenu || e.touches.length > 1) return;
      native.wkMenu = true;
      const t = e.touches[0]!;
      start = { x: t.clientX, y: t.clientY };
      fired = false;
      timer = window.setTimeout(() => {
        fired = true;
        navigator.vibrate?.(10);
        openMenu(start!, items(), title);
      }, 480);
    },
    onTouchMove: (e: TouchEvent) => {
      const t = e.touches[0]!;
      if (start && Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) clearTimeout(timer);
    },
    onTouchEnd: (e: TouchEvent) => {
      clearTimeout(timer);
      // The press opened the menu: the tap that ends it is not a click on the row.
      if (fired) e.preventDefault();
    },
  };
}

/** The "⋯" button: opens the same menu under itself. */
export function More({
  items,
  title,
  label = "Actions",
}: {
  items: () => Items;
  title?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="more"
      aria-label={title ? `${label} for ${title}` : label}
      aria-haspopup="menu"
      data-tip={label}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        openMenu({ x: r.right, y: r.bottom, anchor: r }, items(), title);
      }}
    >
      <Icon name="more" />
    </button>
  );
}

export function MenuHost() {
  const [open, set] = useState<Open | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [active, setActive] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLElement | null>(null);
  useEffect(() => {
    setOpen = (o) => {
      back.current = o ? (document.activeElement as HTMLElement) : back.current;
      set(o);
      setPos(null);
      setActive(o ? o.items.findIndex((i) => i !== "-" && !i.disabled) : 0);
    };
  }, []);
  const close = (refocus = true) => {
    set(null);
    if (refocus) back.current?.focus?.();
  };
  const sheet = open ? touch() : false;

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => !ref.current?.contains(e.target as Node) && close(false);
    const gone = () => close(false);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("resize", gone);
    window.addEventListener("popstate", gone);
    if (!sheet) window.addEventListener("scroll", gone, true);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("resize", gone);
      window.removeEventListener("popstate", gone);
      window.removeEventListener("scroll", gone, true);
    };
  }, [open, sheet]);

  // Place it inside the window: below-right of the pointer, or flipped when there is no room.
  useEffect(() => {
    if (!open || sheet || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const pad = 8;
    let left = open.anchor ? open.anchor.right - r.width : open.x;
    let top = open.anchor ? open.anchor.bottom + 4 : open.y;
    if (left + r.width > innerWidth - pad) left = innerWidth - pad - r.width;
    if (top + r.height > innerHeight - pad)
      top = open.anchor ? open.anchor.top - r.height - 4 : open.y - r.height;
    setPos({ left: Math.max(pad, left), top: Math.max(pad, top) });
  }, [open, sheet]);

  useEffect(() => {
    if (open) ref.current?.querySelectorAll<HTMLElement>("[role=menuitem]")[active]?.focus();
  }, [open, active, pos]);

  if (!open) return null;
  const items = open.items;
  const choose = (it: Exclude<MenuItem, "-">) => {
    if (it.disabled) return;
    close(false);
    if (it.to) navigate(it.to);
    else if (it.href) window.open(it.href, "_blank", "noopener");
    else it.onSelect?.();
  };
  const usable = (it: MenuItem) => it !== "-" && !it.disabled;
  const step = (d: number) => {
    let i = active;
    for (let n = 0; n < items.length; n++) {
      i = (i + d + items.length) % items.length;
      const it = items[i]!;
      if (it !== "-" && !it.disabled) return setActive(i);
    }
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    else if (e.key === "Home") setActive(items.findIndex(usable));
    else if (e.key === "End") setActive(items.length - 1 - [...items].reverse().findIndex(usable));
    else if (e.key === "Escape" || e.key === "Tab") close();
    else return;
    e.preventDefault();
  };

  const list = (
    <div
      ref={ref}
      role="menu"
      aria-label={open.title ?? "Actions"}
      className={sheet ? "menu sheet" : "menu"}
      style={sheet ? undefined : (pos ?? { left: -9999, top: -9999 })}
      onKeyDown={keys}
      onContextMenu={(e) => e.preventDefault()}
    >
      {open.title && <div className="menu-title">{open.title}</div>}
      {items.map((it, i) =>
        it === "-" ? (
          <div key={i} className="menu-sep" role="separator" />
        ) : (
          <button
            key={i}
            role="menuitem"
            type="button"
            tabIndex={i === active ? 0 : -1}
            className={`${it.danger ? "danger" : ""}${i === active && !sheet ? " on" : ""}`}
            disabled={it.disabled}
            onPointerEnter={() => !it.disabled && setActive(i)}
            onClick={() => choose(it)}
          >
            {it.icon ? <Icon name={it.icon} /> : <span className="icon" />}
            <span className="grow">{it.label}</span>
            {it.href && <Icon name="external" />}
            {it.hint && <kbd>{it.hint}</kbd>}
          </button>
        ),
      )}
      {sheet ? (
        <button type="button" className="menu-cancel" onClick={() => close()}>
          Cancel
        </button>
      ) : (
        <div className="menu-foot">Shift + right-click: the browser's menu</div>
      )}
    </div>
  );
  return sheet ? <div className="sheet-back">{list}</div> : list;
}

/** Copies text, with a toast. */
export async function copy(text: string, what = "Copied") {
  await navigator.clipboard.writeText(text).then(
    () => toast(what),
    () => toast("The browser did not allow copying", true),
  );
}

/** Tooltips for every `data-tip`: on hover after a moment (at once when moving between them) and on keyboard focus. */
export function TipHost() {
  const [tip, setTip] = useState<{ text: string; r: DOMRect } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; below: boolean } | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    let shownAt = 0;
    let el: HTMLElement | null = null;
    const show = (t: HTMLElement, now = false) => {
      el = t;
      clearTimeout(timer);
      const go = () => {
        if (el !== t || !t.isConnected) return;
        const text = t.dataset.tip;
        if (text) setTip({ text, r: t.getBoundingClientRect() });
        shownAt = Date.now();
      };
      // Once one tip is showing, the next one comes at once.
      if (now || Date.now() - shownAt < 600) go();
      else timer = window.setTimeout(go, 280);
    };
    const hide = () => {
      clearTimeout(timer);
      if (el) shownAt = Date.now();
      el = null;
      setTip(null);
    };
    const over = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const t = (e.target as Element).closest?.<HTMLElement>("[data-tip]");
      if (t === el) return;
      if (t) show(t);
      else hide();
    };
    const focus = (e: FocusEvent) => {
      const t = (e.target as Element).closest?.<HTMLElement>("[data-tip]");
      if (t && (e.target as HTMLElement).matches(":focus-visible")) show(t, true);
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
    };
  }, []);
  useEffect(() => {
    if (!tip || !ref.current) return setPos(null);
    const w = ref.current.offsetWidth;
    const h = ref.current.offsetHeight;
    const below = tip.r.top - h - 8 < 4;
    const left = Math.min(innerWidth - w - 6, Math.max(6, tip.r.left + tip.r.width / 2 - w / 2));
    setPos({ left, top: below ? tip.r.bottom + 7 : tip.r.top - h - 7, below });
  }, [tip]);
  if (!tip) return null;
  return (
    <div
      ref={ref}
      className={`tip${pos?.below ? " below" : ""}`}
      role="tooltip"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
    >
      {tip.text}
    </div>
  );
}

/** Single-key shortcuts for a page (E to edit, A to acknowledge…), ignored while typing or with a modifier held. */
export function useKeys(keys: Record<string, (() => void) | false | undefined>) {
  const ref = useRef(keys);
  ref.current = keys;
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      if (
        (e.target as HTMLElement).closest?.(
          "input, textarea, select, [contenteditable], [role=dialog], [role=menu]",
        )
      )
        return;
      const fn = ref.current[e.key.toLowerCase()];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}
