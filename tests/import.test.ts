import { describe, expect, it } from "vitest";

process.env.ATT_INSTALL_NO_MAIN = "1";
// @ts-expect-error plain JS module shipped to users' machines
const { transcriptToEvents } = await import("../hook/install.mjs");

const S = "11111111-2222-3333-4444-555555555555";
const at = (min: number, sec = 0) => new Date(Date.UTC(2026, 10, 3, 14, min, sec)).toISOString();
const line = (o: Record<string, unknown>) => JSON.stringify({ sessionId: S, cwd: "/work/app", gitBranch: "main", ...o });
let n = 0;
const user = (min: number, content: unknown, extra = {}) => line({ type: "user", uuid: `u${n++}`, timestamp: at(min), message: { role: "user", content }, ...extra });
const asst = (min: number, content: unknown[], extra = {}) =>
  line({ type: "assistant", uuid: `a${n++}`, timestamp: at(min), message: { role: "assistant", model: "claude-x", content }, ...extra });

const transcript = [
  line({ type: "queue-operation", operation: "enqueue", timestamp: at(0) }),
  user(0, "Fix the login bug"),
  asst(1, [{ type: "text", text: "Looking" }, { type: "tool_use", id: "t1", name: "Read", input: {} }]),
  user(2, [{ type: "tool_result", tool_use_id: "t1", content: "..." }]),
  asst(3, [{ type: "tool_use", id: "t2", name: "Task", input: {} }]),
  asst(4, [{ type: "text", text: "sub" }], { isSidechain: true }),
  user(5, [{ type: "tool_result", tool_use_id: "t2", content: "done" }]),
  asst(6, [{ type: "text", text: "Fixed." }]),
  user(20, "<command-name>/clear</command-name>"),
  user(21, "Hello", { isMeta: true }),
  user(30, [{ type: "text", text: "Now add a test" }]),
  asst(31, [{ type: "text", text: "Added." }]),
  "not json",
].join("\n");

describe("history import: transcript to events", () => {
  it("rebuilds turns, tools and session bounds from the timestamps", () => {
    const r = transcriptToEvents(transcript.split("\n"));
    expect(r.sessionId).toBe(S);
    expect(r.cwd).toBe("/work/app");
    expect(r.branch).toBe("main");
    expect(r.events.map((e: { event: string }) => e.event)).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PostToolUse",
      "PreToolUse",
      "PostToolUse",
      "Stop",
      "UserPromptSubmit",
      "Stop",
      "SessionEnd",
    ]);
    const stop = r.events.find((e: { event: string }) => e.event === "Stop");
    expect(stop.ts).toBe(at(6)); // the first turn ends at the agent's last message, not at the next prompt
    expect(r.events.at(-1)).toMatchObject({ event: "SessionEnd", ts: at(31), reason: "imported" });
    expect(r.events[1]).toMatchObject({ prompt: "Fix the login bug" });
    expect(r.events[2]).toMatchObject({ tool_name: "Read" });
  });

  it("skips sessions without a prompt, and history already read from another transcript", () => {
    expect(transcriptToEvents([line({ type: "queue-operation", timestamp: at(0) })])).toBeNull();
    const seen = new Set<string>();
    expect(transcriptToEvents(transcript.split("\n"), { seen })).not.toBeNull();
    // a resumed session that copied the same messages adds nothing new
    expect(transcriptToEvents(transcript.split("\n"), { seen })).toBeNull();
  });
});
