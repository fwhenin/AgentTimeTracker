import PDFDocument from "pdfkit";
import type { ReportParams } from "./filters";
import { fmtDayKey, ratio } from "./format";
import type { Group, Report, SessionRow } from "./metrics";
import { HOUR } from "./time";

type Col = { title: string; get: (r: Group) => string; align?: "left" | "right"; width: number };

function columns(p: ReportParams, sessions: Map<string, SessionRow>): Col[] {
  const cols: Col[] = [];
  if (p.group === "day" || p.group === "project-day") cols.push({ title: "Day", get: (r) => r.day ?? "", width: 90 });
  if (p.group === "project" || p.group === "project-day") cols.push({ title: "Project", get: (r) => (r.projectId ? r.projectName ?? "" : "Unassigned"), width: 170 });
  if (p.group === "session") {
    cols.push({ title: "Started", get: (r) => sessions.get(r.key)?.started_at.toISOString().slice(0, 16).replace("T", " ") ?? "", width: 90 });
    cols.push({ title: "Project", get: (r) => (r.projectId ? r.projectName ?? "" : "Unassigned"), width: 110 });
    cols.push({ title: "Session", get: (r) => sessions.get(r.key)?.title ?? "", width: 170 });
  }
  const m = p.measures;
  if (m.includes("attended")) cols.push({ title: "Attended h", get: (r) => (r.attendedMs / HOUR).toFixed(2), align: "right", width: 70 });
  if (m.includes("agent")) cols.push({ title: "Agent h", get: (r) => (r.agentMs / HOUR).toFixed(2), align: "right", width: 60 });
  if (m.includes("agent") && m.includes("attended")) cols.push({ title: "Parallel", get: (r) => ratio(r.agentMs, r.attendedMs), align: "right", width: 62 });
  if (m.includes("dev")) cols.push({ title: "Dev-equiv. h", get: (r) => r.devHours.toFixed(2), align: "right", width: 75 });
  cols.push({ title: "Sessions", get: (r) => String(r.sessions), align: "right", width: 62 });
  return cols;
}

function csvCell(v: string) {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(p: ReportParams, rep: Report & { sessions: SessionRow[] }) {
  const cols = columns(p, new Map(rep.sessions.map((s) => [s.id, s])));
  const lines = [cols.map((c) => csvCell(c.title)).join(",")];
  for (const r of rep.rows) lines.push(cols.map((c) => csvCell(c.get(r))).join(","));
  const tot = { ...rep.totals, key: "total", projectId: "x", projectName: "", day: "" } as Group;
  lines.push(cols.map((c, i) => csvCell(i === 0 ? "Total" : c.align === "right" ? c.get(tot) : "")).join(","));
  return lines.join("\r\n") + "\r\n";
}

export function toPdf(p: ReportParams, rep: Report & { sessions: SessionRow[] }, subtitle: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: "LETTER", margin: 48, info: { Title: "Agent time report" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  const ink = "#1d2321";
  const muted = "#7c837f";
  const rule = "#ddd7cb";
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;

  doc.fillColor(muted).font("Helvetica").fontSize(9).text("AGENT TIME REPORT", left, 48, { characterSpacing: 1 });
  doc.moveDown(0.3);
  doc.fillColor(ink).font("Times-Roman").fontSize(22).text(`${fmtDayKey(p.from, { month: "long", day: "numeric", year: "numeric" })} – ${fmtDayKey(p.to, { month: "long", day: "numeric", year: "numeric" })}`);
  doc.fillColor(muted).font("Helvetica").fontSize(9.5).text(subtitle);
  doc.moveDown(1);

  // totals band
  const t = rep.totals;
  const tiles: [string, string][] = [];
  if (p.measures.includes("attended")) tiles.push(["Attended", `${(t.attendedMs / HOUR).toFixed(2)} h`]);
  if (p.measures.includes("agent")) tiles.push(["Agent time", `${(t.agentMs / HOUR).toFixed(2)} h`]);
  if (p.measures.includes("dev")) tiles.push(["Developer-equivalent", `${t.devHours.toFixed(2)} h`]);
  tiles.push(["Parallelism", `${ratio(t.agentMs, t.attendedMs)}x`]);
  const tileW = (right - left) / tiles.length;
  const y0 = doc.y;
  tiles.forEach(([label, value], i) => {
    const x = left + i * tileW;
    doc.fillColor(muted).font("Helvetica").fontSize(8.5).text(label.toUpperCase(), x, y0, { width: tileW - 8, characterSpacing: 0.5 });
    doc.fillColor(ink).font("Times-Roman").fontSize(20).text(value, x, y0 + 13, { width: tileW - 8 });
  });
  doc.y = y0 + 48;
  doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor(rule).lineWidth(1).stroke();
  doc.moveDown(0.8);

  // table
  const cols = columns(p, new Map(rep.sessions.map((s) => [s.id, s])));
  const totalW = cols.reduce((n, c) => n + c.width, 0);
  const scale = (right - left) / totalW;
  const xs: number[] = [];
  let acc = left;
  for (const c of cols) {
    xs.push(acc);
    acc += c.width * scale;
  }
  const rowH = 17;
  const header = () => {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(8).fillColor(muted);
    cols.forEach((c, i) => doc.text(c.title.toUpperCase(), xs[i] + 2, y, { width: c.width * scale - 6, align: c.align ?? "left", lineBreak: false }));
    doc.y = y + 13;
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor("#c9c2b3").lineWidth(0.8).stroke();
    doc.y += 4;
  };
  header();
  const row = (r: Group, bold = false) => {
    if (doc.y + rowH > doc.page.height - doc.page.margins.bottom - 20) {
      doc.addPage();
      header();
    }
    const y = doc.y;
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9).fillColor(ink);
    cols.forEach((c, i) => {
      const v = c.title === "Day" && r.day ? fmtDayKey(r.day) : c.get(r);
      doc.text(v, xs[i] + 2, y + 3, { width: c.width * scale - 6, align: c.align ?? "left", lineBreak: false, ellipsis: true });
    });
    doc.y = y + rowH;
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor(rule).lineWidth(0.5).stroke();
  };
  for (const r of rep.rows) row(r);
  doc.y += 2;
  doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor(ink).lineWidth(1.2).stroke();
  const tot = { ...t, key: "total", projectId: "x", projectName: "Total", day: undefined } as Group;
  const y = doc.y + 4;
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor(ink);
  cols.forEach((c, i) => {
    const v = i === 0 ? "Total" : c.align === "right" ? c.get(tot) : "";
    doc.text(v, xs[i] + 2, y, { width: c.width * scale - 6, align: c.align ?? "left", lineBreak: false });
  });
  doc.y = y + 22;
  doc.font("Helvetica").fontSize(8).fillColor(muted);
  doc.text(
    "Attended: wall-clock time with activity, idle gaps over the cutoff removed, overlapping sessions merged. Agent time: agent working time, summed across parallel sessions. Developer-equivalent: model estimate of the hours the work would take a developer, reviewed in the app.",
    left,
    doc.y,
    { width: right - left },
  );
  doc.text(`Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · times in ${rep.timezone}`, { width: right - left });
  doc.end();
  return done;
}
