import { describe, expect, it } from "vitest";
import { classifyUrl, extractLinks, issueKeys, linksForPrompt, parsePatterns, parsePrefixes, resolveLink, validPattern } from "@/lib/links";

const user = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: text } });
const said = (text: string) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
const tool = (id: string, name: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, content: unknown) =>
  JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });

describe("classifying URLs from any tracker", () => {
  it.each([
    ["https://github.com/acme/web/pull/12/files", "pr", "acme/web#12", "https://github.com/acme/web/pull/12"],
    ["https://gitlab.com/acme/platform/api/-/merge_requests/7.", "pr", "acme/platform/api!7", "https://gitlab.com/acme/platform/api/-/merge_requests/7"],
    ["https://bitbucket.org/acme/web/pull-requests/3/overview", "pr", "acme/web PR 3", "https://bitbucket.org/acme/web/pull-requests/3"],
    ["https://dev.azure.com/acme/Shop/_git/web/pullrequest/88", "pr", "web PR 88", "https://dev.azure.com/acme/Shop/_git/web/pullrequest/88"],
    ["https://git.acme.dev/acme/web/pulls/5", "pr", "acme/web#5", "https://git.acme.dev/acme/web/pulls/5"],
    ["https://acme.atlassian.net/browse/ACME-123?focusedCommentId=1", "issue", "ACME-123", "https://acme.atlassian.net/browse/ACME-123"],
    ["https://acme.atlassian.net/jira/software/projects/ACME/boards/1?selectedIssue=ACME-9", "issue", "ACME-9", "https://acme.atlassian.net/browse/ACME-9"],
    ["https://linear.app/acme/issue/ENG-42/fix-login", "issue", "ENG-42", "https://linear.app/acme/issue/ENG-42"],
    ["https://github.com/acme/web/issues/41#issuecomment-1", "issue", "acme/web#41", "https://github.com/acme/web/issues/41"],
    ["https://dev.azure.com/acme/Shop/_workitems/edit/1234", "issue", "Work item 1234", "https://dev.azure.com/acme/Shop/_workitems/edit/1234"],
    ["https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Release+Plan", "doc", "Release Plan", "https://acme.atlassian.net/wiki/spaces/ENG/pages/123456/Release+Plan"],
    ["https://www.notion.so/acme/Login-redesign-0123456789abcdef0123456789abcdef", "doc", "Login redesign", undefined],
    ["https://docs.google.com/document/d/abc/edit", "doc", "Google Doc", "https://docs.google.com/document/d/abc/edit"],
  ])("%s", (raw, kind, label, url) => {
    const c = classifyUrl(raw);
    expect(c?.kind).toBe(kind);
    expect(c?.label).toBe(label);
    if (url) expect(c?.url).toBe(url);
  });

  it("drops local, placeholder, API and new-PR links", () => {
    for (const u of [
      "http://localhost:3000/x",
      "http://192.168.1.4/",
      "https://example.com/a",
      "https://api.github.com/repos/acme/web/pulls/1",
      "https://github.com/acme/web/pull/new/feature-x",
      "https://claude.ai/code/session_123",
    ])
      expect(classifyUrl(u)).toBeNull();
  });

  it("keeps any other host as a plain link and strips tracking parameters", () => {
    expect(classifyUrl("https://status.acme.io/incidents/7?utm_source=x")).toMatchObject({ kind: "other", url: "https://status.acme.io/incidents/7" });
  });
});

describe("issue keys", () => {
  it("finds keys and skips standards that look like them", () => {
    expect(issueKeys("Fix ACME-123 and OPS-7, not UTF-8, SHA-256 or ISO-8601")).toEqual(["ACME-123", "OPS-7"]);
    expect(issueKeys("feature ACME-55-login-page")).toEqual(["ACME-55"]);
  });
});

describe("finding links in a transcript", () => {
  const jsonl = [
    user("Please do ACME-123, the spec is https://acme.atlassian.net/wiki/spaces/ENG/pages/1/Login+spec"),
    tool("t1", "WebFetch", { url: "https://developer.mozilla.org/en-US/docs/Web/API/fetch" }),
    tool("t2", "Bash", { command: 'git commit -m "Fix login redirect (ACME-123, closes #41)"' }),
    tool("t3", "Bash", { command: 'gh pr create --title "Fix login redirect" --body "Fixes #41"' }),
    result("t3", "https://github.com/acme/web/pull/12\n"),
    tool("t4", "Bash", { command: "npm ls" }),
    result("t4", "see https://github.com/some/lib/pull/99 for details"),
    said("Opened https://github.com/acme/web/pull/12."),
    user("<local-command-stdout>https://internal.acme.dev/ignored</local-command-stdout>"),
  ].join("\n");
  const found = extractLinks(jsonl, { branch: "alex/ACME-123-login", remote: "github.com/acme/web" });
  const by = (ref: string) => found.find((f) => f.ref === ref);

  it("marks a PR the session opened as created, and keeps it once", () => {
    expect(by("https://github.com/acme/web/pull/12")).toMatchObject({ kind: "pr", how: "created", strong: true, seen: 2 });
  });
  it("keeps the person's links and keys, and links from commits and the branch", () => {
    expect(by("https://acme.atlassian.net/wiki/spaces/ENG/pages/1/Login+spec")).toMatchObject({ kind: "doc", how: "pasted", strong: true });
    expect(by("key:ACME-123")).toMatchObject({ url: null, label: "ACME-123", how: "pasted", strong: true });
    expect(by("num:41")).toMatchObject({ label: "#41", how: "commit" });
  });
  it("treats reference pages and links seen only in tool output as noise", () => {
    expect(by("https://developer.mozilla.org/en-US/docs/Web/API/fetch")).toMatchObject({ how: "read", strong: false });
    expect(by("https://github.com/some/lib/pull/99")).toMatchObject({ how: "output", strong: false });
  });
  it("ignores command output Claude Code pastes into the prompt", () => {
    expect(found.some((f) => f.url?.includes("internal.acme.dev"))).toBe(false);
  });
  it("lists strong links first for the summary prompt", () => {
    expect(found[0].strong).toBe(true);
    expect(found.at(-1)?.strong).toBe(false);
    const p = linksForPrompt(found);
    expect(p).toContain("- https://github.com/acme/web/pull/12 | guess: pr | created ×2 |");
    expect(p).toContain("- ACME-123 | guess: issue | pasted");
  });
  it("drops a bare key that a full link already names", () => {
    const f = extractLinks([user("ACME-5 is https://acme.atlassian.net/browse/ACME-5"), user("#3 https://github.com/acme/web/issues/3")].join("\n"), {
      remote: "github.com/acme/web",
    });
    expect(f.map((x) => x.ref).sort()).toEqual(["https://acme.atlassian.net/browse/ACME-5", "https://github.com/acme/web/issues/3"]);
  });
});

describe("issue link patterns", () => {
  const patterns = parsePatterns([
    { url: "https://acme.atlassian.net/browse/{key}", prefixes: ["ACME"] },
    { url: "https://linear.app/acme/issue/{key}", prefixes: [] },
    { url: "https://dev.azure.com/acme/Shop/_workitems/edit/{num}" },
    { url: "not a url {key}" },
  ]);
  it("validates and reads saved patterns", () => {
    expect(patterns).toHaveLength(3);
    expect(validPattern("https://x.dev/{key}")).toBe(true);
    expect(validPattern("https://x.dev/browse")).toBe(false);
    expect(parsePrefixes("acme, ops-; 9x ok")).toEqual(["ACME", "OPS", "OK"]);
  });
  it("picks the pattern for the key's prefix, then any-key patterns", () => {
    expect(resolveLink("key:ACME-1", null, patterns, null)).toBe("https://acme.atlassian.net/browse/ACME-1");
    expect(resolveLink("key:ENG-2", null, patterns, null)).toBe("https://linear.app/acme/issue/ENG-2");
  });
  it("links #42 with a number pattern, else the repository's issues on a known forge", () => {
    expect(resolveLink("num:42", null, patterns, "github.com/acme/web")).toBe("https://dev.azure.com/acme/Shop/_workitems/edit/42");
    expect(resolveLink("num:42", null, [], "github.com/acme/web")).toBe("https://github.com/acme/web/issues/42");
    expect(resolveLink("num:42", null, [], "gitlab.com/acme/platform/api")).toBe("https://gitlab.com/acme/platform/api/-/issues/42");
    expect(resolveLink("num:42", null, [], "git.acme.dev/acme/web")).toBeNull();
    expect(resolveLink("key:OPS-1", null, [], null)).toBeNull();
  });
  it("keeps a full URL as it is", () => {
    expect(resolveLink("https://x.dev/a", "https://x.dev/a", patterns, null)).toBe("https://x.dev/a");
  });
});
