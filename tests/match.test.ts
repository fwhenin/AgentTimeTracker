import { describe, expect, it } from "vitest";
import { HELP, HELP_PAGES, helpPageFor } from "@/lib/help";
import { matchRule, normalizePath, normalizeRemote, type Rule } from "@/lib/match";

describe("normalizeRemote", () => {
  it.each([
    ["git@github.com:Acme/App.git", "github.com/acme/app"],
    ["https://alex@github.com/acme/app.git", "github.com/acme/app"],
    ["ssh://git@github.com:22/acme/app.git", "github.com/acme/app"],
    ["https://github.com/acme/app/", "github.com/acme/app"],
  ])("%s", (input, out) => expect(normalizeRemote(input)).toBe(out));
});

describe("normalizePath", () => {
  it("handles windows paths", () => expect(normalizePath("C:\\Users\\Alex\\Code\\")).toBe("c:/users/alex/code"));
});

describe("matchRule", () => {
  const rules: Rule[] = [
    { id: "r1", projectId: "acme", kind: "remote", pattern: "github.com/acme/*", machineId: null },
    { id: "r2", projectId: "app", kind: "remote", pattern: "git@github.com:acme/app.git", machineId: null },
    { id: "r3", projectId: "notes", kind: "path", pattern: "/home/alex/notes", machineId: "m1" },
    { id: "r4", projectId: "win", kind: "path", pattern: "C:\\Work\\Acme", machineId: null },
  ];
  it("prefers exact remotes over wildcards", () => {
    expect(matchRule(rules, { machineId: "m2", cwd: "/x", gitRemoteNorm: "github.com/acme/app" })?.projectId).toBe("app");
    expect(matchRule(rules, { machineId: "m2", cwd: "/x", gitRemoteNorm: "github.com/acme/api" })?.projectId).toBe("acme");
  });
  it("falls back to machine path rules", () => {
    expect(matchRule(rules, { machineId: "m1", cwd: "/home/alex/notes/2026", gitRemoteNorm: null })?.projectId).toBe("notes");
    expect(matchRule(rules, { machineId: "m2", cwd: "/home/alex/notes", gitRemoteNorm: null })).toBeNull();
    expect(matchRule(rules, { machineId: "m2", cwd: "c:\\work\\acme\\tools", gitRemoteNorm: null })?.projectId).toBe("win");
  });
  it("does not match sibling folders", () => {
    expect(matchRule(rules, { machineId: "m1", cwd: "/home/alex/notes-old", gitRemoteNorm: null })).toBeNull();
  });
});


describe("page intros", () => {
  it("maps every app route to its intro", () => {
    expect(helpPageFor("/")).toBe("dashboard");
    expect(helpPageFor("/sessions")).toBe("sessions");
    expect(helpPageFor("/sessions/3f2a")).toBe("session");
    expect(helpPageFor("/projects/")).toBe("projects");
    expect(helpPageFor("/projects/abc")).toBe("project");
    expect(helpPageFor("/unassigned")).toBe("unassigned");
    expect(helpPageFor("/reports")).toBe("reports");
    expect(helpPageFor("/settings")).toBe("settings");
    expect(helpPageFor("/login")).toBeNull();
    for (const p of HELP_PAGES) expect(HELP[p].points.length).toBeGreaterThan(0);
  });
});
