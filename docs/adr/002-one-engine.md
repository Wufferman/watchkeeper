# ADR-002: One engine for the server and the demo, on a document store

**Status:** accepted

## Context

The GitHub Pages demo should behave exactly like the product, not like a mock-up that drifts from it. And a monitoring
tool should be easy to run: one container, SQLite by default.

## Decision

- The engine (`packages/core`: state machine, incidents, escalation, on-call, status pages, reports) and the whole
  JSON API (`createApi`) are plain TypeScript with no Node-only imports. The server wraps them in Fastify; the demo
  calls them in the browser with simulated checks.
- Storage is a small `Store` interface. Entities (monitors, incidents, schedules, …) are JSON documents by kind and
  id; check results and hourly rollups are proper tables, since they are many and read by time. `MemoryStore` (demo,
  tests) and `SqlStore` (server) pass the same tests.
- The engine keeps monitors and their state in memory (one process) and writes through to the store. All changes go
  through one lock, so results, acknowledgements and escalations never interleave.

## Consequences

- Queries over entities are done in memory. That is fine for the sizes Watchkeeper is for (thousands of monitors,
  not millions); results and rollups, which do grow, are indexed tables.
- One server process owns the checks. Running two servers against one database would check twice; remote checks
  belong to probes (M7), which only report results.
