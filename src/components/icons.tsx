import type { SVGProps } from "react";

const base = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round", viewBox: "0 0 24 24" } as const;

export const Icon = {
  dashboard: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M4 13h6V4H4zM14 20h6v-9h-6zM4 20h6v-3H4zM14 7h6V4h-6z" /></svg>
  ),
  sessions: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M4 6h16M4 12h10M4 18h13" /><circle cx="19" cy="12" r="1.4" /></svg>
  ),
  inbox: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M4 13l2-8h12l2 8M4 13v6h16v-6M4 13h5a3 3 0 006 0h5" /></svg>
  ),
  projects: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z" /></svg>
  ),
  reports: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5M10 13h6M10 17h6" /></svg>
  ),
  settings: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" /></svg>
  ),
  sun: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
  ),
  moon: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M21 12.8A9 9 0 1111.2 3a7 7 0 009.8 9.8z" /></svg>
  ),
  auto: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 3v18" /><path d="M12 3a9 9 0 010 18" fill="currentColor" stroke="none" /></svg>
  ),
  chevronL: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M15 18l-6-6 6-6" /></svg>
  ),
  chevronR: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M9 18l6-6-6-6" /></svg>
  ),
  download: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>
  ),
  copy: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 012-2h8" /></svg>
  ),
  plus: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M12 5v14M5 12h14" /></svg>
  ),
  machine: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
  ),
  pr: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><circle cx="6" cy="6" r="2.2" /><circle cx="6" cy="18" r="2.2" /><circle cx="18" cy="18" r="2.2" /><path d="M6 8.2v7.6M18 15.8V9a3 3 0 00-3-3h-4M13 3.5L10.5 6 13 8.5" /></svg>
  ),
  issue: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="1.6" /></svg>
  ),
  doc: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5" /></svg>
  ),
  link: (p: SVGProps<SVGSVGElement>) => (
    <svg {...base} {...p}><path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1" /><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1" /></svg>
  ),
};

export function BrandMark(props: SVGProps<SVGSVGElement>) {
  // Three overlapping bars: one attended span, two agent spans running in parallel.
  return (
    <svg viewBox="0 0 32 32" {...props} aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="var(--ink)" />
      <rect x="6" y="8" width="20" height="4" rx="2" fill="var(--attended-soft)" />
      <rect x="9" y="14.5" width="14" height="4" rx="2" fill="var(--agent)" />
      <rect x="13" y="21" width="11" height="4" rx="2" fill="var(--agent)" opacity="0.7" />
    </svg>
  );
}
