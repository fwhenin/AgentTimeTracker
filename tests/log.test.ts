import { afterEach, describe, expect, it } from "vitest";
import { buildEntry, errorInfo, log, minLevel, redactText, scrub, setDbSink, withLogContext, addLogContext, type LogEntry } from "@/lib/log";

afterEach(() => {
  delete process.env.LOG_LEVEL;
  setDbSink(null);
});

describe("log privacy", () => {
  it("drops fields that could hold content or credentials", () => {
    expect(
      scrub({ prompt: "hi", apiKey: "x", authorization: "Bearer y", email: "a@b.c", cwd: "/home/a", transcript: "…", count: 2, transcript_bytes: 10, input_tokens: 5 }),
    ).toEqual({ count: 2, transcript_bytes: 10, input_tokens: 5 });
  });
  it("redacts keys that turn up inside text, and cuts long strings", () => {
    expect(redactText("failed with sk-ant-api03-abcDEF_123 and att_abcdefghijk")).toBe("failed with [redacted] and [redacted]");
    expect((scrub("x".repeat(1000)) as string).length).toBeLessThan(310);
  });
  it("reports errors by name, message and a few frames", () => {
    const e = Object.assign(new Error("bad key sk-ant-xxxxxxxxxxxxxxxxxxxxxxxx"), { status: 401 });
    const info = errorInfo(e);
    expect(info).toMatchObject({ name: "Error", message: "bad key [redacted]", status: 401 });
    expect((info.stack as string[]).length).toBeLessThanOrEqual(5);
  });
});

describe("log context and level", () => {
  it("defaults to info and honours LOG_LEVEL", () => {
    expect(minLevel()).toBe("info");
    process.env.LOG_LEVEL = "DEBUG";
    expect(minLevel()).toBe("debug");
    process.env.LOG_LEVEL = "nonsense";
    expect(minLevel()).toBe("info");
  });
  it("tags lines with the request's user, computer and Claude session", async () => {
    const seen: LogEntry[] = [];
    setDbSink((e) => seen.push(e));
    await withLogContext({ requestId: "r1", userId: "u1", machineId: "m1", machineName: "Laptop" }, async () => {
      addLogContext({ claudeSession: "c-123" });
      await Promise.resolve();
      log.info("hello", { n: 1 });
      log.debug("hidden at info level");
      log.info("other session", { claudeSession: "c-999" });
    });
    log.warn("outside");
    expect(seen.map((e) => e.msg)).toEqual(["hello", "other session", "outside"]);
    expect(seen[0]).toMatchObject({ level: "info", user_id: "u1", machine: "Laptop", claude_session: "c-123", request_id: "r1", data: { n: 1 } });
    expect(seen[1].claude_session).toBe("c-999");
    expect(seen[2].user_id).toBeUndefined();
  });
  it("builds a compact JSON line", () => {
    const e = buildEntry("info", "x", undefined, {});
    expect(Object.keys(e)).toEqual(["ts", "level", "msg"]);
  });
});
