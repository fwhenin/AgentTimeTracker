"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons";

type Mode = "system" | "light" | "dark";

function apply(mode: Mode) {
  const el = document.documentElement;
  if (mode === "system") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", mode);
}

export function ThemeToggle() {
  const [mode, setMode] = useState<Mode>("system");
  useEffect(() => {
    const m = (document.cookie.match(/(?:^|; )att_theme=(\w+)/)?.[1] as Mode) || "system";
    setMode(m);
  }, []);
  const choose = (m: Mode) => {
    setMode(m);
    apply(m);
    document.cookie = `att_theme=${m}; path=/; max-age=31536000; samesite=lax`;
  };
  const opts: { m: Mode; label: string; I: typeof Icon.sun }[] = [
    { m: "light", label: "Light", I: Icon.sun },
    { m: "system", label: "System", I: Icon.auto },
    { m: "dark", label: "Dark", I: Icon.moon },
  ];
  return (
    <div className="seg" role="group" aria-label="Theme">
      {opts.map(({ m, label, I }) => (
        <button key={m} type="button" aria-current={mode === m ? "true" : undefined} onClick={() => choose(m)} title={label}>
          <I width={15} height={15} />
          <span className="sr-only">{label}</span>
        </button>
      ))}
    </div>
  );
}

/** The signed-in person's menu: theme choice and sign out, out of the way until needed. */
export function UserMenu({ name, signOut, placement = "up" }: { name: string; signOut: boolean; placement?: "up" | "down" }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onDoc = (e: MouseEvent) => {
      if (el.open && !el.contains(e.target as Node)) el.removeAttribute("open");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") el.removeAttribute("open");
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  const initial = (name.trim()[0] || "?").toUpperCase();
  return (
    <details className={`menu user-menu ${placement}`} ref={ref}>
      <summary title={name}>
        <span className="avatar" aria-hidden="true">
          {initial}
        </span>
        <span className="user-name truncate">{name}</span>
      </summary>
      <div className="menu-panel">
        <div className="menu-title">Theme</div>
        <ThemeToggle />
        {signOut && (
          <form action="/api/auth/logout" method="post" className="menu-sep">
            <button className="menu-item" type="submit">
              Sign out
            </button>
          </form>
        )}
      </div>
    </details>
  );
}
