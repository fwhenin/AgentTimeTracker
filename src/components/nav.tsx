"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./icons";

const ITEMS = [
  { href: "/", label: "Dashboard", icon: Icon.dashboard },
  { href: "/sessions", label: "Sessions", icon: Icon.sessions },
  { href: "/unassigned", label: "Unassigned", icon: Icon.inbox, badge: true },
  { href: "/projects", label: "Projects", icon: Icon.projects },
  { href: "/reports", label: "Reports", icon: Icon.reports },
  { href: "/settings", label: "Settings", icon: Icon.settings },
];

function active(path: string, href: string) {
  return href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
}

export function SideNav({ unassigned }: { unassigned: number }) {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      {ITEMS.map((it) => (
        <Link key={it.href} href={it.href} aria-current={active(path, it.href) ? "page" : undefined}>
          <it.icon />
          {it.label}
          {it.badge && unassigned > 0 ? <span className="badge">{unassigned}</span> : null}
        </Link>
      ))}
    </nav>
  );
}

const TABS = ["/", "/sessions", "/reports", "/projects", "/settings"];

export function TabBar({ unassigned }: { unassigned: number }) {
  const path = usePathname();
  return (
    <nav className="tabbar" aria-label="Main">
      {ITEMS.filter((i) => TABS.includes(i.href)).map((it) => (
        <Link key={it.href} href={it.href} aria-current={active(path, it.href) || (it.href === "/sessions" && path === "/unassigned") ? "page" : undefined}>
          <it.icon />
          {it.label}
          {it.href === "/sessions" && unassigned > 0 ? <span className="dot" aria-label={`${unassigned} unassigned`} /> : null}
        </Link>
      ))}
    </nav>
  );
}
