"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { dismissIntroAction, resetIntrosAction } from "@/app/actions";
import { HELP, helpPageFor } from "@/lib/help";

const EVENT = "att-help";

/** The intro panel for the current page. Shown until dismissed, or when "?" asks for it. */
export function PageIntro({ seen }: { seen: string[] }) {
  const pathname = usePathname();
  const page = helpPageFor(pathname);
  const seenKey = seen.join(",");
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  // what "?" or "Got it" chose on this page; null = follow first-visit rule
  const [override, setOverride] = useState<"open" | "closed" | null>(null);

  // the server's list is the truth again once it changes (e.g. "show intros again")
  useEffect(() => setHidden(new Set()), [seenKey]);
  useEffect(() => setOverride(null), [pathname]);

  const firstTime = !!page && !seen.includes(page) && !hidden.has(page);
  const open = !!page && (override === "open" || (override === null && firstTime));
  const close = () => {
    setOverride("closed");
    if (page && firstTime) {
      setHidden((s) => new Set(s).add(page));
      void dismissIntroAction(page);
    }
  };
  const latest = useRef({ open, close });
  latest.current = { open, close };

  useEffect(() => {
    const on = () => {
      if (latest.current.open) return latest.current.close();
      setOverride("open");
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  if (!page || !open) return null;
  const h = HELP[page];
  return (
    <section className="intro" aria-labelledby="intro-title">
      <div className="intro-text">
        <h2 id="intro-title">{h.title}</h2>
        <p>{h.body}</p>
        <ul>
          {h.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      </div>
      <button type="button" className="btn sm" onClick={close}>
        Got it
      </button>
    </section>
  );
}

/** The "?" next to a page title. */
export function HelpButton() {
  return (
    <button
      type="button"
      className="help-btn"
      aria-label="What is this page?"
      title="What is this page?"
      onClick={() => window.dispatchEvent(new Event(EVENT))}
    >
      ?
    </button>
  );
}

export function ResetIntrosButton() {
  const [pending, start] = useTransition();
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          await resetIntrosAction();
          setDone(true);
        })
      }
    >
      {done ? "Intros will show again" : pending ? "Resetting…" : "Show page intros again"}
    </button>
  );
}
