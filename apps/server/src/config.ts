import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { backupSettings, type BackupSettings } from "./backup.js";
import { brandingInput, type BrandingDefaults } from "@watchkeeper/core";
import { trustProxy } from "./web.js";

export interface OidcConfig {
  name: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** The claim with role names; values matching admin/responder/viewer (or mapped) set the role at each sign-in. */
  roleClaim: string | null;
  roleMap: Record<string, string>;
  /** Create an account for a person who signs in the first time (with defaultRole). */
  createUsers: boolean;
  defaultRole: "admin" | "responder" | "viewer";
  /** Only these email domains, when set. */
  allowedDomains: string[];
  /** Scopes asked for (OIDC_SCOPES); the role claim may need its own, such as "roles". */
  scopes: string;
}

export interface Config {
  host: string;
  port: number;
  publicUrl: string;
  cookieSecure: boolean;
  /** Proxies believed about who is calling (TRUST_PROXY); see trustProxy in web.ts. */
  trustProxy: boolean | string;
  dataDir: string;
  database: string;
  /** Nightly copies of a SQLite database (WATCHKEEPER_BACKUP_HOUR, _KEEP, _DIR). */
  backups: BackupSettings;
  /** Signs sessions' CSRF tokens and acknowledgement links. Generated into the data directory when unset. */
  secret: string | null;
  smtpUrl?: string;
  smtpFrom?: string;
  oidc: OidcConfig | null;
  webDist: string | null;
  /** Lets the first visitor create the administrator account (on by default until there is one). */
  allowSetup: boolean;
  /** White label: BRAND_* defaults; with BRAND_LOCKED administrators cannot change them. */
  branding: BrandingDefaults;
}

const LOGO_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};
function logoFile(file: string | undefined, name: string) {
  if (!file) return undefined;
  const type = LOGO_TYPES[extname(file).toLowerCase()];
  if (!type) throw new ConfigError(`${name} must be a .png, .svg, .jpg or .webp file (it is "${file}")`);
  try {
    return `data:${type};base64,${readFileSync(file).toString("base64")}`;
  } catch {
    throw new ConfigError(`${name} is "${file}", which cannot be read`);
  }
}

/** BRAND_NAME, BRAND_TAGLINE, BRAND_ACCENT, BRAND_LOGO_FILE, BRAND_LOGO_DARK_FILE, BRAND_HIDE_POWERED_BY, BRAND_LOCKED. */
export function brandingFromEnv(env: Record<string, string | undefined>): BrandingDefaults {
  const b = {
    name: env.BRAND_NAME || undefined,
    tagline: env.BRAND_TAGLINE,
    accent: env.BRAND_ACCENT || undefined,
    logo: logoFile(env.BRAND_LOGO_FILE, "BRAND_LOGO_FILE"),
    logoDark: logoFile(env.BRAND_LOGO_DARK_FILE, "BRAND_LOGO_DARK_FILE"),
    hidePoweredBy: env.BRAND_HIDE_POWERED_BY ? bool(env.BRAND_HIDE_POWERED_BY, false) : undefined,
  };
  const check = brandingInput.partial().safeParse(b);
  if (!check.success)
    throw new ConfigError(
      `${check.error.issues
        .map(
          (i) =>
            `BRAND_${String(i.path[0])
              .replace(/[A-Z]/g, (c) => "_" + c)
              .toUpperCase()}: ${i.message}`,
        )
        .join("; ")}`,
    );
  return { ...b, locked: bool(env.BRAND_LOCKED, false) };
}

const bool = (v: string | undefined, d: boolean) =>
  v === undefined || v === "" ? d : /^(1|true|yes|on)$/i.test(v);

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const port = Number(env.PORT ?? 4300);
  const publicUrl = (env.WATCHKEEPER_URL ?? `http://localhost:${port}`).replace(/\/$/, "");
  try {
    new URL(publicUrl);
  } catch {
    throw new ConfigError(
      `WATCHKEEPER_URL must be the address people use, such as https://status.example.com (it is "${publicUrl}")`,
    );
  }
  const dataDir = env.WATCHKEEPER_DATA_DIR ?? join(process.cwd(), "data");
  let oidc: OidcConfig | null = null;
  if (env.OIDC_ISSUER) {
    if (!env.OIDC_CLIENT_ID || !env.OIDC_CLIENT_SECRET)
      throw new ConfigError("OIDC_ISSUER is set, so OIDC_CLIENT_ID and OIDC_CLIENT_SECRET are needed too");
    oidc = {
      name: env.OIDC_NAME ?? "single sign-on",
      issuer: env.OIDC_ISSUER.replace(/\/$/, ""),
      clientId: env.OIDC_CLIENT_ID,
      clientSecret: env.OIDC_CLIENT_SECRET,
      roleClaim: env.OIDC_ROLE_CLAIM ?? null,
      roleMap: Object.fromEntries(
        (env.OIDC_ROLE_MAP ?? "")
          .split(",")
          .map((p) => p.split("=").map((s) => s.trim()))
          .filter((p): p is [string, string] => p.length === 2 && !!p[0] && !!p[1]),
      ),
      createUsers: bool(env.OIDC_CREATE_USERS, true),
      defaultRole: (["admin", "responder", "viewer"].includes(env.OIDC_DEFAULT_ROLE ?? "")
        ? env.OIDC_DEFAULT_ROLE
        : "viewer") as OidcConfig["defaultRole"],
      scopes: env.OIDC_SCOPES?.trim() || "openid email profile",
      allowedDomains: (env.OIDC_ALLOWED_DOMAINS ?? "")
        .split(",")
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    };
  }
  return {
    host: env.HOST ?? "127.0.0.1",
    port,
    publicUrl,
    cookieSecure: bool(env.COOKIE_SECURE, publicUrl.startsWith("https:")),
    trustProxy: trustProxy(env.TRUST_PROXY),
    dataDir,
    database: env.DATABASE_URL ?? `sqlite:${join(dataDir, "watchkeeper.db")}`,
    backups: backupSettings(env, "WATCHKEEPER_", join(dataDir, "backups")),
    secret: env.WATCHKEEPER_SECRET ?? null,
    smtpUrl: env.SMTP_URL || undefined,
    smtpFrom: env.SMTP_FROM || undefined,
    oidc,
    webDist: env.WATCHKEEPER_WEB_DIST ?? null,
    allowSetup: bool(env.WATCHKEEPER_ALLOW_SETUP, true),
    branding: brandingFromEnv(env),
  };
}
