import Link from "next/link";
import { BrandMark } from "@/components/icons";
import { SideNav, SidebarToggle, TabBar } from "@/components/nav";
import { LiveUpdates } from "@/components/live";
import { PageIntro } from "@/components/help";
import { getSettings } from "@/lib/settings";
import { UserMenu } from "@/components/theme";
import { currentUser } from "@/lib/auth";
import { cookies } from "next/headers";
import { sql } from "@/lib/db";
import { ensureMigrated } from "@/lib/migrate";
import { authDisabled } from "@/lib/session-token";
import { LATEST_HOOK_VERSION, hookOutdated } from "@/lib/hook-version";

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
  const { introsSeen } = await getSettings(user?.uid ?? null);
  // computers active in the last 30 days whose hook is behind (or never said its version)
  const outdated = user
    ? (
        await sql<{ id: string; name: string; hook_version: string | null }[]>`
          select id, name, hook_version from machines
          where user_id = ${user.uid} and last_seen_at > now() - interval '30 days' order by lower(name)`
      ).filter((m) => hookOutdated(m.hook_version))
    : [];
  const collapsed = (await cookies()).get("att_nav")?.value === "collapsed";
  const name = user?.name || user?.email || "Signed in";
  return (
    <div className={collapsed ? "shell nav-collapsed" : "shell"}>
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
          <UserMenu name={name} signOut={!authDisabled()} />
          <SidebarToggle collapsed={collapsed} />
        </div>
      </aside>
      <div>
        <header className="topbar">
          <Link href="/" className="brand">
            <BrandMark className="brand-mark" />
            <span className="brand-name">
              Agent Time <em>Tracker</em>
            </span>
          </Link>
          <div className="topbar-end">
            <UserMenu name={name} signOut={!authDisabled()} placement="down" />
          </div>
        </header>
        <main className="main">
          {outdated.length > 0 && <HookUpdateBanner machines={outdated} />}
          <PageIntro seen={introsSeen} />
          {children}
        </main>
      </div>
      <TabBar unassigned={n} />
    </div>
  );
}

function HookUpdateBanner({ machines }: { machines: { id: string; name: string; hook_version: string | null }[] }) {
  const names = machines.map((m) => m.name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return (
    <div className="update-banner" role="status">
      <span className="dot" aria-hidden="true" />
      <div>
        <strong>
          Update the hook on {list}.
        </strong>{" "}
        The latest is {LATEST_HOOK_VERSION}. Until then {names.length === 1 ? "it" : "they"} may miss improvements to how time is tracked.
      </div>
      <Link className="btn sm" href="/settings#update-hook">
        How to update
      </Link>
    </div>
  );
}
