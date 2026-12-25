/** The one way the web app talks to Watchkeeper. In the demo build, requests go to the engine in the browser. */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: { issues?: { path: (string | number)[]; message: string }[] } = {},
  ) {
    super(message);
  }
  /** The message for one field, from a validation error. */
  field(name: string) {
    return this.data.issues?.find((i) => i.path.join(".") === name || i.path[0] === name)?.message;
  }
}

export const isDemo = import.meta.env.MODE === "demo";

let csrf = "";
export const setCsrf = (token: string | null | undefined) => {
  csrf = token ?? "";
};

type Handler = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: unknown; type?: string }>;
let demo: Handler | undefined;

let pending = 0;
const watchers = new Set<(n: number) => void>();
export function watchPending(fn: (n: number) => void) {
  watchers.add(fn);
  fn(pending);
  return () => void watchers.delete(fn);
}
const track = (d: number) => {
  pending += d;
  for (const w of watchers) w(pending);
};

async function request<T>(method: string, path: string, body?: unknown, quiet = false): Promise<T> {
  if (!quiet) track(1);
  try {
    if (import.meta.env.MODE === "demo") {
      demo ??= (await import("./demo/backend.js")).handle;
      const r = await demo(method, path, body);
      if (r.status >= 400) {
        const b = r.body as { error?: string; issues?: [] };
        throw new ApiError(r.status, b.error ?? "Request failed", b);
      }
      return r.body as T;
    }
    const res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(method !== "GET" ? { "x-csrf-token": csrf } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null as T;
    const type = res.headers.get("content-type") ?? "";
    const data = type.includes("json") ? await res.json().catch(() => ({})) : await res.text();
    if (!res.ok)
      throw new ApiError(
        res.status,
        (data as { error?: string }).error ?? `Request failed (${res.status})`,
        data as never,
      );
    return data as T;
  } finally {
    if (!quiet) track(-1);
  }
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  /** Polling: no progress bar. */
  quiet: <T>(path: string) => request<T>("GET", path, undefined, true),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

/** A file the server makes (CSV): a link in the real app, generated in the browser in the demo. */
export async function download(path: string, filename: string) {
  if (isDemo) {
    const text = await request<string>("GET", path);
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: filename });
    a.click();
    URL.revokeObjectURL(url);
  } else window.location.href = path;
}
