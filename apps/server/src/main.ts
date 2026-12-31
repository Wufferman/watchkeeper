import { buildApp, VERSION } from "./app.js";
import { copySqlite, nightlyBackups } from "./backup.js";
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
  // Every night a copy of the SQLite file; PostgreSQL has backups of its own (pg_dump).
  const file = config.database.startsWith("sqlite:") ? config.database.slice("sqlite:".length) : "";
  const backups =
    file && file !== ":memory:"
      ? nightlyBackups({
          ...config.backups,
          name: "watchkeeper",
          extension: "db",
          write: (to) => copySqlite(file, to),
          log: (m) => app.log.info(m),
        })
      : null;
  const atrium = await withAtrium(config, VERSION, process.env, {
    backupFailure: () => backups?.failure() ?? null,
  });
  const { app, engine } = await buildApp({ config, store, logger: true, ...atrium.options });
  await app.listen({ host: config.host, port: config.port });
  // Registers with Atrium (or answers its consent check) once the server answers.
  atrium.start().catch((e) => app.log.error({ err: e }, "could not register with Atrium"));
  const stopBackups = backups?.start();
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
    stopBackups?.();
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
