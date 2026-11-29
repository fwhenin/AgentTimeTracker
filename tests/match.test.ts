import { describe, expect, it } from "vitest";
import { matchRule, normalizePath, normalizeRemote, type Rule } from "@/lib/match";

describe("normalizeRemote", () => {
  it.each([
    ["git@github.com:Stack/App.git", "github.com/stack/app"],
    ["https://fred@github.com/stack/app.git", "github.com/stack/app"],
    ["ssh://git@github.com:22/stack/app.git", "github.com/stack/app"],
    ["https://github.com/stack/app/", "github.com/stack/app"],
  ])("%s", (input, out) => expect(normalizeRemote(input)).toBe(out));
});

describe("normalizePath", () => {
  it("handles windows paths", () => expect(normalizePath("C:\\Users\\Fred\\Code\\")).toBe("c:/users/fred/code"));
});

describe("matchRule", () => {
  const rules: Rule[] = [
    { id: "r1", projectId: "stack", kind: "remote", pattern: "github.com/stack/*", machineId: null },
    { id: "r2", projectId: "app", kind: "remote", pattern: "git@github.com:stack/app.git", machineId: null },
    { id: "r3", projectId: "notes", kind: "path", pattern: "/home/fred/notes", machineId: "m1" },
    { id: "r4", projectId: "win", kind: "path", pattern: "C:\\Work\\Stack", machineId: null },
  ];
  it("prefers exact remotes over wildcards", () => {
    expect(matchRule(rules, { machineId: "m2", cwd: "/x", gitRemoteNorm: "github.com/stack/app" })?.projectId).toBe("app");
    expect(matchRule(rules, { machineId: "m2", cwd: "/x", gitRemoteNorm: "github.com/stack/api" })?.projectId).toBe("stack");
  });
  it("falls back to machine path rules", () => {
    expect(matchRule(rules, { machineId: "m1", cwd: "/home/fred/notes/2026", gitRemoteNorm: null })?.projectId).toBe("notes");
    expect(matchRule(rules, { machineId: "m2", cwd: "/home/fred/notes", gitRemoteNorm: null })).toBeNull();
    expect(matchRule(rules, { machineId: "m2", cwd: "c:\\work\\stack\\tools", gitRemoteNorm: null })?.projectId).toBe("win");
  });
  it("does not match sibling folders", () => {
    expect(matchRule(rules, { machineId: "m1", cwd: "/home/fred/notes-old", gitRemoteNorm: null })).toBeNull();
  });
});
