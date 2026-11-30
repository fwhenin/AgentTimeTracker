// Copyable install commands. Plain functions so pages, the API and the hook's
// update warning all print the same thing.

export type OsCommandSet = { unix: string; windows: string };

export function installCommands(server: string, key: string): OsCommandSet {
  return {
    unix: `curl -fsSL ${server}/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --key ${key}`,
    windows: `irm ${server}/api/hook/install.mjs -OutFile $env:TEMP\\att-install.mjs; node $env:TEMP\\att-install.mjs --key ${key}`,
  };
}

/** Hook update for a computer that already has a key: keeps config.json, refreshes the hook. */
export function updateCommands(server: string): OsCommandSet {
  return {
    unix: `curl -fsSL ${server}/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --update`,
    windows: `irm ${server}/api/hook/install.mjs -OutFile $env:TEMP\\att-install.mjs; node $env:TEMP\\att-install.mjs --update`,
  };
}

/** Past sessions from ~/.claude/projects on a computer that already has a key. Safe to re-run. */
export function importCommands(server: string, since: string): OsCommandSet {
  const range = since ? ` --since ${since}` : "";
  return {
    unix: `curl -fsSL ${server}/api/hook/install.mjs -o /tmp/att-install.mjs && node /tmp/att-install.mjs --import${range}`,
    windows: `irm ${server}/api/hook/install.mjs -OutFile $env:TEMP\\att-install.mjs; node $env:TEMP\\att-install.mjs --import${range}`,
  };
}

/** The one command for a computer, from the OS its hook reports ("win32 10.0…", "darwin …", "linux …"). */
export function commandFor(set: OsCommandSet, os: string | null | undefined) {
  return /^win/i.test(os ?? "") ? set.windows : set.unix;
}
