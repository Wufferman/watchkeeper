# ADR-001: Stack

**Status:** accepted

Watchkeeper uses the same stack as Atrium, Fathom and archlens, so one person can work on all of them and they share
the Atrium SDK:

- TypeScript on Node 24, pnpm workspaces and Turborepo.
- Server: Fastify 5, Kysely (SQLite as built into Node by default, PostgreSQL through pg), zod, jose for
  sign-in tokens, Node's own Argon2id for passwords. Email, cookies, security headers and rate limits are our own code (SECURITY.md).
- Web: React 19 and Vite, with no component library: plain CSS in one file, the same tokens as Atrium.
- Tests: vitest; Playwright for the browser smoke test.

Checks use Node's own `http`, `https`, `net` and `dns` modules (not fetch) so a check can read the TLS certificate,
control redirects and use a fresh connection each time. Ping runs the system's `ping`, which the image installs.
