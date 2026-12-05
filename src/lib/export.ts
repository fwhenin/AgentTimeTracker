import PDFDocument from "pdfkit";
import type { ReportParams } from "./filters";
import { fmtDate, fmtDayKey, fmtTime, ratio, tok, usd } from "./format";
import { cacheWrite, tokensAll } from "./usage";
import type { Group, Report, SessionRow } from "./metrics";
import { HOUR } from "./time";
import { linkText, type SessionLink } from "./session-links";

/**
 * A report column. `wrap` columns share the space left over after the others are
 * sized to fit their longest value, and their text wraps onto more lines.
 */
type Col = { title: string; get: (r: Group) => string; align?: "left" | "right"; wrap?: number; maxW?: number };

function columns(p: ReportParams, sessions: Map<string, SessionRow>, tz: string, target: "csv" | "pdf", links?: Map<string, SessionLink[]>): Col[] {
  const cols: Col[] = [];
  const project = (r: Group) => (r.projectId ? (r.projectName ?? "") : "Unassigned");
  if (p.group === "day" || p.group === "project-day") cols.push({ title: "Day", get: (r) => r.day ?? "" });
  if (p.group === "project" || p.group === "project-day") cols.push({ title: "Project", get: project, wrap: 1 });
  if (p.group === "session") {
    cols.push({
      title: "Started",
      get: (r) => {
        const s = sessions.get(r.key);
        return s ? `${fmtDate(s.started_at, tz, { month: "short", day: "numeric" })}, ${fmtTime(s.started_at, tz)}` : "";
      },
    });
    cols.push({ title: "Project", get: project, wrap: 1, maxW: 150 });
    cols.push({ title: "Session", get: (r) => sessions.get(r.key)?.title || "Untitled session", wrap: 3 });
  }
  const m = p.measures;
  if (m.includes("attended")) cols.push({ title: "Attended h", get: (r) => (r.attendedMs / HOUR).toFixed(2), align: "right" });
  if (m.includes("agent")) cols.push({ title: "Agent h", get: (r) => (r.agentMs / HOUR).toFixed(2), align: "right" });
  if (m.includes("agent") && m.includes("attended"))
    cols.push({ title: "Agent ÷ att.", get: (r) => `${ratio(r.agentMs, r.attendedMs)}×`, align: "right" });
  if (m.includes("dev")) cols.push({ title: "Dev-equiv. h", get: (r) => r.devHours.toFixed(2), align: "right" });
  if (m.includes("tokens")) {
    // the spreadsheet gets every count; the PDF a compact total
    if (target === "csv")
      cols.push(
        { title: "Input tokens", get: (r) => String(r.tokens.input), align: "right" },
        { title: "Output tokens", get: (r) => String(r.tokens.output), align: "right" },
        { title: "Cache write tokens", get: (r) => String(cacheWrite(r.tokens)), align: "right" },
        { title: "Cache read tokens", get: (r) => String(r.tokens.cacheRead), align: "right" },
      );
    else
      cols.push(
        { title: "Tokens", get: (r) => tok(tokensAll(r.tokens)), align: "right" },
        { title: "Output", get: (r) => tok(r.tokens.output), align: "right" },
      );
  }
  if (m.includes("cost"))
    cols.push({ title: target === "csv" ? "API cost USD (est.)" : "API cost", get: (r) => (target === "csv" ? r.tokens.costUsd.toFixed(2) : usd(r.tokens.costUsd)), align: "right" });
  // links belong to sessions, so only session rows carry them
  if (m.includes("links") && p.group === "session" && links)
    cols.push({
      title: "Related links",
      get: (r) =>
        (links.get(r.key) ?? [])
          .map((l) => (target === "csv" ? linkText(l) : l.title ? `${l.label}: ${l.title}` : l.label))
          .join(target === "csv" ? "\n" : ", "),
      wrap: 3,
    });
  // one row per session, so a count column would be all 1s
  if (p.group !== "session") cols.push({ title: "Sessions", get: (r) => String(r.sessions), align: "right" });
  return cols;
}

function csvCell(v: string) {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function toCsv(p: ReportParams, rep: Report & { sessions: SessionRow[] }, links?: Map<string, SessionLink[]>) {
  const cols = columns(p, new Map(rep.sessions.map((s) => [s.id, s])), rep.timezone, "csv", links);
  const lines = [cols.map((c) => csvCell(c.title)).join(",")];
  for (const r of rep.rows) lines.push(cols.map((c) => csvCell(c.get(r))).join(","));
  const tot = { ...rep.totals, key: "total", projectId: "x", projectName: "", day: "" } as Group;
  const totalSessions = (c: Col) => (c.title === "Sessions" ? String(rep.totals.sessions) : c.get(tot));
  lines.push(cols.map((c, i) => csvCell(i === 0 ? "Total" : c.align === "right" ? totalSessions(c) : "")).join(","));
  return lines.join("\r\n") + "\r\n";
}

export const PARALLEL_NOTE =
  "Agent ÷ attended: agent hours for each hour you were at the desk. Under 1× means the agents worked for part of that time and you spent the rest reading, typing or reviewing; agent time only passes attended time when sessions run in parallel.";

export const TOKENS_NOTE =
  "Tokens: what the model read (fresh input, cache writes and cache reads) and wrote, summed over every reply, subagents included, on the day each reply was written. API cost: what those tokens would cost at the API prices set in the app; a Claude subscription is billed differently.";

export function toPdf(p: ReportParams, rep: Report & { sessions: SessionRow[] }, subtitle: string, links?: Map<string, SessionLink[]>): Promise<Buffer> {
  // the session list has a long free-text column, so it gets the wide page
  const layout = p.group === "session" ? "landscape" : "portrait";
  const doc = new PDFDocument({ size: "LETTER", layout, margin: 48, info: { Title: "Agent time report" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

  const ink = "#1d2321";
  const muted = "#7c837f";
  const rule = "#ddd7cb";
  const left = doc.page.margins.left;
  const right = doc.page.width - doc.page.margins.right;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const longDay = (k: string) => fmtDayKey(k, { month: "long", day: "numeric", year: "numeric" });

  doc.fillColor(muted).font("Helvetica").fontSize(9).text("AGENT TIME REPORT", left, 48, { characterSpacing: 1 });
  doc.moveDown(0.3);
  doc.fillColor(ink).font("Times-Roman").fontSize(22).text(p.day ? fmtDayKey(p.day, { weekday: "long", month: "long", day: "numeric", year: "numeric" }) : `${longDay(p.from)} – ${longDay(p.to)}`);
  doc.fillColor(muted).font("Helvetica").fontSize(9.5).text(subtitle);
  doc.moveDown(1);

  // totals band
  const t = rep.totals;
  const tiles: [string, string][] = [];
  if (p.measures.includes("attended")) tiles.push(["Attended", `${(t.attendedMs / HOUR).toFixed(2)} h`]);
  if (p.measures.includes("agent")) tiles.push(["Agent time", `${(t.agentMs / HOUR).toFixed(2)} h`]);
  if (p.measures.includes("dev")) tiles.push(["Dev-equivalent", `${t.devHours.toFixed(2)} h`]);
  if (p.measures.includes("agent") && p.measures.includes("attended")) tiles.push(["Agent ÷ attended", `${ratio(t.agentMs, t.attendedMs)}×`]);
  if (p.measures.includes("tokens")) tiles.push(["Tokens", tok(tokensAll(t.tokens))]);
  if (p.measures.includes("cost")) tiles.push(["API cost, est.", usd(t.tokens.costUsd)]);
  tiles.push(["Sessions", String(t.sessions)]);
  const tileW = (right - left) / tiles.length;
  const y0 = doc.y;
  tiles.forEach(([label, value], i) => {
    const x = left + i * tileW;
    const lab = label.toUpperCase();
    doc.font("Helvetica").fontSize(8.5);
    const fit = Math.min(8.5, (8.5 * (tileW - 10)) / (doc.widthOfString(lab) + lab.length * 0.5));
    doc.fillColor(muted).fontSize(fit).text(lab, x, y0, { width: tileW - 4, characterSpacing: 0.5, lineBreak: false });
    doc.font("Times-Roman").fontSize(20);
    const size = Math.min(20, (20 * (tileW - 10)) / doc.widthOfString(value));
    doc.fillColor(ink).fontSize(size).text(value, x, y0 + 13 + (20 - size) * 0.6, { width: tileW - 8, lineBreak: false });
  });
  doc.y = y0 + 48;
  doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor(rule).lineWidth(1).stroke();
  doc.moveDown(0.8);

  // ---- table: size columns to their content ----
  const cols = columns(p, new Map(rep.sessions.map((s) => [s.id, s])), rep.timezone, "pdf", links);
  const PAD = 5; // inner padding on each side of a cell
  const HEAD = { font: "Helvetica-Bold", size: 7.5, spacing: 0.4 };
  const BODY = { font: "Helvetica", size: 9 };
  const cellText = (c: Col, r: Group) => (c.title === "Day" && r.day ? fmtDayKey(r.day) : c.get(r));
  const tot = { ...t, key: "total", projectId: "x", projectName: "Total", day: undefined } as Group;
  const totalText = (c: Col, i: number) => (i === 0 ? "Total" : c.align === "right" ? (c.title === "Sessions" ? String(t.sessions) : c.get(tot)) : "");

  const natural = cols.map((c, i) => {
    doc.font(HEAD.font).fontSize(HEAD.size);
    // pdfkit leaves letter spacing out of widthOfString, so add it, plus a little slack
    const head = c.title.toUpperCase();
    let w = doc.widthOfString(head) + head.length * HEAD.spacing + 2;
    doc.font(BODY.font).fontSize(BODY.size);
    for (const r of rep.rows) w = Math.max(w, doc.widthOfString(cellText(c, r)));
    doc.font("Helvetica-Bold").fontSize(9.5);
    w = Math.max(w, doc.widthOfString(totalText(c, i)));
    return Math.ceil(w) + PAD * 2;
  });
  const avail = right - left;
  const widths = natural.map((w, i) => (cols[i].wrap ? Math.min(w, cols[i].maxW ?? Infinity) : w));
  const fixed = widths.reduce((n, w, i) => n + (cols[i].wrap ? 0 : w), 0);
  const wrapIdx = cols.map((c, i) => (c.wrap ? i : -1)).filter((i) => i >= 0);
  const wrapWant = wrapIdx.reduce((n, i) => n + widths[i], 0);
  let room = avail - fixed;
  if (wrapIdx.length && wrapWant > room) {
    // shrink wrapping columns by weight, but never below a readable minimum
    const weight = wrapIdx.reduce((n, i) => n + (cols[i].wrap as number), 0);
    for (const i of wrapIdx) widths[i] = Math.max(70, (room * (cols[i].wrap as number)) / weight);
    room = 0;
  }
  // hand any spare width to the wrapping columns (or the first column) so the table spans the page
  const used = widths.reduce((n, w) => n + w, 0);
  const spare = avail - used;
  if (spare > 0) {
    const takers = wrapIdx.length ? wrapIdx : [0];
    const weight = takers.reduce((n, i) => n + (cols[i].wrap ?? 1), 0);
    for (const i of takers) widths[i] += (spare * (cols[i].wrap ?? 1)) / weight;
  }
  const xs: number[] = [];
  let acc = left;
  for (const w of widths) {
    xs.push(acc);
    acc += w;
  }

  const header = () => {
    const y = doc.y;
    doc.font(HEAD.font).fontSize(HEAD.size).fillColor(muted);
    cols.forEach((c, i) =>
      doc.text(c.title.toUpperCase(), xs[i] + PAD, y, { width: widths[i] - PAD * 2, align: c.align ?? "left", lineBreak: false, characterSpacing: HEAD.spacing }),
    );
    doc.y = y + 12;
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor("#c9c2b3").lineWidth(0.8).stroke();
    doc.y += 2;
  };
  header();

  const LINE_GAP = 1;
  const V = 4; // vertical padding inside a row
  for (const r of rep.rows) {
    doc.font(BODY.font).fontSize(BODY.size);
    const texts = cols.map((c) => cellText(c, r));
    const h = Math.max(
      ...cols.map((c, i) => (c.wrap ? doc.heightOfString(texts[i], { width: widths[i] - PAD * 2, lineGap: LINE_GAP }) : doc.currentLineHeight())),
    );
    const rowH = h + V * 2;
    if (doc.y + rowH > bottom() - 10) {
      doc.addPage();
      doc.y = doc.page.margins.top;
      header();
    }
    const y = doc.y;
    doc.font(BODY.font).fontSize(BODY.size).fillColor(ink); // header() switches to bold
    cols.forEach((c, i) => {
      doc.text(texts[i], xs[i] + PAD, y + V, {
        width: widths[i] - PAD * 2,
        align: c.align ?? "left",
        lineGap: LINE_GAP,
        ...(c.wrap ? {} : { lineBreak: false }),
      });
    });
    doc.y = y + rowH;
    doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor(rule).lineWidth(0.5).stroke();
  }

  if (doc.y + 90 > bottom()) {
    doc.addPage();
    doc.y = doc.page.margins.top;
  }
  doc.y += 2;
  doc.moveTo(left, doc.y).lineTo(right, doc.y).strokeColor(ink).lineWidth(1.2).stroke();
  const y = doc.y + 5;
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor(ink);
  cols.forEach((c, i) => doc.text(totalText(c, i), xs[i] + PAD, y, { width: widths[i] - PAD * 2, align: c.align ?? "left", lineBreak: false }));
  doc.y = y + 24;
  doc.font("Helvetica").fontSize(8).fillColor(muted);
  const notes = [
    "Attended: wall-clock time with activity, idle gaps over the cutoff removed, overlapping sessions merged. Agent time: agent working time, summed across parallel sessions. Developer-equivalent: model estimate of the hours the work would take a developer, reviewed in the app.",
  ];
  if (p.measures.includes("agent") && p.measures.includes("attended")) notes.push(PARALLEL_NOTE);
  if (p.measures.includes("tokens") || p.measures.includes("cost")) notes.push(TOKENS_NOTE);
  for (const n of notes) doc.text(n, left, doc.y, { width: avail, paragraphGap: 3 });
  doc.text(`Generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · times in ${rep.timezone}`, left, doc.y, { width: avail });
  doc.end();
  return done;
}
