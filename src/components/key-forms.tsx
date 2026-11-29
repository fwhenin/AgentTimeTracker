"use client";

import { useActionState, useState } from "react";
import { createMachineAction, newKeyAction, type KeyState } from "@/app/actions";
import { CodeBox } from "./copy";

export function installCommands(server: string, key: string) {
  return {
    unix: `curl -fsSL ${server}/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --key ${key}`,
    windows: `irm ${server}/api/hook/install.mjs -OutFile $env:TEMP\\att-install.mjs; node $env:TEMP\\att-install.mjs --key ${key}`,
  };
}

/** Hook update for a computer that already has a key: keeps config.json, refreshes the hook. */
export function updateCommands(server: string) {
  return {
    unix: `curl -fsSL ${server}/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --update`,
    windows: `irm ${server}/api/hook/install.mjs -OutFile $env:TEMP\\att-install.mjs; node $env:TEMP\\att-install.mjs --update`,
  };
}

/** Past sessions from ~/.claude/projects on a computer that already has a key. Safe to re-run. */
export function importCommands(server: string, since: string) {
  const range = since ? ` --since ${since}` : "";
  return {
    unix: `curl -fsSL ${server}/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --import${range}`,
    windows: `irm ${server}/api/hook/install.mjs -OutFile $env:TEMP\\att-install.mjs; node $env:TEMP\\att-install.mjs --import${range}`,
  };
}

function OsCommands({ cmds, children }: { cmds: { unix: string; windows: string }; children?: React.ReactNode }) {
  const [os, setOs] = useState<"unix" | "windows">(() =>
    typeof navigator !== "undefined" && /Win/i.test(navigator.userAgent) ? "windows" : "unix",
  );
  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="seg" role="tablist" aria-label="Operating system">
        <button type="button" role="tab" aria-current={os === "unix" ? "true" : undefined} onClick={() => setOs("unix")}>
          macOS / Linux
        </button>
        <button type="button" role="tab" aria-current={os === "windows" ? "true" : undefined} onClick={() => setOs("windows")}>
          Windows (PowerShell)
        </button>
      </div>
      <CodeBox code={cmds[os]} />
      {children && (
        <p className="hint" style={{ margin: 0 }}>
          {children}
        </p>
      )}
    </div>
  );
}

export function InstallSnippet({ server, keyValue }: { server: string; keyValue: string }) {
  return (
    <OsCommands cmds={installCommands(server, keyValue)}>
      Needs Node 18 or newer on that computer. The installer saves the key, adds the hook to your user-level Claude Code settings (with a
      backup), and checks that it can reach this server.
    </OsCommands>
  );
}

export function UpdateSnippet({ server }: { server: string }) {
  return (
    <OsCommands cmds={updateCommands(server)}>
      Run this on a computer that is already set up. It downloads the latest hook and rewrites the hook entries, keeping the saved key. If
      that computer has no saved key, or the key was revoked, it stops and tells you to create a new one here.
    </OsCommands>
  );
}

export function ImportSnippet({ server }: { server: string }) {
  const [since, setSince] = useState("");
  return (
    <div className="stack" style={{ gap: 10 }}>
      <label className="field" style={{ maxWidth: 220 }}>
        <span>Only sessions since (optional)</span>
        <input type="date" value={since} onChange={(e) => setSince(e.target.value)} />
      </label>
      <OsCommands cmds={importCommands(server, since)}>
        Run this on a computer that is already set up. It reads the Claude Code sessions saved on that computer, rebuilds their timing from the
        timestamps, and adds the ones the tracker doesn’t have yet. Running it again only adds what’s new. Add --until 2026-11-30 to stop at a
        date, or --dry-run to see what it would add.
      </OsCommands>
    </div>
  );
}

function KeyResult({ state, server }: { state: KeyState; server: string }) {
  if (state.error) return <div className="callout red small">{state.error}</div>;
  if (!state.key) return null;
  return (
    <div className="callout green stack" style={{ gap: 12 }}>
      <div>
        <strong>Key for {state.machine}.</strong> Copy it now; it won’t be shown again.
      </div>
      <CodeBox code={state.key} />
      <div className="label">Install on that computer</div>
      <InstallSnippet server={server} keyValue={state.key} />
    </div>
  );
}

export function NewMachineForm({ server }: { server: string }) {
  const [state, action, pending] = useActionState(createMachineAction, {} as KeyState);
  return (
    <div className="stack">
      <form action={action} className="row" style={{ alignItems: "end" }}>
        <label className="field" style={{ flex: 1, minWidth: 200 }}>
          <span>Computer name</span>
          <input type="text" name="name" required placeholder="e.g. Desktop (Windows)" />
        </label>
        <button className="btn primary" type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create key"}
        </button>
      </form>
      <KeyResult state={state} server={server} />
    </div>
  );
}

export function RotateKeyForm({ machineId, server }: { machineId: string; server: string }) {
  const [state, action, pending] = useActionState(newKeyAction, {} as KeyState);
  return (
    <div className="stack" style={{ gap: 10 }}>
      <form action={action}>
        <input type="hidden" name="machineId" value={machineId} />
        <button className="btn sm" type="submit" disabled={pending}>
          {pending ? "Creating…" : "New key (revokes the old one)"}
        </button>
      </form>
      <KeyResult state={state} server={server} />
    </div>
  );
}
