import Link from "next/link";
import { BrandMark } from "@/components/icons";
import { SideNav, TabBar } from "@/components/nav";
import { LiveUpdates } from "@/components/live";
import { ThemeToggle } from "@/components/theme";
import { currentUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { ensureMigrated } from "@/lib/migrate";
import { authDisabled } from "@/lib/session-token";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await ensureMigrated();
  const user = await currentUser();
  const [{ n, running }] = user
    ? await sql<{ n: number; running: boolean }[]>`select
        count(*) filter (where project_id is null and excluded = false)::int as n,
        coalesce(bool_or(ended_at is null), false) as running
      from sessions where user_id = ${user.uid}`
    : [{ n: 0, running: false }];
  return (
    <div className="shell">
      <aside className="sidebar">
        <Link href="/" className="brand">
          <BrandMark className="brand-mark" />
          <span className="brand-name">
            Agent Time
            <br />
            <em>Tracker</em>
          </span>
        </Link>
        <SideNav unassigned={n} />
        <div className="sidebar-foot">
          <LiveUpdates running={running} />
          <ThemeToggle />
          <div className="who">
            <span className="truncate">{user?.name || user?.email || "Signed in"}</span>
            {!authDisabled() && (
              <form action="/api/auth/logout" method="post">
                <button className="btn ghost sm" type="submit">Sign out</button>
              </form>
            )}
          </div>
        </div>
      </aside>
      <div>
        <header className="topbar">
          <Link href="/" className="brand">
            <BrandMark className="brand-mark" />
            <span className="brand-name">Agent Time <em>Tracker</em></span>
          </Link>
          <div className="topbar-end">
            <ThemeToggle />
          </div>
        </header>
        <main className="main">{children}</main>
      </div>
      <TabBar unassigned={n} />
    </div>
  );
}
