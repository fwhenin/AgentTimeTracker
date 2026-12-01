# Agent Time Tracker

A small self-hosted app that records how long your Claude Code agents run, how long you were at the desk while they ran, and how many hours the same work would have taken a developer. It's built for monthly billing: pick a month, filter to a client's tag, and export the numbers.

- **Docker Compose**: one Next.js app and Postgres.
- **Sign-in with any OpenID Connect provider**, for example PocketID.
- **One key per computer.** Keys are created in the UI, shown once, stored hashed, and can be revoked.
- **Each user is a tenant.** Everyone who signs in gets their own computers, keys, sessions, projects, tags, rules, report presets and settings, and can't see or change anyone else's.
- **Claude Code hooks** report sessions. One Node script, no dependencies, on Windows, macOS and Linux.

## The three numbers

Raw hook events are stored, and every number is worked out from them when you look at it. If you change a setting, past months are recalculated.

| Measure | What it means |
| --- | --- |
| **Attended** | Wall-clock time with activity: prompts, tool calls, the agent working. Any gap longer than the idle cutoff (15 minutes by default, can be set per project) with no activity is removed. Overlapping sessions are **merged**, so one hour at the desk with three agents running counts as one hour. |
| **Agent time** | Time from each prompt to the agent finishing (`UserPromptSubmit` → `Stop`), minus any stretch longer than the idle cutoff with no events at all, such as a permission prompt or question left waiting overnight, or a turn that was interrupted and never got a `Stop`. (A hook can't tell waiting for approval from the approved tool running, since both end at the same event, so shorter waits count as agent work. Claude Code's tools time out well inside the cutoff. The one long silence that still counts is a subagent running from start to finish, which counts as agent time but not attended.) It is **summed** across sessions, so three agents running for an hour count as three hours. The app also shows the merged figure: how long at least one agent was running. |
| **Developer-equivalent** | An estimate of how long a developer without an agent would need for the same work. It's based on the session transcript and the git diff, comes with a task breakdown and a rationale, and you can edit it. For daily rows, a session's estimate is split across days by its agent time. |

**Parallelism** is agent time ÷ attended time. A value of 3.0× means three agent-hours for every hour you were at the desk.

## Tokens and API cost

Token tracking is **off by default** and is a per-user setting: each user turns it on for themselves under Settings, "Tokens and API cost". While it's off, the hook sends no counts, the server reads none from stored transcripts, and no token columns appear. Turning it on fills in past sessions from the transcripts already stored on the server.

Every model reply in a Claude Code transcript carries its token usage: fresh input, output, cache writes (5-minute and 1-hour) and cache reads, plus the model. The app stores one row per reply and adds them up per session, project and day, subagents included. A reply counts on the day it was written. In a long session most of the total is cache reads, which the token panels show as a bar.

- **Live:** after each turn the hook reads what was added to the transcript (and to the session's subagent transcripts) and sends just the numbers to `/api/ingest/usage`. It sends them even when transcript upload is off.
- **Earlier sessions:** when a full transcript is uploaded, the server reads its usage too. Transcripts stored before token tracking existed are read in the background, a batch every few minutes. `install.mjs --import` also sends the counts for sessions the tracker already has.
- Repeats are harmless: a reply is stored once per user (by its API message id) and only ever raised to the larger counts, so a resumed session that copies earlier history isn't counted twice.

The **API cost** is what the same tokens would cost on the Anthropic API, from a price table in Settings (list prices per million tokens, matched by model id prefix, editable). A Claude subscription is billed differently, so it's a yardstick, not a bill. Hide it in Settings, and pick it under Measures in Reports to put it in the export.

## Screens

- **Dashboard**: the month at a glance, a bar per day, and a timeline for one day. The timeline has a lane per session, plus rows for “you” and for how many agents were running at once.
- **Sessions**: a filterable list. Each session page shows its timeline, raw events, details, the transcript download, its project, and the estimate (edit it, revert it, or run it again).
- **Unassigned**: sessions that matched no project, grouped by repository or folder. Assigning a group creates a rule, so later sessions match on their own.
- **Projects**: tags, rules, an idle cutoff override, and this month's sessions.
- **Reports**: a dashboard for any date range, with totals, a day-by-day chart, hours by project and by tag, and the session list. Click a day, project or tag to narrow the whole page to it, and click again to clear it. Dates, machines, measures and the export layout (rows by project per day, day, project, or session) sit in a panel above. Setups can be saved as presets, and exports to CSV and PDF follow the current filters. Session PDFs are landscape with wrapped titles.
- **Settings**: computers and keys with the install command, where estimates run, and the time zone and cutoffs.

Light and dark themes follow the system, and you can switch them by hand. The layout works on a phone.

Every page updates live. New sessions, running timers, events, estimates and edits made on another device appear without reloading. The server pushes a small “something changed” event over Server-Sent Events (`/api/live`), and the page re-renders in place. Each user only receives events about their own data. A page doesn't refresh while you're typing in a field, and it catches up when you return to a hidden tab. The sidebar shows whether the live connection is up.

## Running it

Every merge to `main` builds a Docker image (amd64 and arm64) and pushes it to GitHub Container Registry as `ghcr.io/fwhenin/agenttimetracker:latest`, plus a `sha-<commit>` tag. Pushing a `v1.2.3` git tag also publishes `1.2.3` and `1.2`. Pull requests only type-check, test and run `next build`; the image is built on merge.

```bash
cp .env.example .env      # fill in APP_URL, SESSION_SECRET, OIDC_* (users add their own Anthropic keys in Settings; ANTHROPIC_API_KEY is an optional shared fallback)
docker compose pull && docker compose up -d
```

To update later, run `docker compose pull && docker compose up -d` again. To pin a version, set `ATT_TAG=sha-abc1234` in `.env`.

The image is public, so `docker compose pull` needs no login. If you run a private fork, its image is private too: log in once with `docker login ghcr.io` using a GitHub personal access token that has the `read:packages` scope, or make the package public under its Package settings. To build from source instead, swap `image:` for `build: .` in `docker-compose.yml`.

Database migrations run automatically on startup. Live updates are a long-lived HTTP response (`text/event-stream`) with a heartbeat every 15 seconds, so they work through Traefik, Caddy or nginx with default settings. If you've put a compression or buffering middleware in front of the app, make sure it leaves `text/event-stream` alone. Traefik's `compress` middleware already does.

### Users and existing data

Every record belongs to one user. A computer's key ties it to the user who created it, so its sessions are theirs, and they are matched only against that user's project rules. Two people working on the same repository each see only their own sessions.

When a v0.1 database is upgraded, everything already in it (computers, keys, sessions, projects, tags, presets and settings) goes to the earliest user who has signed in. If nobody has signed in yet, it waits, unowned and invisible, for the first person to sign in. Nobody after that can claim it. Use `ALLOWED_EMAILS` if only certain people should be able to sign in at all. The app listens on port 3000; put it behind your usual reverse proxy, and set `APP_URL` to the URL you open in a browser.

### PocketID (or any OIDC provider)

1. Create an OIDC client in PocketID with the callback URL `https://<APP_URL>/api/auth/callback`.
2. Put the issuer URL, client ID and secret in `.env` as `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`.
3. Optionally limit sign-in with `ALLOWED_EMAILS=you@example.com`.

The app uses the authorization code flow with PKCE. If the provider is on plain `http` inside your LAN, set `OIDC_ALLOW_HTTP=true`.

## Connecting a computer

In **Settings → Computers**, name the machine and click **Create key**. Then run the command shown on that machine. It needs Node 18+ and a recent Claude Code.

```bash
# macOS / Linux
curl -fsSL https://<APP_URL>/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --key att_…
```

```powershell
# Windows (PowerShell)
irm https://<APP_URL>/api/hook/install.mjs -OutFile $env:TEMP\att-install.mjs; node $env:TEMP\att-install.mjs --key att_…
```

The installer:

- checks the key against the server
- saves the hook and key to `~/.agent-time-tracker/`
- adds entries to your user-level `~/.claude/settings.json`, keeping the rest of the file and writing a backup first.

The hooks use the exec form (`command` + `args`), so no shell is involved, and the same entry works on all three operating systems. Tool events run with `async: true`, so they never slow Claude Code down. Session start and end, prompts and `Stop` run synchronously, because Claude Code drops async hooks that are still running when it exits, which would lose `SessionEnd` on `/exit`. Each of those makes one short request, typically under 100 ms, and queues the event if the server doesn't answer within 2.5 seconds. Use `--uninstall` to remove the hooks, and add `--purge` to delete the saved key too.

To update the hook later, run the installer with `--update` instead of `--key` (Settings shows the command too). It keeps the key already saved on that computer, and stops with a message if there is no saved key or the key was revoked:

```bash
curl -fsSL https://<APP_URL>/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --update
```

**Out-of-date warnings.** The hook sends its version with every event, and the server remembers it for each computer. When a computer used in the last 30 days runs an older hook than the server ships, or sent no version at all, a banner at the top of every page names it, and Settings shows each computer's hook version with the update command. From hook 0.2.0 on, Claude Code shows the warning too: when a session starts, the hook prints a notice with the right update command for that computer (as the hook's `systemMessage`, which Claude Code shows to you, not the model). Hooks older than 0.2.0 can't print it, so for those the web banner is the reminder.

### Importing past sessions

Sessions from before the hook was installed can be added from the transcripts Claude Code keeps in `~/.claude/projects` (Settings shows the command):

```bash
curl -fsSL https://<APP_URL>/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --import --since 2026-11-01
```

It uses the key saved on that computer and rebuilds each session's prompts, tool calls and turns from the transcript timestamps. Then it uploads the session and its transcript, matches it to a project with the usual rules, and queues an estimate. Options: `--since` and `--until` (local dates), and `--dry-run`. It is safe to run any number of times. A session the tracker already has from that computer, whether tracked live or imported earlier, is left exactly as it is. The check happens in the same database transaction that creates the session. Transcripts changed in the last 10 minutes are skipped, since they may still be in use. Waiting for a permission prompt can't be told apart from agent work in a transcript, so imported agent time can run slightly high, but a wait longer than the idle cutoff is always left out.

With one session at a time, agent time is usually under attended time, because attended time also holds the minutes between turns when you read, type and review. It passes attended time when sessions run in parallel, or when a subagent ran for longer than the idle cutoff with no other activity.

What the hook sends:

- **On each event:** the event name, time, folder, git remote, branch and HEAD, hostname, tool name, and the first 4,000 characters of each prompt.
- **On `Stop` (at most every 10 minutes) and at `SessionEnd`:** the gzipped transcript and the git diff stats since the session started.
- **On `Stop`, `SubagentStop` and `SessionEnd`:** the token counts of replies added since the last time (ids, times, models and numbers, no text). Only when you've turned token tracking on. From hook 0.3.0.

If the server can't be reached, events are queued in `~/.agent-time-tracker/spool.jsonl` and sent with the next event. Errors go to `~/.agent-time-tracker/hook.log` and never to Claude Code.

## Session titles

When a session ends, a short title is written for it (3 to 8 words, like a commit subject) to replace the first prompt. It runs wherever estimates run: on the server, or through Claude Code on the computer. It is a separate job from the developer estimate. On the session page, Actions has **Generate title** and **Estimate again** to rerun either one on its own, and **Rename** to type your own title. Typed titles are never replaced automatically.

## How sessions find their project

1. **Git repository rules** come first. Remotes are normalised, so `git@github.com:Acme/App.git` and `https://github.com/acme/app` are the same repository, on either computer. Use `*` to match a whole organisation, for example `github.com/acme-org/*`.
2. **Folder rules** are the fallback, for folders without a remote. They can apply to one machine or to any machine. Windows paths are matched case-insensitively.
3. Anything left over goes to **Unassigned**.

Assigning a session by hand always wins over the rules.

## Developer-time estimates

Choose where estimates run in **Settings**:

- **On the server:** with an Anthropic API key. Each user adds their own in Settings, and it is used only for their sessions (see below). When a session ends and its transcript has been uploaded, the server asks Claude (default model `claude-opus-5-5`, which you can change) for a structured estimate. The request turns on server-side refusal fallbacks.
- **On each computer:** no API key needed. After a session ends, the hook runs `claude -p --output-format json --json-schema … --no-session-persistence` in the background, which uses your Claude subscription. It sets an environment variable so the run doesn't trigger the hook again. Estimates that couldn't run, for example because the computer was off, are picked up the next time that computer starts a session.

**API keys per user.** Each user saves their own Anthropic API key in Settings. The server checks it with Anthropic (listing one model, which costs nothing), encrypts it with AES-256-GCM tied to that user's id, and stores it. It is never sent back to the browser: Settings shows only the last four characters, with buttons to check, replace or remove it. Estimates and titles for a user's sessions use that user's key and nobody else's.

`ANTHROPIC_API_KEY` in the environment is an optional fallback for users without a key of their own. `ANTHROPIC_SHARED_KEY_USERS` decides who may use it: `*` (everyone, the default, which is how the app worked before per-user keys), `none`, or a comma-separated list of sign-in emails. The encryption key comes from `SECRETS_KEY`, or is derived from `SESSION_SECRET` if that isn't set. Changing it makes saved keys unreadable, and users then add them again.
- **Off.**

Under “Who is the developer?” you can change who the estimate is for. Sessions that never send `SessionEnd` (a terminal closed, or a laptop asleep) are closed after 60 minutes of silence and estimated then.

## Logs

The server logs what it does: events arriving from each computer, sessions starting, ending and finding their project,
transcripts and diffs uploaded, titles and estimates (with how long they took and which model ran them), sign-ins and
API key changes, and every failed request with the reason. Each line is tagged with the user, the computer, the Claude Code
session id and a request id, so you can follow one session or one request from start to finish.

Logs never contain prompts, transcripts, file paths, email addresses or keys. Fields with names like those are dropped
before a line is written, and anything that looks like an Anthropic or machine key inside an error message is replaced
with `[redacted]`.

- **In the app:** Settings → Logs. Search by message, paste a Claude session id (or its first few characters), or filter
  by level, computer and time. Each session's page has a Logs link. The first person to sign in sees everyone's lines and
  the server's own; anyone else sees only lines about their own computers and sessions.
- **On the host:** `docker compose logs -f app` prints the same lines as JSON, one per line, ready for `jq` or a log shipper.
  For example `docker compose logs app --no-log-prefix | jq 'select((.claude_session // "") | startswith("8f3c"))'`.

| Variable | Default | |
| --- | --- | --- |
| `LOG_LEVEL` | `info` | `debug` adds every ingest request and the events in it; `warn` and `error` keep only problems. |
| `LOG_RETENTION_DAYS` | `14` | How long the Logs page keeps lines. `0` keeps none in the database. |

## Development

```bash
npm install
# Postgres 16 running locally, then:
echo 'DATABASE_URL=postgres://…' > .env.local
echo 'AUTH_DISABLED=true' >> .env.local     # skip sign-in locally
npm run dev
npm test                                     # time maths and project matching
TEST_DATABASE_URL=postgres://…/att_test npm test   # also the tenant-isolation tests (wipes that database)
node scripts/seed-demo.mjs                   # three weeks of fake sessions to look at
```

Layout:

- `src/lib/time.ts`: the time maths (turns, idle cutoff, merging, day splits).
- `src/lib/metrics.ts`: report aggregation.
- `src/lib/match.ts`: project matching.
- `src/lib/estimate.ts`: transcript condensing, the prompt, and the server estimator.
- `hook/`: the machine-side hook and installer.

## Known limits (v0.1)

- Claude Code only.
- There are no shared workspaces or admin roles: each user only sees their own data.
- The transcript format is internal to Claude Code, so it is parsed defensively. If a future version changes it, estimates may lose detail, but time tracking doesn't depend on it.
- Agent time counts a turn up to `Stop`. Background subagents that outlive the turn aren't counted separately.

## License

Copyright (C) 2026 Freddy Henin.

Agent Time Tracker is free software under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its users the source of your version.
