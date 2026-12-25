import { buildApp } from "./app.js";
import { ConfigError, loadConfig } from "./config.js";
import { runProbe } from "./probe.js";
import { openStore } from "./sqlstore.js";
import { withAtrium } from "./atrium.js";

async function main() {
  if (process.argv[2] === "probe") {
    const ctl = new AbortController();
    for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => ctl.abort());
    await runProbe(process.env, ctl.signal);
    return;
  }
  const config = loadConfig();
  const store = await openStore(config.database);
  const { app, engine } = await buildApp({ config, store, logger: true, ...(await withAtrium(config)) });
  await app.listen({ host: config.host, port: config.port });
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    engine
      .tick({ wait: false })
      .catch((e) => app.log.error({ err: e }, "the check loop failed"))
      .finally(() => (busy = false));
  }, 1000);
  const stop = async () => {
    clearInterval(timer);
    await app.close();
    await store.close();
    process.exit(0);
  };
  for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => void stop());
}

main().catch((e) => {
  console.error(e instanceof ConfigError ? `Watchkeeper cannot start: ${e.message}` : e);
  process.exit(1);
});
