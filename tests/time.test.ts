import { describe, expect, it } from "vitest";
import { computeTimeline, dayKey, perDay, subtract, total, union, MINUTE } from "@/lib/time";

const t0 = Date.UTC(2026, 10, 3, 14, 0, 0); // 09:00 New York
const m = (n: number) => t0 + n * MINUTE;
const cutoff = 15 * MINUTE;

describe("interval helpers", () => {
  it("unions overlapping spans", () => {
    expect(union([[5, 10], [0, 6], [20, 30], [30, 31]])).toEqual([[0, 10], [20, 31]]);
  });
  it("subtracts spans", () => {
    expect(subtract([[0, 100]], [[10, 20], [50, 200]])).toEqual([[0, 10], [20, 50]]);
  });
});

describe("computeTimeline", () => {
  it("counts prompt to stop as active and joins small gaps as attended", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "SessionStart" },
        { ts: m(1), type: "UserPromptSubmit" },
        { ts: m(3), type: "PostToolUse" },
        { ts: m(11), type: "Stop" },
        { ts: m(20), type: "UserPromptSubmit" }, // 9 min thinking: attended
        { ts: m(25), type: "Stop" },
        { ts: m(90), type: "UserPromptSubmit" }, // 65 min lunch: not attended
        { ts: m(100), type: "Stop" },
        { ts: m(101), type: "SessionEnd" },
      ],
      { idleCutoffMs: cutoff, ended: true },
    );
    expect(total(tl.active) / MINUTE).toBe(10 + 5 + 10);
    expect(tl.attended).toEqual([[m(0), m(25)], [m(90), m(101)]]);
  });

  it("keeps a tool call shorter than the cutoff inside a turn as attended", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(1), type: "PreToolUse", tool: "Bash" },
        { ts: m(11), type: "PostToolUse" },
        { ts: m(12), type: "Stop" },
      ],
      { idleCutoffMs: cutoff, ended: true },
    );
    expect(total(tl.attended) / MINUTE).toBe(12);
    expect(total(tl.active) / MINUTE).toBe(12);
  });

  it("keeps short permission waits as agent time (they include the approved tool running)", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(2), type: "Notification", notificationType: "permission_prompt" },
        { ts: m(8), type: "PostToolUse" },
        { ts: m(10), type: "Stop" },
      ],
      { idleCutoffMs: cutoff, ended: true },
    );
    expect(total(tl.active) / MINUTE).toBe(10);
    expect(total(tl.attended) / MINUTE).toBe(10);
  });

  it("removes a permission wait longer than the idle cutoff from agent time", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(2), type: "PermissionRequest" },
        { ts: m(40), type: "PostToolUse" },
        { ts: m(42), type: "Stop" },
      ],
      { idleCutoffMs: cutoff, ended: true },
    );
    expect(total(tl.active) / MINUTE).toBe(4);
  });

  it("closes an interrupted turn at the last event before the next prompt", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(4), type: "PostToolUse" },
        { ts: m(30), type: "UserPromptSubmit" },
        { ts: m(31), type: "Stop" },
      ],
      { idleCutoffMs: cutoff, ended: true },
    );
    expect(total(tl.active) / MINUTE).toBe(5);
  });

  it("extends a live session to now", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(2), type: "PostToolUse" },
      ],
      { idleCutoffMs: cutoff, now: m(5) },
    );
    expect(total(tl.active) / MINUTE).toBe(5);
    expect(total(tl.attended) / MINUTE).toBe(5);
  });
});

describe("calendar", () => {
  it("splits at local midnight", () => {
    const start = Date.UTC(2026, 10, 4, 4, 0); // 23:00 Nov 3 in New York
    const res = perDay([[start, start + 2 * 60 * MINUTE]], "America/New_York");
    expect(Object.fromEntries(res)).toEqual({ "2026-11-03": 60 * MINUTE, "2026-11-04": 60 * MINUTE });
    expect(dayKey(start, "America/New_York")).toBe("2026-11-03");
  });
});
