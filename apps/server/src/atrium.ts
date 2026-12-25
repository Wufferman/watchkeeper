import type { AppOptions } from "./app.js";
import type { Config } from "./config.js";

/** Atrium's part of the app (M6): nothing until ATRIUM_URL is set. */
export async function withAtrium(_config: Config): Promise<Partial<AppOptions>> {
  return {};
}
