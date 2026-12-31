/**
 * Sends plain-text email over SMTP. This is all we need of a mail library: one message per connection, encrypted from
 * the start (smtps://) or with STARTTLS when the server offers it (smtp://), signing in with PLAIN or LOGIN.
 */
import { randomUUID } from "node:crypto";
import { connect as connectPlain, isIP, type Socket } from "node:net";
import { hostname } from "node:os";
import { connect as connectTls } from "node:tls";
import { domainToASCII } from "node:url";

export interface Mail {
  /** "ops@example.com" or "Name <ops@example.com>". */
  from: string;
  /** One or more addresses, separated by commas. */
  to: string;
  subject: string;
  text: string;
  /** Extra headers, such as List-Unsubscribe. */
  headers?: Record<string, string>;
}

export interface MailServer {
  host: string;
  port: number;
  /** Encrypted from the start, rather than with STARTTLS. */
  secure: boolean;
  /** Never send anything unencrypted: fail where the server has no STARTTLS. */
  requireTls: boolean;
  /** Accept a certificate nobody vouches for (a mail server on the own network). */
  allowUntrusted: boolean;
  user: string;
  password: string;
}

/** Reads smtp://user:password@host:587 or smtps://…:465, with ?requireTLS=true or ?tls.rejectUnauthorized=false. */
export function mailServer(url: string): MailServer {
  const u = new URL(url);
  if (!/^smtps?:$/.test(u.protocol) || !u.hostname)
    throw new Error("A mail server's address must look like smtp://user:password@host:587 or smtps://…:465");
  const secure = u.protocol === "smtps:" || u.searchParams.get("secure") === "true";
  return {
    host: u.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: Number(u.port) || (secure ? 465 : 587),
    secure,
    requireTls: u.searchParams.get("requireTLS") === "true",
    allowUntrusted: u.searchParams.get("tls.rejectUnauthorized") === "false",
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
  };
}

export interface Address {
  name: string;
  address: string;
}

/** The addresses in a from or to line. Throws on anything that is not one, so nothing else reaches the server. */
export function addresses(line: string): Address[] {
  // Commas between quotes belong to a name.
  const parts = line.match(/(?:"(?:\\.|[^"\\])*"|[^,"])+/g) ?? [];
  const list = parts
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = /^(.*)<([^<>]*)>$/s.exec(p);
      const raw = (m ? m[2]! : p).trim();
      const at = raw.lastIndexOf("@");
      const domain =
        domainToASCII(raw.slice(at + 1)) || (raw.slice(at + 1) === "localhost" ? "localhost" : "");
      // eslint-disable-next-line no-control-regex
      if (at < 1 || !domain || /[\s<>()[\]\\,;:"\x00-\x1f\x7f]/.test(raw.slice(0, at)))
        throw new Error(`"${raw.replace(/\s+/g, " ")}" is not an email address`);
      const name = (m?.[1] ?? "")
        .trim()
        .replace(/^"(.*)"$/s, "$1")
        .replace(/\\(.)/g, "$1");
      return { name, address: `${raw.slice(0, at)}@${domain}` };
    });
  if (!list.length) throw new Error("There is no email address to send to or from");
  return list;
}

/** One line, whatever is in it: a line break would start another header. */
// eslint-disable-next-line no-control-regex
const oneLine = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, " ").trim();

/** A header's text; what is not plain ASCII as encoded words (RFC 2047), each at most 75 characters. */
function encodeText(text: string): string {
  const s = oneLine(text);
  if (/^[\x20-\x7e]*$/.test(s) && !s.includes("=?")) return s;
  const words: string[] = [];
  let part = "";
  for (const char of s) {
    if (Buffer.byteLength(part + char) > 45) {
      words.push(part);
      part = "";
    }
    part += char;
  }
  words.push(part);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w).toString("base64")}?=`).join("\r\n ");
}

const formatAddress = ({ name, address }: Address) => {
  const n = oneLine(name);
  if (!n) return address;
  const encoded = encodeText(n);
  return `${encoded === n ? `"${n.replace(/["\\]/g, "\\$&")}"` : encoded} <${address}>`;
};

/** The message as it goes over the line. */
export function formatMail(mail: Mail, now = new Date()): string {
  const from = addresses(mail.from);
  const headers = [
    `From: ${formatAddress(from[0]!)}`,
    `To: ${addresses(mail.to).map(formatAddress).join(",\r\n ")}`,
    `Subject: ${encodeText(mail.subject)}`,
    `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomUUID()}@${from[0]!.address.split("@").pop()}>`,
    ...Object.entries(mail.headers ?? {}).map(([k, v]) => {
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(k)) throw new Error(`"${k}" cannot be a header of an email`);
      return `${k}: ${oneLine(v)}`;
    }),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
  ];
  // base64 has no line that is too long or that starts with a dot, whatever the text.
  const body = Buffer.from(mail.text.replace(/\r?\n/g, "\r\n")).toString("base64");
  return `${headers.join("\r\n")}\r\n\r\n${(body.match(/.{1,76}/g) ?? []).join("\r\n")}\r\n`;
}

interface Reply {
  code: number;
  lines: string[];
}

/** One conversation with a mail server: send a line, wait for its answer. */
class Conversation {
  private buffer = "";
  private waiting?: { resolve: (r: Reply) => void; reject: (e: Error) => void };
  private replies: Reply[] = [];
  private lines: string[] = [];
  failed?: Error;

  constructor(
    public socket: Socket,
    private readonly timeoutMs: number,
  ) {
    this.listen(socket);
  }

  private listen(socket: Socket) {
    socket.setEncoding("utf8");
    socket.setTimeout(this.timeoutMs);
    socket.on("data", (d: string) => this.read(d));
    socket.on("timeout", () => this.fail(new Error("the mail server stopped answering")));
    socket.on("error", (e) => this.fail(e));
    socket.on("close", () => this.fail(new Error("the mail server closed the connection")));
  }

  private fail(e: Error) {
    this.failed ??= e;
    this.socket.destroy();
    this.waiting?.reject(this.failed);
    this.waiting = undefined;
  }

  private read(data: string) {
    this.buffer += data;
    if (this.buffer.length > 64 * 1024) return this.fail(new Error("the mail server's answer is too long"));
    let end: number;
    while ((end = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, end).replace(/\r$/, "");
      this.buffer = this.buffer.slice(end + 1);
      const m = /^(\d{3})([ -]?)(.*)$/.exec(line);
      if (!m) return this.fail(new Error("the server does not answer like a mail server"));
      this.lines.push(m[3]!);
      if (m[2] === "-") continue;
      const reply = { code: Number(m[1]), lines: this.lines };
      this.lines = [];
      const w = this.waiting;
      this.waiting = undefined;
      if (w) w.resolve(reply);
      else this.replies.push(reply);
    }
  }

  answer(): Promise<Reply> {
    const next = this.replies.shift();
    if (next) return Promise.resolve(next);
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => (this.waiting = { resolve, reject }));
  }

  /** Sends a line and gives the answer, which must be of the expected kind (2, 3). */
  async say(line: string, expect: number, what: string): Promise<Reply> {
    this.socket.write(`${line}\r\n`);
    return this.expect(expect, what);
  }

  async expect(kind: number, what: string): Promise<Reply> {
    const r = await this.answer();
    if (Math.floor(r.code / 100) !== kind)
      throw new Error(`the mail server refused ${what}: ${r.code} ${r.lines.join(" ")}`);
    return r;
  }

  /** Goes on encrypted, on the same connection. */
  async encrypt(options: { servername?: string; rejectUnauthorized: boolean }) {
    // Anything sent before the encryption could come from someone in between.
    if (this.buffer || this.lines.length || this.replies.length)
      throw new Error("the mail server sent something before the encryption started");
    const plain = this.socket;
    plain.removeAllListeners("data");
    plain.removeAllListeners("timeout");
    plain.removeAllListeners("close");
    plain.setTimeout(0);
    const socket = connectTls({ socket: plain, ...options });
    this.socket = socket;
    this.listen(socket);
    await new Promise<void>((resolve, reject) => {
      this.waiting = { resolve: () => resolve(), reject };
      socket.once("secureConnect", () => {
        this.waiting = undefined;
        resolve();
      });
    });
  }
}

/** Sends one message. Gives the addresses the server refused; rejects with a reason when it took none. */
export async function sendMail(
  server: MailServer,
  mail: Mail,
  timeoutMs = 60_000,
): Promise<{ refused: string[] }> {
  const from = addresses(mail.from)[0]!.address;
  const to = addresses(mail.to).map((a) => a.address);
  const message = formatMail(mail);
  // smtputf8 is not something every server has.
  const odd = [from, ...to].find((a) => !/^[\x21-\x7e]+$/.test(a));
  if (odd) throw new Error(`"${odd}" has letters before the @ that not every mail server takes`);

  const tls = {
    // A name to check the certificate against; an address has none to send along.
    servername: isIP(server.host) ? undefined : server.host,
    host: server.host,
    rejectUnauthorized: !server.allowUntrusted,
  };
  const talk = new Conversation(
    server.secure
      ? connectTls({ port: server.port, ...tls })
      : connectPlain({ host: server.host, port: server.port }),
    timeoutMs,
  );
  try {
    await talk.expect(2, "the connection");
    const name = /^[A-Za-z0-9.-]+$/.test(hostname()) ? hostname() : "localhost";
    const hello = async () =>
      (await talk.say(`EHLO ${name}`, 2, "the greeting")).lines.map((l) => l.toUpperCase());
    let can = await hello();
    if (!server.secure) {
      if (can.includes("STARTTLS")) {
        await talk.say("STARTTLS", 2, "to encrypt the connection");
        await talk.encrypt(tls);
        // What it said before the encryption does not count.
        can = await hello();
      } else if (server.requireTls) throw new Error("the mail server does not offer encryption (STARTTLS)");
    }
    if (server.user) {
      const methods = can.find((l) => /^AUTH[ =]/.test(l))?.split(/[ =]/) ?? [];
      const b64 = (s: string) => Buffer.from(s).toString("base64");
      if (methods.includes("LOGIN") && !methods.includes("PLAIN")) {
        await talk.say("AUTH LOGIN", 3, "signing in");
        await talk.say(b64(server.user), 3, "signing in");
        await talk.say(b64(server.password), 2, "signing in");
      } else await talk.say(`AUTH PLAIN ${b64(`\0${server.user}\0${server.password}`)}`, 2, "signing in");
    }
    await talk.say(`MAIL FROM:<${from}>`, 2, `the sender ${from}`);
    // One address that is wrong must not keep the message from the others.
    const refused: { address: string; reason: Error }[] = [];
    for (const address of to)
      await talk.say(`RCPT TO:<${address}>`, 2, `the address ${address}`).catch((reason: Error) => {
        if (talk.failed) throw reason;
        refused.push({ address, reason });
      });
    if (refused.length === to.length) throw refused[0]!.reason;
    await talk.say("DATA", 3, "the message");
    await talk.say(`${message}.`, 2, "the message");
    talk.socket.write("QUIT\r\n");
    return { refused: refused.map((r) => r.address) };
  } catch (e) {
    throw new Error(`Could not send the email: ${(e as Error).message}`, { cause: e });
  } finally {
    talk.socket.end();
  }
}
