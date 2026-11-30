import { describe, expect, it } from "vitest";
import { DEFAULT_PRICES, addUsage, costOf, emptyTokens, normalizeModel, parseTranscriptUsage, priceFor, type UsageRecord } from "@/lib/usage";
import { tok, usd } from "@/lib/format";

process.env.ATT_INSTALL_NO_MAIN = "1";
process.env.ATT_HOOK_NO_MAIN = "1";
// @ts-expect-error plain JS module shipped to users' machines
const hook = await import("../hook/hook.mjs");
// @ts-expect-error plain JS module shipped to users' machines
const installer = await import("../hook/install.mjs");

const at = (min: number) => new Date(Date.UTC(2026, 10, 3, 14, min)).toISOString();
const usage = (o: Record<string, unknown>) => ({ input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...o });
const asst = (min: number, id: string, u: Record<string, unknown>, extra: Record<string, unknown> = {}, model = "claude-opus-4-8") =>
  JSON.stringify({
    type: "assistant",
    uuid: `line-${id}-${min}-${Math.random()}`,
    requestId: `req_${id}`,
    timestamp: at(min),
    message: { id, role: "assistant", model, content: [{ type: "text", text: "…" }], usage: usage(u) },
    ...extra,
  });

const transcript = [
  JSON.stringify({ type: "user", timestamp: at(0), message: { role: "user", content: "Fix the login bug" } }),
  // one reply written on two lines (one per content block); the later line has the final output count
  asst(1, "msg_1", { input_tokens: 3, output_tokens: 1, cache_creation_input_tokens: 5000, cache_read_input_tokens: 12000, cache_creation: { ephemeral_5m_input_tokens: 5000, ephemeral_1h_input_tokens: 0 } }),
  asst(1, "msg_1", { input_tokens: 3, output_tokens: 420, cache_creation_input_tokens: 5000, cache_read_input_tokens: 12000, cache_creation: { ephemeral_5m_input_tokens: 5000, ephemeral_1h_input_tokens: 0 } }),
  // 1-hour cache writes, older format without the split: all goes to 5 minutes
  asst(2, "msg_2", { input_tokens: 10, output_tokens: 80, cache_creation_input_tokens: 900, cache_read_input_tokens: 17000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 900 } }),
  asst(3, "msg_3", { input_tokens: 4, output_tokens: 50, cache_creation_input_tokens: 300, cache_read_input_tokens: 18000 }),
  // an old-style subagent reply in the main file
  asst(4, "msg_4", { input_tokens: 7, output_tokens: 60 }, { isSidechain: true }, "claude-haiku-4-5-20251001"),
  // a newer-style subagent reply logged as progress
  JSON.stringify({
    type: "progress",
    timestamp: at(5),
    data: { type: "agent_progress", message: { type: "assistant", timestamp: at(5), message: { id: "msg_5", model: "claude-sonnet-5-5", usage: usage({ input_tokens: 2, output_tokens: 30 }) } } },
  }),
  // costs nothing, counts nothing
  asst(6, "msg_6", { input_tokens: 0, output_tokens: 0 }, {}, "<synthetic>"),
  JSON.stringify({ type: "assistant", timestamp: at(7), message: { id: "msg_7", model: "claude-opus-4-8", usage: usage({}) } }),
  "not json with \"usage\"",
  "",
].join("\n");

const byId = (rs: UsageRecord[]) => Object.fromEntries(rs.map((r) => [r.id, r]));

describe("transcript usage", () => {
  it("adds one record per reply, keeping the largest count of each kind", () => {
    const r = byId(parseTranscriptUsage(transcript));
    expect(Object.keys(r).sort()).toEqual(["msg_1", "msg_2", "msg_3", "msg_4", "msg_5"]);
    expect(r.msg_1).toMatchObject({ input: 3, output: 420, cache_write_5m: 5000, cache_write_1h: 0, cache_read: 12000, model: "claude-opus-4-8", subagent: false });
    expect(r.msg_2).toMatchObject({ cache_write_5m: 0, cache_write_1h: 900 });
    expect(r.msg_3).toMatchObject({ cache_write_5m: 300, cache_write_1h: 0 });
    expect(r.msg_4).toMatchObject({ subagent: true, model: "claude-haiku-4-5-20251001" });
    expect(r.msg_5).toMatchObject({ subagent: true, model: "claude-sonnet-5-5", output: 30, ts: at(5) });
  });

  it("marks every reply in a subagent file as a subagent's", () => {
    expect(parseTranscriptUsage(transcript, { subagent: true }).every((r) => r.subagent)).toBe(true);
  });

  it("reads the same counts in the hook, the installer and the server", () => {
    const sort = (rs: UsageRecord[]) => [...rs].sort((a, b) => a.id.localeCompare(b.id));
    const server = sort(parseTranscriptUsage(transcript));
    expect(sort(hook.usageFromText(transcript))).toEqual(server);
    expect(sort(installer.usageFromText(transcript))).toEqual(server);
    expect(sort(hook.usageFromText(transcript, true))).toEqual(sort(parseTranscriptUsage(transcript, { subagent: true })));
    expect(installer.usageOf.toString()).toBe(hook.usageOf.toString());
    expect(installer.usageFromText.toString()).toBe(hook.usageFromText.toString());
  });
});

describe("prices", () => {
  it("matches model ids by their longest prefix, whatever the platform spelling", () => {
    expect(normalizeModel("us.anthropic.claude-sonnet-4-5-20250929-v1:0")).toBe("claude-sonnet-4-5-20250929");
    expect(normalizeModel("claude-opus-4-8[1m]")).toBe("claude-opus-4-8");
    expect(priceFor("claude-opus-4-8", DEFAULT_PRICES)?.model).toBe("claude-opus-4-8");
    expect(priceFor("claude-opus-4-20250514", DEFAULT_PRICES)?.model).toBe("claude-opus-4");
    expect(priceFor("claude-opus-5-5", DEFAULT_PRICES)?.model).toBe("claude-opus-5-5");
    expect(priceFor("claude-opus-5", DEFAULT_PRICES)?.model).toBe("claude-opus-5");
    expect(priceFor("claude-3-5-haiku-20241022", DEFAULT_PRICES)?.input).toBe(0.8);
    expect(priceFor("gpt-5", DEFAULT_PRICES)).toBeNull();
    expect(priceFor(null, DEFAULT_PRICES)).toBeNull();
  });

  it("prices each kind of token separately and keeps unpriced tokens out of the cost", () => {
    const p = priceFor("claude-opus-4-8", DEFAULT_PRICES)!;
    // 1M of each at $5 in, $25 out, $6.25 / $10 cache writes, $0.50 cache reads
    expect(costOf({ input: 1e6, output: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6 }, p)).toBeCloseTo(46.75, 6);
    const t = emptyTokens();
    addUsage(t, { model: "claude-opus-4-8", input: 0, output: 2e6, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 }, DEFAULT_PRICES);
    addUsage(t, { model: "mystery-model", input: 100, output: 50, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0 }, DEFAULT_PRICES);
    expect(t.costUsd).toBeCloseTo(50, 6);
    expect(t.unpricedTokens).toBe(150);
    expect(t.output).toBe(2e6 + 50);
  });

  it("formats compactly", () => {
    expect(tok(820)).toBe("820");
    expect(tok(12_345)).toBe("12.3k");
    expect(tok(4_100_000)).toBe("4.1M");
    expect(tok(1_234_000_000)).toBe("1.23B");
    expect(usd(38.2)).toBe("$38.20");
    expect(usd(0.004)).toBe("<$0.01");
    expect(usd(1240.5)).toBe("$1,241");
  });
});
