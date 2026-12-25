/** Dark (the default, for a screen that is watched at night too) or light. Kept in this browser. */
export type Theme = "dark" | "light";
const KEY = "watchkeeper.theme";

export const theme = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem(KEY, t);
  } catch {
    // Private windows may refuse storage: the choice then lasts until the page is closed.
  }
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", t === "light" ? "#f6f3ec" : "#0f0e0c");
  window.dispatchEvent(new Event("wk:theme"));
}

export function initTheme() {
  let t: string | null = null;
  try {
    t = localStorage.getItem(KEY);
  } catch {
    // As above.
  }
  setTheme(t === "light" ? "light" : "dark");
  // Inside Atrium (or any frame) the bar gets compact.
  if (window.self !== window.top) document.documentElement.classList.add("framed");
}
