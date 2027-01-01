# Watchkeeper in Atrium

[Atrium](https://github.com/wufferman/atrium) is the parent application: one sign-in, one shell, and a broker through
which systems use each other's capabilities. Everything here is off unless `ATRIUM_URL` is set.

```bash
ATRIUM_URL=https://atrium.example.com
ATRIUM_CONNECT_TOKEN=atr_con_…   # from Atrium: Systems → Add a system
WATCHKEEPER_URL=https://watchkeeper.example.com
```

Watchkeeper serves its manifest at `/.well-known/atrium.json`, registers once it listens, and appears in Atrium after
an administrator approves it.

## What it gives and uses

| Capability             | Direction | What for                                                                                      |
| ---------------------- | --------- | --------------------------------------------------------------------------------------------- |
| `uptime.status@1`      | provides  | `GET /api/atrium/uptime`: which monitors are up and the open incidents (scope `uptime:read`). |
| `search@1`             | provides  | Monitors, incidents, on-call schedules, status pages and maintenance in Atrium's search.      |
| `attention@1`          | provides  | Incidents that are not resolved, under "Needs your attention" on Atrium's home page.          |
| `inventory.services@1` | uses      | Settings → Discovery proposes monitors from every provider's services, with dependencies.     |
| `incident.create@1`    | uses      | "Record" on an incident sends it to the provider (Fathom); resolving it updates the record.   |
| `notify@1`             | uses      | Channels of type "Atrium" alert through Atrium's own channels.                                |

A caller passes `system` and `ref` to `uptime.status@1` to ask only about the monitors made from its own services:
archlens shows each service's uptime this way. Monitors keep their source (`system`, `ref`) from discovery.

Discovery checks a service's `health` URL if it has one, else its `url`: http(s) as an HTTP check, and
`postgres://host:5432`, `tcp://host:port` and the like as a TCP check of the port. A service with neither is left out.
Dependencies become `dependsOn`, so a database outage opens one incident, not one for every app that needs it.

## Events

Watchkeeper sends `watchkeeper.monitor.down@1`, `watchkeeper.monitor.up@1`, `watchkeeper.incident.opened@1` and
`watchkeeper.incident.resolved@1`. Atrium's automations can react to them, for example to page a team or open a
ticket.

## Sign-in and roles

Without `OIDC_ISSUER`, people sign in through Atrium (client id `watchkeeper`, the secret follows from the connect
token). Atrium sends the person's Watchkeeper roles (`admin`, `responder`, `viewer`) in `roles`, and they apply at every
sign-in. A first sign-in creates the account.

## MCP

Atrium's MCP server includes Watchkeeper's tools for the person who calls them: `status`, `list_monitors`,
`list_incidents` and `get_incident` for everyone; `acknowledge_incident`, `add_incident_note` and `resolve_incident`
for responders and administrators (as themselves, once they have signed in to Watchkeeper). The role is checked again
when a tool is called. Incidents are named by their number, answers are short lines with names instead of ids, and a
user name and password in a monitor's URL are left out.

## Framing

The pages allow Atrium's origin in `frame-ancestors`, so Atrium shows Watchkeeper inside its shell.
