import { lookup } from "node:dns/promises";
import net from "node:net";
import type { Transporter } from "nodemailer";
import type { Message, Notifier, Recipient } from "@watchkeeper/core";
import { USER_AGENT } from "./checks.js";

export interface NotifierOptions {
  smtpUrl?: string;
  smtpFrom?: string;
  appName: () => string;
  /** Sends through Atrium's notifications (notify@1), when connected. */
  atrium?: (msg: Message) => Promise<void>;
  fetch?: typeof fetch;
}

const ICON: Record<string, string> = {
  down: "🔴",
  escalated: "🔴",
  up: "🟢",
  resolved: "🟢",
  acknowledged: "🟡",
  certificate: "🔐",
  test: "🧪",
  update: "📣",
  confirm: "✉️",
};

const blocked = new net.BlockList();
for (const [a, p] of [
  ["10.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["0.0.0.0", 8],
] as const)
  blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["::", 128],
] as const)
  blocked.addSubnet(a, p, "ipv6");

/**
 * Webhooks that anyone can register (status page subscribers) may only go to public addresses, so a visitor cannot
 * make Watchkeeper call into its own network.
 */
export async function assertPublicUrl(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("A subscriber webhook must use https://");
  const addrs = await lookup(u.hostname, { all: true });
  if (addrs.some((a) => blocked.check(a.address, a.family === 6 ? "ipv6" : "ipv4")))
    throw new Error("A subscriber webhook must point to a public address");
}

export function createNotifier(o: NotifierOptions): Notifier {
  const f = o.fetch ?? fetch;
  let mail: Transporter | null = null;

  const post = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await f(url, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": USER_AGENT, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!res.ok)
      throw new Error(
        `${new URL(url).host} answered ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`,
      );
  };

  const email = async (
    to: string,
    msg: Message,
    extra: { ackUrl?: string; unsubscribeUrl?: string } = {},
  ) => {
    if (!o.smtpUrl) throw new Error("Email is not set up: set SMTP_URL (and SMTP_FROM)");
    // Loaded on the first mail: most installs never send one.
    mail ??= (await import("nodemailer")).default.createTransport(o.smtpUrl);
    const lines = [
      msg.text,
      "",
      msg.url ? `Open: ${msg.url}` : "",
      extra.ackUrl ? `Acknowledge: ${extra.ackUrl}` : "",
      extra.unsubscribeUrl ? `\nUnsubscribe: ${extra.unsubscribeUrl}` : "",
    ].filter((l, i) => l || i === 1);
    await mail.sendMail({
      from: o.smtpFrom ?? `${o.appName()} <watchkeeper@localhost>`,
      to,
      subject: `${ICON[msg.kind] ?? ""} ${msg.subject}`.trim(),
      text: lines.join("\n"),
      headers: extra.unsubscribeUrl ? { "List-Unsubscribe": `<${extra.unsubscribeUrl}>` } : undefined,
    });
  };

  const ntfy = async (topicUrl: string, msg: Message, ackUrl?: string) => {
    const actions = [msg.url ? `view, Open, ${msg.url}` : "", ackUrl ? `view, Acknowledge, ${ackUrl}` : ""]
      .filter(Boolean)
      .join("; ");
    const priority =
      msg.kind === "down" || msg.kind === "escalated" ? (msg.severity === "critical" ? "5" : "4") : "3";
    const res = await f(topicUrl, {
      method: "POST",
      headers: {
        "user-agent": USER_AGENT,
        // Headers are ASCII; ntfy reads other text in this encoded form (RFC 2047).
        title: /^[\x20-\x7e]*$/.test(msg.subject)
          ? msg.subject
          : `=?UTF-8?B?${Buffer.from(msg.subject).toString("base64")}?=`,
        priority,
        tags:
          msg.kind === "down" || msg.kind === "escalated"
            ? "rotating_light"
            : msg.kind === "resolved" || msg.kind === "up"
              ? "white_check_mark"
              : "information_source",
        ...(msg.url ? { click: msg.url } : {}),
        ...(actions ? { actions } : {}),
      },
      body: msg.text,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
  };

  const plain = (msg: Message) =>
    `${ICON[msg.kind] ?? ""} *${msg.subject}*\n${msg.text}${msg.url ? `\n${msg.url}` : ""}`;

  return {
    async send(to: Recipient, msg: Message) {
      if (to.kind === "user") {
        const sent: string[] = [];
        if (to.user.notify.ntfyTopic) {
          await ntfy(to.user.notify.ntfyTopic, msg, to.ackUrl);
          sent.push("ntfy");
        }
        if (to.user.notify.email) {
          await email(to.user.email, msg, { ackUrl: to.ackUrl });
          sent.push("email");
        }
        if (!sent.length)
          throw new Error(`${to.user.name} has no way to be told; set email or ntfy on their profile`);
        return;
      }
      if (to.kind === "subscriber") {
        if (to.subscriber.kind === "email")
          return email(to.subscriber.target, msg, { unsubscribeUrl: to.unsubscribeUrl });
        await assertPublicUrl(to.subscriber.target);
        return post(to.subscriber.target, {
          page: to.page.title,
          incident: msg.incident
            ? {
                id: msg.incident.id,
                title: msg.incident.title,
                status: msg.incident.status,
                updates: msg.incident.updates,
              }
            : null,
          message: msg.text,
          url: msg.url,
        });
      }
      const c = to.channel;
      switch (c.type) {
        case "email":
          return email(c.target, msg);
        case "ntfy":
          return ntfy(c.target, msg);
        case "slack":
          return post(c.target, {
            text: plain(msg),
            blocks: [
              { type: "section", text: { type: "mrkdwn", text: plain(msg) } },
              ...(msg.url
                ? [
                    {
                      type: "actions",
                      elements: [
                        {
                          type: "button",
                          text: { type: "plain_text", text: "Open in Watchkeeper" },
                          url: msg.url,
                        },
                      ],
                    },
                  ]
                : []),
            ],
          });
        case "discord":
          return post(c.target, {
            username: o.appName(),
            embeds: [
              {
                title: `${ICON[msg.kind] ?? ""} ${msg.subject}`.slice(0, 256),
                description: msg.text.slice(0, 4000),
                url: msg.url,
                color:
                  msg.kind === "down" || msg.kind === "escalated"
                    ? 0xc92a2a
                    : msg.kind === "up" || msg.kind === "resolved"
                      ? 0x2b8a3e
                      : 0xe67700,
              },
            ],
          });
        case "teams":
          // Teams Workflows ("When a Teams webhook request is received") take an Adaptive Card.
          return post(c.target, {
            type: "message",
            attachments: [
              {
                contentType: "application/vnd.microsoft.card.adaptive",
                content: {
                  $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
                  type: "AdaptiveCard",
                  version: "1.4",
                  body: [
                    {
                      type: "TextBlock",
                      text: `${ICON[msg.kind] ?? ""} ${msg.subject}`,
                      weight: "Bolder",
                      size: "Medium",
                      wrap: true,
                    },
                    { type: "TextBlock", text: msg.text, wrap: true },
                  ],
                  actions: msg.url
                    ? [{ type: "Action.OpenUrl", title: "Open in Watchkeeper", url: msg.url }]
                    : [],
                },
              },
            ],
          });
        case "webhook":
          return post(c.target, {
            kind: msg.kind,
            subject: msg.subject,
            text: msg.text,
            severity: msg.severity,
            url: msg.url ?? null,
            incident: msg.incident
              ? {
                  id: msg.incident.id,
                  number: msg.incident.number,
                  title: msg.incident.title,
                  status: msg.incident.status,
                  severity: msg.incident.severity,
                  openedAt: msg.incident.openedAt,
                }
              : null,
            monitor: msg.monitor
              ? { id: msg.monitor.id, name: msg.monitor.name, target: msg.monitor.target }
              : null,
          });
        case "atrium":
          if (!o.atrium)
            throw new Error(
              "Watchkeeper is not connected to Atrium (set ATRIUM_URL and ATRIUM_CONNECT_TOKEN)",
            );
          return o.atrium(msg);
      }
    },
  };
}
