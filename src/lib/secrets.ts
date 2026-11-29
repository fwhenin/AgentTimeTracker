import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * Encryption for secrets stored in the database (users' API keys).
 *
 * AES-256-GCM. The key comes from SECRETS_KEY, or is derived from SESSION_SECRET when
 * that isn't set, through HKDF with a purpose label, so it is never the same bytes as
 * the cookie-signing key. Each value is bound to its owner through the GCM additional
 * data: a ciphertext copied onto another user's row will not decrypt.
 *
 * Format: v1.<iv>.<tag>.<ciphertext>, each part base64url.
 */

const VERSION = "v1";

function masterSecret(): string {
  const s = process.env.SECRETS_KEY || process.env.SESSION_SECRET;
  if (!s || s.length < 16) {
    if (process.env.NODE_ENV === "production") throw new Error("Set SECRETS_KEY (or SESSION_SECRET) to 32+ random characters to store API keys");
    return "dev-only-secrets-key-change-me";
  }
  return s;
}

function key(): Buffer {
  return Buffer.from(hkdfSync("sha256", masterSecret(), "agent-time-tracker", "att/user-secrets/v1", 32));
}

export function encryptSecret(plain: string, owner: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  c.setAAD(Buffer.from(owner));
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [VERSION, iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(stored: string, owner: string): string {
  const [v, iv, tag, ct] = stored.split(".");
  if (v !== VERSION || !iv || !tag || !ct) throw new Error("unrecognised secret format");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(owner));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}

/** What the UI may show of a key: its last four characters. */
export function keyHint(k: string) {
  return k.slice(-4);
}
