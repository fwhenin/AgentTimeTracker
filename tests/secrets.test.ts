import { afterEach, describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, keyHint } from "@/lib/secrets";
import { looksLikeAnthropicKey, sharedKeyAllowed } from "@/lib/api-keys";

const KEY = "sk-ant-api03-" + "x".repeat(40) + "WXYZ";

describe("stored secrets", () => {
  it("round-trips and never stores the key in the clear", () => {
    const ct = encryptSecret(KEY, "user-a");
    expect(ct).not.toContain(KEY);
    expect(ct).not.toContain("WXYZ");
    expect(ct.startsWith("v1.")).toBe(true);
    expect(decryptSecret(ct, "user-a")).toBe(KEY);
    expect(encryptSecret(KEY, "user-a")).not.toBe(ct); // fresh IV each time
  });

  it("won't decrypt for another user or after tampering", () => {
    const ct = encryptSecret(KEY, "user-a");
    expect(() => decryptSecret(ct, "user-b")).toThrow();
    const parts = ct.split(".");
    const body = Buffer.from(parts[3], "base64url");
    body[0] ^= 1;
    parts[3] = body.toString("base64url");
    expect(() => decryptSecret(parts.join("."), "user-a")).toThrow();
  });

  it("depends on the secrets key", () => {
    const before = process.env.SECRETS_KEY;
    process.env.SECRETS_KEY = "a".repeat(32);
    const ct = encryptSecret(KEY, "u");
    process.env.SECRETS_KEY = "b".repeat(32);
    expect(() => decryptSecret(ct, "u")).toThrow();
    process.env.SECRETS_KEY = before;
  });

  it("shows only the last four characters", () => expect(keyHint(KEY)).toBe("WXYZ"));

  it("recognises key shapes", () => {
    expect(looksLikeAnthropicKey(KEY)).toBe(true);
    expect(looksLikeAnthropicKey("sk-proj-abc")).toBe(false);
    expect(looksLikeAnthropicKey("sk-ant-short")).toBe(false);
  });
});

describe("shared fallback key", () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_SHARED_KEY_USERS = env.ANTHROPIC_SHARED_KEY_USERS;
    if (env.ANTHROPIC_SHARED_KEY_USERS === undefined) delete process.env.ANTHROPIC_SHARED_KEY_USERS;
  });

  it("follows ANTHROPIC_SHARED_KEY_USERS", () => {
    process.env.ANTHROPIC_API_KEY = "";
    expect(sharedKeyAllowed("a@x.com")).toBe(false); // no app key at all
    process.env.ANTHROPIC_API_KEY = KEY;
    delete process.env.ANTHROPIC_SHARED_KEY_USERS;
    expect(sharedKeyAllowed("a@x.com")).toBe(true); // default: everyone, as before
    process.env.ANTHROPIC_SHARED_KEY_USERS = "none";
    expect(sharedKeyAllowed("a@x.com")).toBe(false);
    process.env.ANTHROPIC_SHARED_KEY_USERS = "Owner@X.com, b@x.com";
    expect(sharedKeyAllowed("owner@x.com")).toBe(true);
    expect(sharedKeyAllowed("c@x.com")).toBe(false);
    expect(sharedKeyAllowed(null)).toBe(false);
  });
});
