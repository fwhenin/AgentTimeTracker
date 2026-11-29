import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { LATEST_HOOK_VERSION, compareVersions, hookOutdated, hookVersionFrom } from "@/lib/hook-version";
import { commandFor, updateCommands } from "@/lib/commands";

describe("hook version", () => {
  it("matches the hook the server ships", () => {
    const src = fs.readFileSync("hook/hook.mjs", "utf8");
    expect(/const VERSION = "([^"]+)"/.exec(src)?.[1]).toBe(LATEST_HOOK_VERSION);
  });

  it("reads the header first, then the user agent older hooks send", () => {
    expect(hookVersionFrom(new Headers({ "x-att-hook-version": "0.2.0", "user-agent": "agent-time-tracker-hook/0.1.0" }))).toBe("0.2.0");
    expect(hookVersionFrom(new Headers({ "user-agent": "agent-time-tracker-hook/0.1.2" }))).toBe("0.1.2");
    expect(hookVersionFrom(new Headers({ "user-agent": "node" }))).toBeNull();
    expect(hookVersionFrom(new Headers({ "x-att-hook-version": "latest" }))).toBeNull();
  });

  it("compares numerically and treats a missing version as out of date", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
    expect(hookOutdated("0.1.2")).toBe(true);
    expect(hookOutdated(LATEST_HOOK_VERSION)).toBe(false);
    expect(hookOutdated("99.0.0")).toBe(false);
    expect(hookOutdated(null)).toBe(true);
    expect(hookOutdated("garbage")).toBe(true);
  });

  it("picks the update command for the computer's OS", () => {
    const set = updateCommands("https://t.example");
    expect(commandFor(set, "win32 10.0.26100")).toContain("irm ");
    expect(commandFor(set, "darwin 24.1.0")).toContain("curl ");
    expect(commandFor(set, null)).toContain("curl ");
  });
});
