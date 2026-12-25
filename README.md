# Watchkeeper

Watchkeeper watches your services and tells the right person when one goes down. Checks, alerts, on-call,
incidents and status pages in one small self-hosted app, and part of the Atrium family next to archlens and Fathom.

**[Try the demo](https://wufferman.github.io/watchkeeper/)**: the real engine running in your browser, on simulated
checks. Break the database and watch one incident open with the database as its probable cause.

## What it does

- **Checks**: HTTP(S) (status, keywords, Atrium health reports, TLS certificate expiry), TCP ports, DNS records, ping,
  and heartbeats for cron jobs and backups. Down only after a number of failed checks in a row, and with several
  locations only when most of them agree.
- **Alerts**: email, Slack, Microsoft Teams, Discord, ntfy (phone push), webhooks and Atrium notifications. Each alert
  carries a link to acknowledge it; a flapping monitor stays in one incident instead of paging every few minutes.
- **On-call**: rotations, overrides ("take a shift"), and escalation policies that page the next person when nobody
  acknowledges.
- **Incidents**: opened and resolved by themselves, or by hand. Monitors that depend on one that is down join its
  incident instead of alerting again. Timeline, notes, status updates and postmortems.
- **Status pages**: public or private, with 90 days of history, your colour and logo, your own domain, email and
  webhook subscriptions and an Atom feed. Maintenance windows are announced and do not count as down time.
- **Reports**: uptime, SLOs and error budgets, mean time to acknowledge and to resolve, as a printable page or CSV.
- **Remote probes**: the same image checks from another region or inside a private network.
- **Atrium**: sign-in, MCP tools and events through [Atrium](https://github.com/wufferman/atrium); monitors proposed
  from archlens's services with their dependencies, and incidents recorded in Fathom. See [docs/ATRIUM.md](docs/ATRIUM.md).

## Run it

```bash
docker run -d -p 4300:4300 -v watchkeeper:/data ghcr.io/wufferman/watchkeeper
```

Open http://localhost:4300 and create the administrator account. [deploy/compose.yaml](deploy/compose.yaml) has the
settings; the main ones:

| Variable                                              | Default                 |                                                                 |
| ----------------------------------------------------- | ----------------------- | --------------------------------------------------------------- |
| `WATCHKEEPER_URL`                                     | `http://localhost:4300` | The address people use, for links in alerts                     |
| `DATABASE_URL`                                        | SQLite in `/data`       | Or `postgres://…`                                               |
| `SMTP_URL`, `SMTP_FROM`                               |                         | For email alerts                                                |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` |                         | Single sign-on; `OIDC_ROLE_CLAIM` and `OIDC_ROLE_MAP` map roles |
| `ATRIUM_URL`, `ATRIUM_CONNECT_TOKEN`                  |                         | Join an Atrium ([docs/ATRIUM.md](docs/ATRIUM.md))               |

A probe: create it in Settings → Probes, then
`docker run -d -e WATCHKEEPER_URL=… -e WATCHKEEPER_PROBE_TOKEN=wkp_… ghcr.io/wufferman/watchkeeper probe`.

## Develop

```bash
pnpm install
pnpm dev        # the server on :4300
pnpm dev:web    # the web app on :5173
pnpm test
```

The engine and the whole API live in `packages/core` and run unchanged in the browser for the demo
([ADR-002](docs/adr/002-one-engine.md)). See [AGENTS.md](AGENTS.md), [docs/PLAN.md](docs/PLAN.md) and
[docs/ROADMAP.md](docs/ROADMAP.md).

## Licence

Apache 2.0
