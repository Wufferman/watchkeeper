import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSecureContext, TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addresses, formatMail, mailServer, sendMail } from "../src/mail.js";

/** A small mail server: keeps what it is told and says no to nobody@. */
function mailbox(options: { starttls?: boolean; auth?: string; password?: string; hangUp?: boolean }) {
  const seen: string[] = [];
  const server: Server = createServer((plain) => {
    const talk = (socket: Socket, secure: boolean) => {
      let data = false;
      let buffer = "";
      let login = 0;
      const say = (s: string) => socket.write(`${s}\r\n`);
      if (!secure) say("220 test ESMTP");
      socket.on("error", () => undefined);
      socket.on("data", function read(d: Buffer) {
        buffer += d.toString("utf8");
        for (let i = buffer.indexOf("\r\n"); i >= 0; i = buffer.indexOf("\r\n")) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 2);
          seen.push(`${secure ? "🔒" : ""}${line}`);
          if (data) {
            if (line !== ".") continue;
            data = false;
            say("250 taken");
          } else if (login) {
            say(login === 1 ? "334 UGFzc3dvcmQ6" : "235 welcome");
            login = login === 1 ? 2 : 0;
          } else if (line.startsWith("EHLO")) {
            if (options.hangUp) return void socket.destroy();
            say("250-test");
            if (options.starttls && !secure) say("250-STARTTLS");
            say(options.auth ? `250 AUTH ${options.auth}` : "250 8BITMIME");
          } else if (line === "STARTTLS") {
            socket.removeListener("data", read);
            say("220 go ahead");
            const s = new TLSSocket(socket, { isServer: true, secureContext: createSecureContext(cert) });
            talk(s, true);
            return;
          } else if (line.startsWith("AUTH PLAIN"))
            say(
              Buffer.from(line.slice(11), "base64").toString() === `\0ann\0${options.password}`
                ? "235 welcome"
                : "535 wrong password",
            );
          else if (line === "AUTH LOGIN") {
            login = 1;
            say("334 VXNlcm5hbWU6");
          } else if (/^RCPT TO:<nobody@/.test(line)) say("550 no such person");
          else if (line === "DATA") {
            data = true;
            say("354 go on");
          } else say("250 ok");
        }
      });
    };
    talk(plain, false);
  });
  return new Promise<{ port: number; seen: string[]; close: () => void }>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({ port: (server.address() as AddressInfo).port, seen, close: () => server.close() }),
    ),
  );
}

let cert: { key: Buffer; cert: Buffer };
const open: { close: () => void }[] = [];
beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), "mail-"));
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost"].concat([
      "-keyout",
      join(dir, "key.pem"),
      "-out",
      join(dir, "cert.pem"),
    ]),
    { stdio: "ignore" },
  );
  cert = { key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) };
});
afterAll(() => open.forEach((s) => s.close()));

const start = async (options: Parameters<typeof mailbox>[0]) => {
  const s = await mailbox(options);
  open.push(s);
  return s;
};
const mail = {
  from: "Fathom <isms@example.com>",
  to: "a@example.com, b@example.com",
  subject: "Hi",
  text: "1\n.\n2",
};

describe("mail", () => {
  it("sends a message to everyone", async () => {
    const s = await start({});
    expect(await sendMail(mailServer(`smtp://127.0.0.1:${s.port}`), mail)).toEqual({ refused: [] });
    expect(s.seen).toContain("MAIL FROM:<isms@example.com>");
    expect(s.seen).toContain("RCPT TO:<b@example.com>");
    const body = s.seen.slice(s.seen.indexOf("", s.seen.indexOf("DATA")) + 1, s.seen.lastIndexOf("."));
    expect(Buffer.from(body.join(""), "base64").toString()).toBe("1\r\n.\r\n2");
  });

  it("encrypts first and only then gives the password, when the server can", async () => {
    const s = await start({ starttls: true, auth: "LOGIN PLAIN", password: "p@ss:wörd" });
    const url = `smtp://ann:${encodeURIComponent("p@ss:wörd")}@localhost:${s.port}`;
    // Nobody vouches for this certificate.
    await expect(sendMail({ ...mailServer(url), host: "127.0.0.1" }, mail)).rejects.toThrow(/certificate/i);
    s.seen.length = 0;
    await sendMail(mailServer(`${url.replace("localhost", "127.0.0.1")}?tls.rejectUnauthorized=false`), mail);
    expect(s.seen.filter((l) => !l.startsWith("🔒"))).toEqual([expect.stringMatching(/^EHLO /), "STARTTLS"]);
    expect(s.seen.some((l) => l.startsWith("🔒AUTH PLAIN"))).toBe(true);
  });

  it("signs in with LOGIN where that is all there is, and tells a wrong password", async () => {
    const s = await start({ auth: "LOGIN" });
    await sendMail(mailServer(`smtp://ann:x@127.0.0.1:${s.port}`), mail);
    expect(s.seen).toContain(Buffer.from("ann").toString("base64"));
    const t = await start({ auth: "PLAIN", password: "right" });
    await expect(sendMail(mailServer(`smtp://ann:wrong@127.0.0.1:${t.port}`), mail)).rejects.toThrow(
      "Could not send the email: the mail server refused signing in: 535 wrong password",
    );
  });

  it("still sends to the others when one address is wrong", async () => {
    const s = await start({});
    const server = mailServer(`smtp://127.0.0.1:${s.port}`);
    expect(await sendMail(server, { ...mail, to: "nobody@example.com, a@example.com" })).toEqual({
      refused: ["nobody@example.com"],
    });
    expect(s.seen).toContain("DATA");
    await expect(sendMail(server, { ...mail, to: "nobody@example.com" })).rejects.toThrow(
      /550 no such person/,
    );
  });

  it("says why when it cannot send", async () => {
    const s = await start({ hangUp: true });
    await expect(sendMail(mailServer(`smtp://127.0.0.1:${s.port}`), mail)).rejects.toThrow(
      /closed the conn|ECONNRESET/,
    );
    const t = await start({});
    await expect(sendMail(mailServer(`smtp://127.0.0.1:${t.port}?requireTLS=true`), mail)).rejects.toThrow(
      /does not offer encryption/,
    );
  });

  it("does not let a line break or a strange address into the message", () => {
    const text = formatMail({
      ...mail,
      subject: "Hi\r\nBcc: x@evil.example",
      headers: { "X-A": "1\r\nX-B: 2" },
    });
    expect(text).toContain("Subject: Hi Bcc: x@evil.example\r\n");
    expect(text).not.toMatch(/^(Bcc|X-B):/m);
    for (const bad of ["a@example.com>\r\nDATA", "a b@example.com", "plain", "a@", "<>", ""])
      expect(() => addresses(bad), bad).toThrow();
  });

  it("writes names and subjects in any language", () => {
    expect(addresses('"Jensen, Søren" <s@example.com>, x@bücher.example')).toEqual([
      { name: "Jensen, Søren", address: "s@example.com" },
      { name: "", address: "x@xn--bcher-kva.example" },
    ]);
    const subject = "Ændret: 🔥 tjenesten er nede igen og igen og igen og igen og igen";
    const text = formatMail({ ...mail, from: '"Jensen, S." <s@example.com>', subject });
    expect(text).toContain('From: "Jensen, S." <s@example.com>\r\n');
    const words = /^Subject: ((?:.|\r\n )*)/m.exec(text)![1]!.split("\r\n ");
    expect(words.every((w) => w.length <= 75)).toBe(true);
    expect(words.map((w) => Buffer.from(w.slice(10, -2), "base64").toString()).join("")).toBe(subject);
  });
});
