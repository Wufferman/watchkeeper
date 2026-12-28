/**
 * White label in the browser: the branding in force (GET /api/branding), applied to the page. It is kept in this
 * browser too, so the next visit paints the right name, colour and logo before the request answers.
 */
import { useEffect, useState } from "react";
import { DEFAULT_BRANDING, type BrandingView } from "@watchkeeper/core/constants";
import { api } from "./api.js";
import { theme } from "./theme.js";

const KEY = "watchkeeper.branding";
let current: BrandingView = { ...DEFAULT_BRANDING, locked: false, customised: false };

export const branding = () => current;

/** The branding, re-rendered when it changes (saved in Settings, or loaded). */
export function useBranding() {
  const [b, setB] = useState(current);
  useEffect(() => {
    const on = () => setB(current);
    window.addEventListener("wk:brand", on);
    window.addEventListener("wk:theme", on);
    return () => {
      window.removeEventListener("wk:brand", on);
      window.removeEventListener("wk:theme", on);
    };
  }, []);
  return b;
}

/** The logo for the current theme: the dark variant in the dark theme when there is one, else Watchkeeper's mark. */
export const logoOf = (b: BrandingView) =>
  (theme() === "dark" && b.logoDark) || b.logo || `${import.meta.env.BASE_URL}favicon.svg`;

export function setBranding(b: BrandingView) {
  // The tab's title ends with the name everywhere but on a public status page, which keeps its own.
  if (document.title.endsWith(current.name))
    document.title = document.title.slice(0, -current.name.length) + b.name;
  current = b;
  try {
    localStorage.setItem(KEY, JSON.stringify(b));
  } catch {
    // Too large for storage (two big logos) or a private window: the next visit waits for the request instead.
  }
  apply();
  window.dispatchEvent(new Event("wk:brand"));
}

/** Uses the kept branding at once, then asks the server for what is in force. */
export function initBranding() {
  try {
    const kept = localStorage.getItem(KEY);
    if (kept) current = { ...current, ...(JSON.parse(kept) as BrandingView) };
  } catch {
    // Nothing kept, or unreadable: the defaults until the request answers.
  }
  if (document.title === DEFAULT_BRANDING.name) document.title = current.name;
  apply();
  window.addEventListener("wk:theme", apply);
  api
    .quiet<BrandingView>("/api/branding")
    .then(setBranding)
    .catch(() => {});
}

function apply() {
  const b = current;
  // Accent shades for each theme; Watchkeeper's own amber keeps its hand-tuned values in the stylesheet.
  let style = document.getElementById("wk-brand") as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = "wk-brand";
    document.head.append(style);
  }
  style.textContent = b.accent.toLowerCase() === DEFAULT_BRANDING.accent ? "" : accentCss(b.accent);
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) {
    const href = logoOf(b);
    icon.href = href;
    icon.type = /^data:([^;]+)/.exec(href)?.[1] ?? "image/svg+xml";
  }
}

// ── Colour ────────────────────────────────────────────────────────────────────────────────────────────────────

type Rgb = [number, number, number];
const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const toHex = (c: Rgb) => "#" + c.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
const lum = (c: Rgb) => {
  const [r, g, b] = c.map((x) => {
    const s = x / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: Rgb, b: Rgb) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
};
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((x, i) => x + (b[i]! - x) * t) as Rgb;

/** Moves `c` towards `to` in small steps until it reaches `ratio` against `bg`. */
function reach(c: Rgb, to: Rgb, bg: Rgb, ratio: number): Rgb {
  for (let t = 0; t <= 1; t += 0.04) {
    const x = mix(c, to, t);
    if (contrast(x, bg) >= ratio) return x;
  }
  return to;
}

// The darkest page colour of the light theme and the lightest panel of the dark one a button sits on.
const DARK_BG: Rgb = [0x1f, 0x1c, 0x18];
const LIGHT_BG: Rgb = [0xf3, 0xee, 0xe5];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
const ink = (c: Rgb) => (contrast(c, BLACK) >= contrast(c, WHITE) ? "#111111" : "#ffffff");

/**
 * The three accent tokens for a theme from one colour: the fill (buttons, the chosen tab) at 3:1 against the page,
 * the text on that fill, and accent text (links) at 4.5:1, as WCAG asks of large and normal text.
 */
export function accentVars(hex: string, t: "dark" | "light") {
  const c = toRgb(hex);
  const [bg, to] = t === "dark" ? [DARK_BG, WHITE] : [LIGHT_BG, BLACK];
  const fill = reach(c, to, bg, 3);
  return {
    "--accent": toHex(fill),
    "--accent-ink": ink(fill),
    "--accent-text": toHex(reach(fill, to, bg, 4.5)),
  };
}

const css = (v: Record<string, string>) =>
  Object.entries(v)
    .map(([k, x]) => `${k}:${x}`)
    .join(";");
export const accentCss = (hex: string) =>
  `:root[data-theme="dark"]{${css(accentVars(hex, "dark"))}}` +
  `:root[data-theme="light"]{${css(accentVars(hex, "light"))}}`;
