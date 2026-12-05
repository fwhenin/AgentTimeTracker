/**
 * Short "what is this page" intros. Each page shows its intro until the user
 * dismisses it (saved per user in settings.introsSeen); the "?" next to a
 * page's title brings it back.
 */

export type HelpPage = "dashboard" | "sessions" | "session" | "unassigned" | "projects" | "project" | "reports" | "settings";

export type HelpEntry = { title: string; body: string; points: string[] };

export const HELP: Record<HelpPage, HelpEntry> = {
  dashboard: {
    title: "Welcome to Agent Time Tracker",
    body: "It records how long you spend working with Claude Code, so you can bill or review your time. A small hook on each computer reports every session here.",
    points: [
      "Attended time: when you were at the desk. Overlapping sessions count once, and gaps longer than the idle cutoff are left out.",
      "Agent time: how long agents were working. Parallel sessions add up, so it can be more than attended time.",
      "Developer estimate: how long a developer would have needed without the agent, estimated per session by Claude. You can edit it.",
      "Tokens: what the model read and wrote, from the transcripts, with what it would cost on the API. Cache reads are usually most of it.",
      "New here? Go to Settings, create a key for your computer and run the install command it gives you.",
    ],
  },
  sessions: {
    title: "Sessions",
    body: "Every Claude Code session from all your computers, newest first.",
    points: ["Running sessions update live.", "Open one to see its timeline, change its project, or review its developer estimate."],
  },
  session: {
    title: "One session",
    body: "Everything recorded for a single Claude Code session.",
    points: [
      "The timeline shows when the agent was working and when it was waiting for you.",
      "Details shows the computer, folder and project. Change the project there.",
      "Actions lets you rename it, write a new short title, redo its developer estimate, or exclude it from reports.",
      "Tokens update after each turn. Open “By model” to see each model and subagent separately.",
      "Related links lists the pull requests, tickets and docs the session made or worked from, from any tracker. The estimate adds a note to each and hides incidental ones.",
    ],
  },
  unassigned: {
    title: "Unassigned",
    body: "Sessions that don't belong to a project yet, grouped by git repository or folder.",
    points: [
      "Assign a group once and a rule is saved, so future sessions from that repository go to the same project on any computer.",
      "Reports include unassigned time unless you turn it off there.",
    ],
  },
  projects: {
    title: "Projects and tags",
    body: "A project is the work you report on, such as one client or product. Sessions join it by git remote first, then by folder path.",
    points: [
      "Tags group projects, for example by client, so a report can cover several projects at once.",
      "Re-run matching applies the rules to sessions you already have.",
    ],
  },
  project: {
    title: "Project",
    body: "Time for one project, and the rules that pull sessions into it.",
    points: [
      "Rules match a git remote (wildcards allowed) or a folder path on one computer.",
      "Set an idle cutoff or a developer profile here if this project needs different ones than Settings.",
      "Issue links turn ticket keys like ACME-123 or #42 into links, with a URL pattern for your tracker.",
    ],
  },
  reports: {
    title: "Reports",
    body: "A dashboard for any date range: totals, charts and every session, all following the same filters.",
    points: [
      "Click a day in the chart, or a project or tag, to narrow the whole page to it. Click it again, or its × at the top, to clear it.",
      "Dates, computers, measures and the export layout live under “Dates, filters and export layout”. Save a setup you use often.",
      "CSV and PDF exports follow exactly what the page shows. The CSV has every token count in full.",
      "Turn on “Related links” under Measures to list each session's PRs, tickets and docs, in the page and in session exports.",
      "Tokens count on the day each reply was written. Turn on “API cost (est.)” under Measures for the cost column.",
      "Attended time is merged across overlapping sessions. Agent time adds up, so agent ÷ attended above 1× means agents ran in parallel.",
    ],
  },
  settings: {
    title: "Settings",
    body: "Connect your computers and choose how time is measured.",
    points: [
      "Each computer gets its own key. Create one, then run the install command on that computer.",
      "Use the update command to refresh the hook later. It keeps the saved key.",
      "Already used Claude Code before installing? The import command adds those past sessions.",
      "Estimates run either on this server with your own Anthropic API key (saved encrypted, never shown again), or on each computer through Claude Code.",
      "Token tracking is off until you turn it on under “Tokens and API cost”. It's yours alone; other users keep their own setting.",
      "With tracking on, token prices for the cost estimate are editable there too.",
    ],
  },
};

export function helpPageFor(pathname: string): HelpPage | null {
  const p = pathname.replace(/\/+$/, "") || "/";
  if (p === "/") return "dashboard";
  if (p === "/sessions") return "sessions";
  if (p.startsWith("/sessions/")) return "session";
  if (p === "/unassigned") return "unassigned";
  if (p === "/projects") return "projects";
  if (p.startsWith("/projects/")) return "project";
  if (p === "/reports") return "reports";
  if (p === "/settings") return "settings";
  return null;
}

export const HELP_PAGES = Object.keys(HELP) as HelpPage[];
