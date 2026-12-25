/** The checks Watchkeeper runs from this server, and from a probe (the same code). */
import { spawn } from "node:child_process";
import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { TLSSocket } from "node:tls";
import { errorText, judgeHttp, type CheckOutcome, type Monitor } from "@watchkeeper/core";

export const USER_AGENT = "Watchkeeper/0.1 (uptime check; +https://github.com/Wufferman/watchkeeper)";
const MAX_BODY = 1024 * 1024;
const MAX_REDIRECTS = 5;

export type CheckSpec = Pick<Monitor, "id" | "type" | "target" | "timeoutSeconds" | "http" | "dns">;

export async function runCheck(m: CheckSpec, signal: AbortSignal): Promise<CheckOutcome> {
  switch (m.type) {
    case "http":
      return httpCheck(m, signal);
    case "tcp":
      return tcpCheck(m.target, signal);
    case "dns":
      return dnsCheck(m, signal);
    case "ping":
      return pingCheck(m.target, m.timeoutSeconds, signal);
    default:
      return { ok: false, latencyMs: null, message: `${m.type} monitors are not checked here` };
  }
}

interface HttpAnswer {
  status: number;
  body: string;
  location?: string;
  certificate?: { expiresAt: string; issuer?: string } | null;
}

function request(url: URL, m: CheckSpec, signal: AbortSignal): Promise<HttpAnswer> {
  const h = m.http;
  const lib = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: h?.method ?? "GET",
        headers: { "user-agent": USER_AGENT, accept: "*/*", ...(h?.headers ?? {}) } as Record<string, string>,
        signal,
        // A fresh connection each time, so the check sees what a new visitor sees (TLS included).
        agent: false,
      },
      (res) => {
        let certificate: HttpAnswer["certificate"] = null;
        const sock = res.socket as TLSSocket;
        if (typeof sock.getPeerCertificate === "function") {
          const c = sock.getPeerCertificate();
          if (c?.valid_to)
            certificate = {
              expiresAt: new Date(c.valid_to).toISOString(),
              issuer: [c.issuer?.O ?? c.issuer?.CN].flat()[0],
            };
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (d: Buffer) => {
          if (size < MAX_BODY) chunks.push(d);
          size += d.length;
        });
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).subarray(0, MAX_BODY).toString("utf8"),
            location: typeof res.headers.location === "string" ? res.headers.location : undefined,
            certificate,
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    if (h?.body && h.method === "POST") req.write(h.body);
    req.end();
  });
}

async function httpCheck(m: CheckSpec, signal: AbortSignal): Promise<CheckOutcome> {
  const started = performance.now();
  let url = new URL(m.target);
  let certificate: HttpAnswer["certificate"] = null;
  for (let hop = 0; ; hop++) {
    const res = await request(url, m, signal);
    if (url.href === new URL(m.target).href) certificate = res.certificate ?? null;
    const redirect = res.status >= 300 && res.status < 400 && res.location;
    if (redirect && (m.http?.followRedirects ?? true)) {
      if (hop >= MAX_REDIRECTS)
        return { ok: false, latencyMs: null, message: `More than ${MAX_REDIRECTS} redirects` };
      url = new URL(res.location!, url);
      continue;
    }
    const latencyMs = Math.round(performance.now() - started);
    const v = judgeHttp(m, { status: res.status, body: res.body, latencyMs });
    if (certificate && Date.parse(certificate.expiresAt) < Date.now())
      return { ok: false, latencyMs, message: "The TLS certificate has expired", certificate };
    return {
      ok: v.ok,
      degraded: v.degraded,
      latencyMs: v.ok ? latencyMs : null,
      message: v.message,
      certificate,
    };
  }
}

function tcpCheck(target: string, signal: AbortSignal): Promise<CheckOutcome> {
  const i = target.lastIndexOf(":");
  const host = target.slice(0, i).replace(/^\[|\]$/g, "");
  const port = Number(target.slice(i + 1));
  const started = performance.now();
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, signal });
    sock.once("connect", () => {
      const latencyMs = Math.round(performance.now() - started);
      sock.destroy();
      resolve({ ok: true, latencyMs, message: `Port ${port} open in ${latencyMs} ms` });
    });
    sock.once("error", (e) => {
      sock.destroy();
      resolve({ ok: false, latencyMs: null, message: errorText(e) });
    });
  });
}

async function dnsCheck(m: CheckSpec, signal: AbortSignal): Promise<CheckOutcome> {
  const r = new Resolver({ timeout: m.timeoutSeconds * 1000, tries: 1 });
  signal.addEventListener("abort", () => r.cancel());
  const type = m.dns?.recordType ?? "A";
  const started = performance.now();
  let answers: string[];
  try {
    const raw = await r.resolve(m.target, type);
    answers = (raw as unknown[]).map((a) =>
      typeof a === "string"
        ? a
        : Array.isArray(a)
          ? a.join("")
          : ((a as { exchange?: string }).exchange ?? JSON.stringify(a)),
    );
  } catch (e) {
    const code = (e as { code?: string }).code;
    return {
      ok: false,
      latencyMs: null,
      message:
        code === "ENODATA" || code === "ENOTFOUND" ? `No ${type} record for ${m.target}` : errorText(e),
    };
  }
  const latencyMs = Math.round(performance.now() - started);
  const expected = m.dns?.expected?.trim();
  if (expected && !answers.some((a) => a.replace(/\.$/, "") === expected.replace(/\.$/, "")))
    return { ok: false, latencyMs: null, message: `${type} is ${answers.join(", ")}, expected ${expected}` };
  return {
    ok: true,
    latencyMs,
    message: `${type} ${answers.slice(0, 3).join(", ")}${answers.length > 3 ? " …" : ""}`,
  };
}

function pingCheck(host: string, timeoutSeconds: number, signal: AbortSignal): Promise<CheckOutcome> {
  return new Promise((resolve) => {
    if (!/^[a-z0-9.:-]+$/i.test(host))
      return resolve({ ok: false, latencyMs: null, message: "Not a host name" });
    const p = spawn("ping", ["-c", "1", "-W", String(Math.max(1, timeoutSeconds)), "--", host], { signal });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", (e) =>
      resolve({
        ok: false,
        latencyMs: null,
        message:
          (e as { code?: string }).code === "ENOENT"
            ? "ping is not installed here; use a TCP monitor instead"
            : errorText(e),
      }),
    );
    p.on("close", (code) => {
      const ms = /time[=<]([\d.]+)\s*ms/.exec(out)?.[1];
      if (code === 0)
        resolve({
          ok: true,
          latencyMs: ms ? Math.round(Number(ms)) : null,
          message: `Reply${ms ? ` in ${ms} ms` : ""}`,
        });
      else resolve({ ok: false, latencyMs: null, message: "No reply" });
    });
  });
}
