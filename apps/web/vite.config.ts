import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Writes .br and .gz next to each script, style and SVG, so the server sends them compressed at no cost. */
function precompress(): Plugin {
  let outDir = "dist";
  return {
    name: "watchkeeper-precompress",
    apply: "build",
    configResolved(c) {
      outDir = c.build.outDir;
    },
    closeBundle() {
      const walk = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
        );
      for (const file of walk(outDir).filter((f) => /\.(js|css|svg|html)$/.test(f))) {
        const body = readFileSync(file);
        if (body.length < 1024) continue;
        writeFileSync(`${file}.gz`, gzipSync(body, { level: 9 }));
        writeFileSync(
          `${file}.br`,
          brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
        );
      }
    },
  };
}

// White label for the demo (the server reads BRAND_* at run time instead): VITE_BRAND_NAME, VITE_BRAND_TAGLINE,
// VITE_BRAND_ACCENT (#rrggbb), VITE_BRAND_LOCKED and VITE_BRAND_LOGO_FILE (a .png, .svg, .jpg or .webp file).
const logoFile = process.env.VITE_BRAND_LOGO_FILE;
const LOGO_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
const logo = logoFile
  ? `data:${LOGO_TYPES[extname(logoFile).toLowerCase()] ?? "image/png"};base64,${readFileSync(logoFile).toString("base64")}`
  : "";

// `--mode demo` builds the GitHub Pages demo: the same app, with the engine running in the browser.
export default defineConfig(({ mode }) => ({
  define: { "import.meta.env.VITE_BRAND_LOGO": JSON.stringify(logo) },
  base: mode === "demo" ? (process.env.DEMO_BASE ?? "/watchkeeper/") : "/",
  plugins: mode === "demo" ? [react()] : [react(), precompress()],
  build: { outDir: mode === "demo" ? "dist-demo" : "dist", chunkSizeWarningLimit: 900 },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:4300" } },
}));
