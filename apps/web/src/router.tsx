import {
  useTransition,
  useEffect,
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from "react";

const base = import.meta.env.BASE_URL.replace(/\/$/, "");

function current() {
  const path = window.location.pathname;
  return (path.startsWith(base) ? path.slice(base.length) : path) || "/";
}

export function navigate(to: string) {
  window.history.pushState(null, "", base + to);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.scrollTo(0, 0);
}

/** The current path, and whether the next page is still loading (the current one stays on screen meanwhile). */
export function usePath(): [string, boolean] {
  const [path, setPath] = useState(current);
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    const on = () => startTransition(() => setPath(current()));
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, []);
  return [path, pending];
}

/** Matches "/monitors/:id" against a path; returns the params or null. */
export function match(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/");
  const s = path.split("/");
  if (p.length !== s.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i]!.startsWith(":")) params[p[i]!.slice(1)] = decodeURIComponent(s[i]!);
    else if (p[i] !== s[i]) return null;
  }
  return params;
}

/** A link to a Watchkeeper page, opened without reloading (other anchor attributes, such as aria-label, pass through). */
export function Link({
  to,
  children,
  ...rest
}: { to: string; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "onClick">) {
  const onClick = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(to);
  };
  return (
    <a {...rest} href={base + to} onClick={onClick}>
      {children}
    </a>
  );
}

/** A query parameter of the current address, kept current as the address changes. */
export function useQuery(name: string): string | null {
  const read = () => new URLSearchParams(window.location.search).get(name);
  const [v, setV] = useState(read);
  useEffect(() => {
    const on = () => setV(read());
    window.addEventListener("popstate", on);
    return () => window.removeEventListener("popstate", on);
  }, [name]);
  return v;
}
