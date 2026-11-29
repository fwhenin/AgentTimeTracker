import { NextResponse, type NextRequest } from "next/server";
import { currentUser } from "@/lib/auth";
import { toCsv, toPdf } from "@/lib/export";
import { parseReportParams, reportFilter, type SP } from "@/lib/filters";
import { lookups } from "@/lib/lookups";
import { buildReport } from "@/lib/metrics";
import { getSettings } from "@/lib/settings";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (!(await currentUser())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sp: SP = {};
  for (const k of new Set(req.nextUrl.searchParams.keys())) {
    const all = req.nextUrl.searchParams.getAll(k);
    sp[k] = all.length > 1 ? all : all[0];
  }
  const settings = await getSettings();
  const p = parseReportParams(sp, settings.timezone);
  const rep = await buildReport(reportFilter(p, settings.timezone), p.group);
  const name = `agent-time_${p.from}_${p.to}`;
  if (sp.format === "pdf") {
    const { projects, tags } = await lookups();
    const parts: string[] = [];
    if (p.tags.length) parts.push(`Tags: ${tags.filter((t) => p.tags.includes(t.id)).map((t) => t.name).join(", ")}`);
    if (p.projects.length) parts.push(`Projects: ${projects.filter((x) => p.projects.includes(x.id)).map((x) => x.name).join(", ")}`);
    if (!parts.length) parts.push(p.includeUnassigned ? "All sessions" : "All assigned sessions");
    const pdf = await toPdf(p, rep, parts.join(" · "));
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"` },
    });
  }
  return new NextResponse(toCsv(p, rep), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` },
  });
}
