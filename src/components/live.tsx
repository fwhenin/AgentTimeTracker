"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type Status = "connecting" | "live" | "offline";

/** True while the person is typing into a form, so a refresh doesn't fight their edit. */
function editing() {
  const el = document.activeElement;
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !["button", "submit", "checkbox", "radio", "reset"].includes(el.type);
  return false;
}

const MIN_GAP_MS = 1200;
const TICK_MS = 20_000;

/**
 * Keeps every page current. The server pushes a `change` event (Server-Sent
 * Events, /api/live) when this user's data changes, and the page re-renders in
 * place with router.refresh(). While a session is running it also refreshes on a
 * timer so its durations keep counting. Refreshes wait while the tab is hidden
 * or the person is typing in a field.
 */
export function LiveUpdates({ running }: { running: boolean }) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("connecting");
  const due = useRef(false);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef<() => void>(() => {});

  useEffect(() => {
    const run = () => {
      timer.current = null;
      if (!due.current) return;
      if (document.visibilityState !== "visible" || editing()) return; // picked up on focusout / visibilitychange
      due.current = false;
      last.current = Date.now();
      router.refresh();
    };
    const request = () => {
      due.current = true;
      if (timer.current) return;
      const wait = Math.max(0, last.current + MIN_GAP_MS - Date.now());
      timer.current = setTimeout(run, wait);
    };
    const resume = () => {
      if (due.current) setTimeout(() => request(), 50);
    };

    let es: EventSource | null = null;
    let closedByUs = false;
    const open = () => {
      es = new EventSource("/api/live");
      es.addEventListener("ready", () => setStatus("live"));
      es.addEventListener("change", request);
      es.onerror = () => {
        if (closedByUs) return;
        setStatus(es?.readyState === EventSource.CLOSED ? "offline" : "connecting");
        // a permanently closed stream (e.g. signed out, 401) is retried slowly
        if (es?.readyState === EventSource.CLOSED) setTimeout(() => !closedByUs && open(), 30_000);
      };
    };
    open();

    const onVisible = () => {
      if (document.visibilityState === "visible") {
        // catch up on anything missed while hidden (or while the stream was down)
        due.current = true;
        resume();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("focusout", resume);
    requestRef.current = request;

    return () => {
      closedByUs = true;
      es?.close();
      if (timer.current) clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("focusout", resume);
    };
  }, [router]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => requestRef.current(), TICK_MS);
    return () => clearInterval(id);
  }, [running]);

  const label = status === "live" ? "Live" : status === "connecting" ? "Connecting…" : "Offline";
  return (
    <span className={`live-status ${status}`} role="status" title={status === "live" ? "Updates appear as they happen" : "Reconnecting to live updates"}>
      {label}
    </span>
  );
}
