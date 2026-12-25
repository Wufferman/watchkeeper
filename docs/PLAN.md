# Watchkeeper: plan

Watchkeeper watches services and tells the right person when one goes down. It does uptime checks, status pages,
on-call rotas and alerts. It is useful on its own and works best next to Atrium, archlens and Fathom.

Name: a watchkeeper is the crew member on watch on a ship, next to Fathom's nautical name. GitHub showed no notable
project of that name. Alternatives: Tidewatch, Lookout. Avoid Vigil, which is a known open-source status page.

## Who it is for

Small and medium organisations, the same people who run Fathom and archlens. They want monitoring that sets itself
up, a status page for customers, and to be woken up only when something is really down. Today they use Uptime Kuma
or a paid SaaS (Better Stack, Statuspage, PagerDuty) and keep incidents, evidence and the service list somewhere else.

## What makes it different

1. **No manual setup.** It finds what to monitor from archlens's service landscape, or from a URL list or a
   compose file. New services are proposed for monitoring; removed ones are flagged.
2. **Knows dependencies.** With archlens's dependency graph, an outage of a database shows as the cause of the five
   services on top of it: one alert, not six.
3. **Feeds the compliance work.** A confirmed outage opens a Fathom incident, which starts the NIS2 24h/72h clocks.
   Monthly availability and SLO reports become evidence for ISO 27001 A.5.30 (ICT readiness for business
   continuity), A.8.6 (capacity) and A.8.16 (monitoring).
4. **Simple.** One container and SQLite by default. Sensible defaults: checks every minute and three failures from
   two locations before an alert.

## Scope

### Checks (monitors)

- HTTP(S): status, a keyword or JSON value, response time, redirect, TLS certificate expiry and the TLS version.
- TCP port, DNS record, and ping (with a TCP fallback where ICMP isn't allowed).
- Heartbeat (push): cron jobs and backups ping a URL; a missed ping is an outage. This covers "did the backup run?"
- Atrium `health@1`: each connected system's own health endpoint.
- Interval, timeout, retries and confirmation before going down; maintenance windows pause alerts.
- **Remote probes (optional):** a tiny agent (the same image, `watchkeeper probe`) run in another location or
  network. An outage needs a majority of locations to agree, which stops false alarms. It also reaches internal
  services from inside a network.

### Alerts and on-call

- Channels: email, webhooks, Slack, Microsoft Teams, Discord, ntfy (push to phones), and Atrium `notify@1`.
  SMS and phone calls through a provider (Twilio) later, as an option.
- On-call schedules: weekly rotations, hand-over time, overrides ("I'm covering Tuesday"), and time zones.
- Escalation policies: notify the person on call; no acknowledgement in 10 minutes means the next level.
- Acknowledge or resolve from the alert itself (a signed link), the web app, or MCP.
- Grouping: one alert per root cause (dependencies), flap detection, and reminders while still down.

### Incidents

- An incident opens automatically from confirmed outages, or by hand. Each has a timeline (checks, alerts, acks,
  notes), affected services, severity, and a postmortem template.
- It pushes to Fathom as an ISMS incident with a link back, and keeps them in step (resolved here means resolved
  there).

### Status pages

- Public or private (sign-in) pages, with components grouped and 90-day uptime bars, current incidents with
  updates, and scheduled maintenance.
- Subscriptions by email, RSS/Atom and webhooks. Custom domain and white-label (name, logo, colours), as in Atrium.
- Several pages per installation (one for customers, one internal).

### Reports

- Uptime and response time per service and per group; SLO targets with error budgets.
- Monthly report (web, PDF, CSV), sent to Fathom as evidence.

### Out of scope

Logs, metrics dashboards and APM (that's Grafana and Prometheus territory); synthetic browser journeys (maybe
later, with Playwright).

## Integration

### Atrium (manifest, sign-in, MCP)

- Sign-in through Atrium; roles `admin`, `responder` (acknowledges, runs incidents) and `viewer`.
- **Provides:**
  - `uptime.status@1` (new generic capability): the current state and uptime of services, by id or URL. Any system
    can show "is it up?" next to its own data: archlens on its landscape, Fathom on its assets.
  - `search@1`: monitors, incidents and status pages.
  - `health@1`: its own health.
- **Requires:**
  - `inventory.services@1` (new generic capability, provided by archlens): the services, their URLs and their
    dependencies. archlens has an SBOM capability today but not a service list.
  - `incident.create@1` (new generic capability, provided by Fathom): open and update an ISMS incident.
  - `notify@1`: alerts through Atrium's notifications.
- **Events sent:** `uptime.down@1`, `uptime.recovered@1`, `uptime.incident.opened@1`, `uptime.incident.resolved@1`.
  With Atrium's automations, someone can bind "down" to anything without code.
- **Events received:** `archlens.landscape.changed@1`, which proposes monitors for new services.
- **MCP tools:** what is down now; the uptime of X last month; who is on call; acknowledge an alert; open an
  incident; post a status update.
- Quantum-safe tokens by default (ML-DSA-65), using `@atrium/sdk`'s `createAtrium`.

The three new capabilities go into Atrium's contract generically (`packages/contract/capabilities`), with no
Watchkeeper-specific code in Atrium. archlens and Fathom each get a small PR to provide theirs.

### Without Atrium

Everything works alone: local accounts plus any OIDC provider, its own notification channels, and monitors from a
URL list. archlens and Fathom can also be linked directly by URL and API token, as Fathom links to archlens today.

## Technical choices

The same stack as Fathom, archlens and Atrium, so it is familiar and shares the SDK:

- TypeScript and pnpm on Node 24, with Fastify 5, Kysely and zod. React 19 and Vite for the web app, and vitest
  and Playwright for tests.
- Storage is SQLite by default, Postgres optionally.
- Check results:
  - raw results are kept 30 days;
  - per-minute, per-hour and per-day rollups are kept 13 months for reports;
  - writes are batched, so one container handles thousands of monitors.
- Scheduler: in-process, with jitter, so checks don't all fire at :00, and a concurrency limit. Probes are a
  separate mode of the same binary and report over HTTPS with a token.
- Security:
  - outbound checks are guarded against server-side request forgery (SSRF), with private ranges only where an admin
    allows them;
  - secrets are encrypted at rest;
  - acknowledge links are signed and expire.
- One Docker image published to GHCR, a compose example, and an entry in Atrium's compose stack.
- A GitHub Pages demo with sample data, as for the other systems.

## Milestones

- **M0, skeleton:** repo layout, CI (lint, typecheck, tests, image), docs, ADRs, the demo pipeline, and AGENTS.md.
- **M1, monitors and checks:** HTTP, TCP, DNS, ping and heartbeat; the scheduler, results and rollups; the monitor
  list and detail pages with charts.
- **M2, alerts:** channels, confirmation and retries, flap detection, maintenance windows, and acknowledge links.
- **M3, on-call:** schedules, rotations, overrides, escalation policies, and "who is on call".
- **M4, incidents:** automatic and manual incidents, the timeline, postmortems, and grouping by dependencies.
- **M5, status pages:** public and private pages, subscriptions, custom domains and white-label.
- **M6, Atrium:**
  - the manifest, sign-in and MCP tools;
  - the events;
  - the three new capabilities in Atrium's contract;
  - the archlens and Fathom PRs to provide them;
  - discovery from archlens.
- **M7, remote probes:** the probe mode, majority voting, and internal networks.
- **M8, reports and SLOs:** error budgets, the monthly report, and Fathom evidence.
- **M9, UI analysis and optimization,** for speed and usability (as in Atrium).

## Questions for you

1. The name: Watchkeeper, or one of the alternatives?
2. SMS and phone calls: worth a paid provider option (Twilio) in a later milestone, or leave it to ntfy and chat?
3. Remote probes: are you likely to run Watchkeeper in more than one location? If not, M7 moves to the end.
