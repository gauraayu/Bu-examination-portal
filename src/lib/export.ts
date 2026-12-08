import "server-only";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export type Table = { title: string; subtitle?: string; head: string[]; rows: (string | number | null)[][]; footer?: string };
const cell = (v: string | number | null) => (v == null ? "" : String(v));

export async function toXlsx(t: Table) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Barkatullah University — Digital Copy Evaluation Portal";
  const ws = wb.addWorksheet("Sheet1");
  ws.addRow([t.title]).font = { bold: true, size: 13 };
  if (t.subtitle) ws.addRow([t.subtitle]);
  ws.addRow([]);
  const h = ws.addRow(t.head);
  h.font = { bold: true }; h.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF4DCDD" } }; });
  for (const r of t.rows) ws.addRow(r.map((v) => (v == null ? "" : v)));
  ws.columns.forEach((c, i) => { c.width = Math.min(40, Math.max(8, ...[t.head[i] ?? "", ...t.rows.map((r) => cell(r[i] ?? null))].map((s) => s.length + 2))); });
  if (t.footer) { ws.addRow([]); ws.addRow([t.footer]).font = { italic: true, size: 9 }; }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function toCsv(t: Table) {
  const esc = (v: string | number | null) => { const s = cell(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return Buffer.from("﻿" + [t.head, ...t.rows].map((r) => r.map(esc).join(",")).join("\r\n"));
}

/** Simple landscape table PDF with the university header on every page. */
export async function toPdf(t: Table) {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 842, H = 595, M = 32;
  const widths = t.head.map((h, i) => Math.max(h.length, ...t.rows.map((r) => cell(r[i] ?? null).length)));
  const total = widths.reduce((a, b) => a + b, 0);
  const colW = widths.map((w) => ((W - 2 * M) * w) / total);
  const size = Math.max(6, Math.min(9, ((W - 2 * M) / total) * 1.8));
  const fit = (s: string, w: number, f = reg) => { let x = s; while (x.length > 1 && f.widthOfTextAtSize(x, size) > w - 4) x = x.slice(0, -2) + "…"; return x; };
  let page = doc.addPage([W, H]); let y = 0; let n = 0;
  const header = () => {
    page.drawRectangle({ x: 0, y: H - 6, width: W, height: 6, color: rgb(0.545, 0.125, 0.153) });
    page.drawText("BARKATULLAH UNIVERSITY, BHOPAL", { x: M, y: H - 30, size: 12, font: bold, color: rgb(0.545, 0.125, 0.153) });
    page.drawText("Digital Copy Evaluation Portal", { x: M, y: H - 43, size: 8, font: reg, color: rgb(0.4, 0.44, 0.52) });
    page.drawText(t.title, { x: M, y: H - 62, size: 11, font: bold });
    if (t.subtitle) page.drawText(t.subtitle, { x: M, y: H - 75, size: 8, font: reg, color: rgb(0.4, 0.44, 0.52) });
    y = H - 95;
    let x = M;
    page.drawRectangle({ x: M, y: y - 4, width: W - 2 * M, height: 15, color: rgb(0.957, 0.863, 0.867) });
    t.head.forEach((h, i) => { page.drawText(fit(h, colW[i], bold), { x: x + 2, y, size, font: bold }); x += colW[i]; });
    y -= 15;
    n++;
    page.drawText(`Page ${n} · Generated ${new Date().toLocaleString("en-IN")}`, { x: M, y: 16, size: 7, font: reg, color: rgb(0.5, 0.5, 0.5) });
  };
  header();
  for (const r of t.rows) {
    if (y < 40) { page = doc.addPage([W, H]); header(); }
    let x = M;
    r.forEach((v, i) => { page.drawText(fit(cell(v), colW[i]), { x: x + 2, y, size, font: reg }); x += colW[i]; });
    page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.3, color: rgb(0.85, 0.86, 0.88) });
    y -= size + 7;
  }
  if (t.footer) page.drawText(t.footer, { x: M, y: Math.max(28, y - 10), size: 7, font: reg, color: rgb(0.4, 0.4, 0.4) });
  doc.setTitle(t.title); doc.setProducer("BU Digital Copy Evaluation Portal");
  return Buffer.from(await doc.save());
}
