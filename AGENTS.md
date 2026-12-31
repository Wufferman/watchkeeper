# Instructions for AI agents working on Watchkeeper

Watchkeeper watches services and tells the right person when one goes down: checks, alerts, on-call, incidents and
status pages. Read `docs/PLAN.md` and the ADRs in `docs/adr/` first.

## Rules

- The engine lives in `packages/core` and never imports Node-only modules: the server and the GitHub Pages demo run
  the same code (ADR-002). Node-only work (network checks, email, SQL) goes in `apps/server`.
- Every API route is in `packages/core/src/api.ts`, so the demo has it too. The server adds only what needs Node:
  sessions and sign-in, heartbeats' raw bodies, static files, Atrium's endpoints.
- Validation lives in the zod schemas in `packages/core/src/model.ts`. Error messages name the field and say how to
  fix it.
- Check behaviour (confirmations, majority of locations, flapping, maintenance, dependencies) is decided in
  `state.ts` and `engine.ts` only, and tested in `packages/core/test`.
- Do not add dependencies that a few lines of code can replace. Use the stack in ADR-001.
- Work milestone by milestone (`docs/ROADMAP.md`). Start with `docs/plans/Mn.md`, end by updating it with what was
  delivered and any deviations.
- No backwards compatibility is needed until there are users: prefer the simplest design.
- Integration with Atrium, archlens and Fathom goes through Atrium's generic contract (capabilities and events),
  never through code for one system on either side.

## Commands

- `pnpm install`, `pnpm test`, `pnpm typecheck`, `pnpm lint`, `pnpm format`
- `pnpm dev` runs the server (port 4300) and `pnpm dev:web` the web app (port 5173, proxied to the server).
- `pnpm --filter @watchkeeper/web build:demo` builds the GitHub Pages demo into `apps/web/dist-demo`.

## User interface

The same rules hold in Atrium, Fathom, archlens and Watchkeeper:

- One main button per page. Rarer actions go in a "⋯" menu, choices that belong together (exports, views) in one menu.
- A menu shows areas, and pages that belong together are tabs of each other.
- Mark the exception, not the rule: nothing that would repeat on nearly every row, no empty fields, no "all is well"
  more than once.
- Say it in words ("56 minutes over the allowed downtime"). Ids, codes and exact names go under a details fold.
- A status has one word and one colour everywhere: up is green, degraded amber, down red, paused or unknown grey.
