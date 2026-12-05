import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/auth";
import { toCsv, toPdf } from "@/lib/export";
import { UNASSIGNED, parseReportParams, reportFilter, type SP } from "@/lib/filters";
import { lookups } from "@/lib/lookups";
import { buildReport } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";
import { loadLinks } from "@/lib/session-links";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const me = await currentUser();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sp: SP = {};
  for (const k of new Set(req.nextUrl.searchParams.keys())) {
    const all = req.nextUrl.searchParams.getAll(k);
    sp[k] = all.length > 1 ? all : all[0];
  }
  const uid = me.uid;
  const settings = await getSettings(uid);
  const p = parseReportParams(sp, settings.timezone, { tokens: settings.trackTokens, showCost: settings.showCost });
  const rep = await buildReport(reportFilter(uid, p, settings.timezone), p.group);
  const links = p.measures.includes("links") && p.group === "session" ? await loadLinks(uid, rep.rows.map((r) => r.key)) : undefined;
  const name = p.day ? `agent-time_${p.day}` : `agent-time_${p.from}_${p.to}`;
  if (sp.format === "pdf") {
    const { projects, tags } = await lookups(uid);
    const parts: string[] = [];
    if (p.tags.length) parts.push(`Tags: ${tags.filter((t) => p.tags.includes(t.id)).map((t) => t.name).join(", ")}`);
    if (p.projects.length) {
      const names = projects.filter((x) => p.projects.includes(x.id)).map((x) => x.name);
      if (p.projects.includes(UNASSIGNED)) names.push("Unassigned");
      parts.push(`Projects: ${names.join(", ")}`);
    }
    if (!parts.length) parts.push(p.includeUnassigned ? "All sessions" : "All assigned sessions");
    const pdf = await toPdf(p, rep, parts.join(" · "), links);
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"` },
    });
  }
  return new NextResponse(toCsv(p, rep, links), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` },
  });
}
