"use client";

import { useEffect, useRef } from "react";

/**
 * A dropdown built on <details>: closes on Escape, on a click outside, and
 * after any form inside it is submitted.
 */
export function ActionMenu({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const close = () => el.removeAttribute("open");
    const onDoc = (e: MouseEvent) => {
      if (el.open && !el.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && el.open) {
        close();
        el.querySelector("summary")?.focus();
      }
    };
    const onSubmit = () => setTimeout(close, 0);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    el.addEventListener("submit", onSubmit);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      el.removeEventListener("submit", onSubmit);
    };
  }, []);
  return (
    <details className="menu" ref={ref}>
      <summary className="btn">
        {label} <span aria-hidden="true">▾</span>
      </summary>
      <div className="menu-panel">{children}</div>
    </details>
  );
}

/** A card that is open on wide screens (a side column) and starts collapsed on phones. */
export function SidePanel({ title, children }: { title: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (ref.current && window.matchMedia("(min-width: 961px)").matches) ref.current.open = true;
  }, []);
  return (
    <details className="card side-panel" ref={ref}>
      <summary className="card-head">
        <h2>{title}</h2>
      </summary>
      <div className="card-pad stack">{children}</div>
    </details>
  );
}

/**
 * A button that opens its contents in a modal <dialog>. Escape, the close button
 * and a click on the backdrop close it. With closeOnSubmit, submitting a form
 * inside closes it too; otherwise it stays open (e.g. to add several tags).
 */
export function Modal({
  label,
  title,
  primary,
  closeOnSubmit,
  children,
}: {
  label: string;
  title: string;
  primary?: boolean;
  closeOnSubmit?: boolean;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onClick = (e: MouseEvent) => {
      if (e.target === d) d.close(); // the backdrop
    };
    const onSubmit = () => {
      if (closeOnSubmit) setTimeout(() => d.close(), 0);
    };
    d.addEventListener("click", onClick);
    d.addEventListener("submit", onSubmit);
    return () => {
      d.removeEventListener("click", onClick);
      d.removeEventListener("submit", onSubmit);
    };
  }, [closeOnSubmit]);
  return (
    <>
      <button type="button" className={primary ? "btn primary" : "btn"} onClick={() => ref.current?.showModal()}>
        {label}
      </button>
      <dialog ref={ref} className="modal" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="btn ghost sm" aria-label="Close" onClick={() => ref.current?.close()}>
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </dialog>
    </>
  );
}
