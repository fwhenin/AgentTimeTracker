"use client";

import { useEffect, useState } from "react";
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
