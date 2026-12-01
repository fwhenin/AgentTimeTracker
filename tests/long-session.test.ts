import { describe, expect, it } from "vitest";
import { computeTimeline, total, MINUTE, HOUR, type TimelineEvent } from "@/lib/time";

process.env.ATT_INSTALL_NO_MAIN = "1";
// @ts-expect-error plain JS module shipped to users' machines
const { transcriptToEvents } = await import("../hook/install.mjs");

// Sessions left open for days: time away must never count, even inside a turn
// that has no Stop yet or a tool call that waited overnight for an answer.

const t0 = Date.UTC(2026, 9, 14, 22, 0, 0);
const m = (n: number) => t0 + n * MINUTE;
const cutoff = 15 * MINUTE;
const opts = { idleCutoffMs: cutoff, ended: true };
const mins = (ms: number) => ms / MINUTE;

describe("time away inside a turn", () => {
  it("drops an overnight permission wait from agent and attended time", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(2), type: "PreToolUse", tool: "Bash" },
        { ts: m(3), type: "PermissionRequest" },
        { ts: m(3) + 10 * HOUR, type: "PostToolUse" }, // approved next morning
        { ts: m(5) + 10 * HOUR, type: "Stop" },
      ],
      opts,
    );
    expect(mins(total(tl.active))).toBe(5);
    expect(mins(total(tl.attended))).toBe(5);
  });

  it("drops a question left unanswered overnight (no permission event)", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(4), type: "PreToolUse", tool: "AskUserQuestion" },
        { ts: m(4) + 12 * HOUR, type: "PostToolUse" },
        { ts: m(6) + 12 * HOUR, type: "Stop" },
      ],
      opts,
    );
    expect(mins(total(tl.active))).toBe(6);
    expect(mins(total(tl.attended))).toBe(6);
  });

  it("drops the hours after an interrupted turn when late events arrive", () => {
    // Esc gives no Stop. Background-task and idle notifications arrive while the person is away.
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(5), type: "PostToolUse" },
        { ts: m(6), type: "Notification", notificationType: "idle_prompt" },
        { ts: m(6) + 3 * HOUR, type: "PostToolUse" },
        { ts: m(6) + 7 * HOUR, type: "SessionStart" }, // resumed / compacted
        { ts: m(8) + 7 * HOUR, type: "UserPromptSubmit" },
        { ts: m(10) + 7 * HOUR, type: "Stop" },
      ],
      opts,
    );
    expect(mins(total(tl.active))).toBe(6 + 2);
    expect(mins(total(tl.attended))).toBe(6 + 4);
  });

  it("drops a long silence in a turn even when no wait was reported", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(2), type: "PreToolUse", tool: "Bash" },
        { ts: m(2) + 5 * HOUR, type: "PostToolUse" },
        { ts: m(3) + 5 * HOUR, type: "Stop" },
      ],
      opts,
    );
    expect(mins(total(tl.active))).toBe(3);
    expect(mins(total(tl.attended))).toBe(3);
  });

  it("keeps a long subagent run as agent time, but not as attended", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(1), type: "PreToolUse", tool: "Agent" },
        { ts: m(41), type: "SubagentStop" },
        { ts: m(42), type: "PostToolUse" },
        { ts: m(43), type: "Stop" },
      ],
      opts,
    );
    expect(mins(total(tl.active))).toBe(43);
    expect(mins(total(tl.attended))).toBe(3);
  });

  it("still drops a subagent run that waited on a permission prompt", () => {
    const tl = computeTimeline(
      [
        { ts: m(0), type: "UserPromptSubmit" },
        { ts: m(1), type: "PreToolUse", tool: "Task" },
        { ts: m(2), type: "PermissionRequest" },
        { ts: m(2) + 9 * HOUR, type: "SubagentStop" },
        { ts: m(3) + 9 * HOUR, type: "Stop" },
      ],
      opts,
    );
    expect(mins(total(tl.active))).toBe(3);
  });

  it("never counts more than the gaps under the cutoff across a week", () => {
    // 7 days: a 30-minute burst each evening, then a turn left open overnight.
    const ev: TimelineEvent[] = [{ ts: m(0), type: "SessionStart" }];
    for (let d = 0; d < 7; d++) {
      const s = m(d * 24 * 60);
      ev.push({ ts: s + 1 * MINUTE, type: "UserPromptSubmit" });
      for (let k = 2; k <= 30; k += 2) ev.push({ ts: s + k * MINUTE, type: "PostToolUse" });
      ev.push({ ts: s + 30 * MINUTE, type: "PreToolUse", tool: "Bash" }); // waits for permission all night
    }
    ev.push({ ts: m(7 * 24 * 60), type: "SessionEnd" });
    const tl = computeTimeline(ev, opts);
    expect(mins(total(tl.attended))).toBe(1 + 7 * 29);
    expect(mins(total(tl.active))).toBe(7 * 29);
  });
});

describe("imported long-running transcript", () => {
  const S = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  let n = 0;
  const at = (min: number) => new Date(m(min)).toISOString();
  const line = (o: Record<string, unknown>) => JSON.stringify({ sessionId: S, cwd: "/work/acme", gitBranch: "main", ...o });
  const user = (min: number, content: unknown, extra = {}) =>
    line({ type: "user", uuid: `u${n++}`, timestamp: at(min), message: { role: "user", content }, ...extra });
  const asst = (min: number, content: unknown[]) =>
    line({ type: "assistant", uuid: `a${n++}`, timestamp: at(min), message: { role: "assistant", model: "claude-x", content } });
  const tool = (min: number, id: string, name: string) => asst(min, [{ type: "tool_use", id, name, input: {} }]);
  const result = (min: number, id: string) => user(min, [{ type: "tool_result", tool_use_id: id, content: "ok" }]);

  const day = 24 * 60;
  const lines = [
    user(0, "Clean up the portal display"),
    tool(1, "t1", "Read"),
    result(2, "t1"),
    tool(3, "t2", "Bash"), // asks permission; approved the next morning
    result(11 * 60, "t2"),
    asst(11 * 60 + 2, [{ type: "text", text: "Done" }]),
    user(11 * 60 + 10, "Now the email colors"),
    tool(11 * 60 + 11, "t3", "AskUserQuestion"), // answered two days later
    result(2 * day + 9 * 60, "t3"),
    tool(2 * day + 9 * 60 + 1, "t4", "Edit"),
    result(2 * day + 9 * 60 + 2, "t4"),
    asst(2 * day + 9 * 60 + 3, [{ type: "text", text: "Updated" }]),
    // compaction summary arrives as a user message, days later
    user(5 * day, "This session is being continued from a previous conversation that ran out of context."),
    asst(5 * day + 1, [{ type: "text", text: "Continuing" }]),
  ];

  it("counts only the minutes someone was there", () => {
    const res = transcriptToEvents(lines);
    const ev = res.events.map((e: { ts: string; event: string; tool_name?: string | null }) => ({
      ts: Date.parse(e.ts),
      type: e.event,
      tool: e.tool_name ?? null,
    }));
    const tl = computeTimeline(ev, opts);
    // turn 1: 0→3 and 11h→11h02; turn 2: 11h10→11h11 and 2d9h→2d9h03; turn 3: 5d→5d+1
    expect(mins(total(tl.active))).toBe(3 + 2 + 1 + 3 + 1);
    expect(mins(total(tl.attended))).toBe(3 + 11 + 3 + 1);
    expect(total(tl.attended)).toBeLessThan(HOUR);
  });
});
