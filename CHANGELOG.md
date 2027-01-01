# Changelog

## Unreleased

- Secrets only for administrators: viewers and responders no longer get a heartbeat's address, a monitor's request
  headers and body, the login and query in its URL, a channel's webhook address, another person's push topic, or the
  recipients and errors in the delivery log. Alerts leave the login and query out of a URL too.
- First version: checks (HTTP, TCP, DNS, ping, heartbeat), alerts, on-call schedules and escalation, incidents with
  dependency grouping, status pages, maintenance windows, reports and SLOs, remote probes, the GitHub Pages demo and the
  Docker image.
- Atrium: manifest, sign-in, MCP tools, events, `uptime.status@1`, discovery over `inventory.services@1` and incident
  records over `incident.create@1`.
- Fewer dependencies: 69 packages in the image instead of 146. SQLite and Argon2id come from Node, and email, cookies,
  security headers, rate limits and serving files are our own code. Existing databases and passwords keep working.
- The caller's address, used for rate limits, can no longer be forged through a proxy that appends to
  `X-Forwarded-For`: proxies on private networks are believed, and `TRUST_PROXY` names others.
- MCP tools answer in short lines with names and incident numbers instead of ids, `list_incidents` searches titles,
  monitors and notes, and `list_monitors` filters by status.
- A calmer interface: the overview has one status line and lists problems first; a monitor shows one uptime figure for
  the period you pick, and its error budget as a sentence ("56 minutes over the allowed downtime").
