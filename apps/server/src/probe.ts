/**
 * Probe mode: `node dist/main.js probe`. Checks the monitors a Watchkeeper server assigns to this probe, from where
 * it runs (another region, or inside a private network), and reports the results. It needs only outbound HTTPS.
 */
import type { CheckOutcome, CheckResult } from "@watchkeeper/core";
import { runCheck, type CheckSpec } from "./checks.js";
import { VERSION } from "./app.js";

interface Job extends CheckSpec {
  name: string;
  intervalSeconds: number;
}

export async function runProbe(env: Record<string, string | undefined> = process.env, signal?: AbortSignal) {
  const server = env.WATCHKEEPER_URL?.replace(/\/$/, "");
  const token = env.WATCHKEEPER_PROBE_TOKEN;
  if (!server || !token)
    throw new Error(
      "A probe needs WATCHKEEPER_URL (the server) and WATCHKEEPER_PROBE_TOKEN (from Settings → Probes)",
    );
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  let jobs: Job[] = [];
  const next = new Map<string, number>();
  let outbox: Omit<CheckResult, "location">[] = [];
  const log = (m: string) => console.log(`[probe] ${new Date().toISOString()} ${m}`);

  const refresh = async () => {
    const res = await fetch(`${server}/api/probe/jobs?version=${VERSION}`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`${server} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as { probe: { name: string }; monitors: Job[] };
    if (!jobs.length)
      log(`checking for ${server} as "${body.probe.name}": ${body.monitors.length} monitor(s)`);
    jobs = body.monitors;
  };
  const flush = async () => {
    if (!outbox.length) return;
    const batch = outbox;
    outbox = [];
    const res = await fetch(`${server}/api/probe/results`, {
      method: "POST",
      headers,
      body: JSON.stringify({ results: batch }),
      signal: AbortSignal.timeout(15_000),
    }).catch((e: Error) => ({ ok: false, status: 0, text: async () => e.message }) as const);
    // Keep the results for the next try, up to a limit.
    if (!res.ok) {
      outbox = [...batch, ...outbox].slice(-1000);
      log(`reporting failed (${res.status || "network"}): ${(await res.text()).slice(0, 200)}`);
    }
  };

  await refresh();
  let lastRefresh = Date.now();
  let lastFlush = Date.now();
  const running = new Set<string>();
  while (!signal?.aborted) {
    const now = Date.now();
    for (const j of jobs) {
      if (running.has(j.id) || (next.get(j.id) ?? 0) > now) continue;
      next.set(j.id, now + j.intervalSeconds * 1000);
      running.add(j.id);
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), j.timeoutSeconds * 1000);
      const at = new Date().toISOString();
      runCheck(j, ctl.signal)
        .catch((e: Error): CheckOutcome => ({
          ok: false,
          latencyMs: null,
          message: ctl.signal.aborted ? `No answer within ${j.timeoutSeconds} s` : e.message,
        }))
        .then((r) =>
          outbox.push({
            monitorId: j.id,
            at,
            ok: r.ok,
            degraded: r.degraded,
            latencyMs: r.latencyMs,
            message: r.message,
          }),
        )
        .finally(() => {
          clearTimeout(timer);
          running.delete(j.id);
        });
    }
    if (now - lastFlush > 5_000) {
      lastFlush = now;
      await flush();
    }
    if (now - lastRefresh > 60_000) {
      lastRefresh = now;
      await refresh().catch((e: Error) => log(`could not refresh the monitors: ${e.message}`));
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  await flush();
}
