import "server-only";
import Papa from "papaparse";
import type { OcrPage } from "./ocr/types";

/** One row of the copy-number register (mapping sheet). */
export type MappingRow = { rowNo: number; name?: string; rollNo?: string; enrollmentNo?: string; copyNo?: string; className?: string; subject?: string; attendance: "PRESENT" | "ABSENT" };

const COLS: Record<keyof Omit<MappingRow, "rowNo">, RegExp> = {
  name: /name/i, rollNo: /roll/i, enrollmentNo: /enrol/i, copyNo: /copy|answer\s*book|booklet/i, className: /class|section/i, subject: /subject/i, attendance: /attend|present|status/i,
};
const absent = (v: string) => /^(a|ab|abs|absent|अनुपस्थित)$/i.test(v.trim());

function fromTable(rows: string[][]): MappingRow[] {
  const headerIdx = rows.findIndex((r) => r.some((c) => COLS.rollNo.test(c)) && r.some((c) => COLS.copyNo.test(c)));
  if (headerIdx < 0) throw new Error("The mapping sheet needs a header row with at least 'Roll No' and 'Copy No' columns.");
  const header = rows[headerIdx];
  const col = (k: keyof typeof COLS) => header.findIndex((h) => COLS[k].test(h) && !(k === "name" && /subject|college/i.test(h)));
  const idx = Object.fromEntries((Object.keys(COLS) as (keyof typeof COLS)[]).map((k) => [k, col(k)])) as Record<keyof typeof COLS, number>;
  return rows.slice(headerIdx + 1).filter((r) => r.some((c) => c.trim())).map((r, i) => {
    const get = (k: keyof typeof COLS) => (idx[k] >= 0 ? String(r[idx[k]] ?? "").trim() || undefined : undefined);
    const att = get("attendance") ?? "";
    return { rowNo: i + 1, name: get("name"), rollNo: get("rollNo"), enrollmentNo: get("enrollmentNo"), copyNo: get("copyNo")?.replace(/\.0$/, ""), className: get("className"), subject: get("subject"), attendance: absent(att) || (!get("copyNo") && /abs/i.test(att)) ? "ABSENT" : "PRESENT" };
  });
}

export async function parseMappingSpreadsheet(data: Buffer, fileName: string): Promise<MappingRow[]> {
  if (/\.csv$/i.test(fileName)) {
    const p = Papa.parse<string[]>(data.toString("utf8").replace(/^﻿/, ""), { skipEmptyLines: true });
    return fromTable(p.data.map((r) => r.map(String)));
  }
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as never);
  const ws = wb.worksheets[0];
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (row) => {
    const vals = (row.values as unknown[]).slice(1).map((v) => (v && typeof v === "object" && "text" in (v as object) ? String((v as { text: string }).text) : v == null ? "" : String(v)));
    rows.push(vals);
  });
  return fromTable(rows);
}

/**
 * Reads a scanned register from OCR lines: each row needs a roll number-like token and a copy
 * number (4–8 digits); "Absent"/"AB" marks absence. Header lines are skipped.
 */
type Col = "sno" | "name" | "rollNo" | "enrollmentNo" | "copyNo" | "className" | "subject" | "attendance" | "sign";
/**
 * Reads a printed table (attendance sheet / copy register) by its header: each word is put in the column
 * whose heading sits above it, so one student's name is never joined to another student's roll number.
 */
function parseTableOcr(pages: OcrPage[]): MappingRow[] {
  const out: MappingRow[] = [];
  for (const p0 of pages) {
    // Rebuild table rows from word positions: OCR may split one printed row (or the heading) into several
    // "lines" (e.g. handwritten cells sit a little higher), so words whose centres are on the same band are joined.
    const words = p0.lines.flatMap((l) => l.words).filter((w) => w.text.trim()).sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2));
    const bands: (typeof words)[] = [];
    for (const w of words) {
      const cy = w.y + w.h / 2, last = bands[bands.length - 1];
      const ly = last ? last.reduce((a, x) => a + x.y + x.h / 2, 0) / last.length : -1;
      if (last && Math.abs(cy - ly) < Math.max(0.012, w.h * 0.7)) last.push(w); else bands.push([w]);
    }
    const p = { lines: bands.map((b) => { const ws = [...b].sort((x, y) => x.x - y.x); return { text: ws.map((w) => w.text).join(" "), words: ws }; }) };
    const hi = p.lines.findIndex((l) => { const t = l.text; return (/roll/i.test(t) ? 1 : 0) + (/enrol/i.test(t) ? 1 : 0) + (/copy|booklet|answer\s*book/i.test(t) ? 1 : 0) + (/name/i.test(t) ? 1 : 0) >= 2; });
    if (hi < 0) continue;
    const ws = p.lines[hi].words.filter((w) => /[A-Za-z]/.test(w.text));
    const cols: { col: Col; x: number }[] = [];
    const add = (col: Col, x: number) => { if (!cols.some((c) => c.col === col)) cols.push({ col, x }); };
    ws.forEach((w, i) => {
      const t = w.text.toLowerCase(), next = (ws[i + 1]?.text ?? "").toLowerCase();
      if (/^s$|^sno|^sr$|^serial/.test(t)) add("sno", w.x);
      else if (/^(student|candidate)/.test(t) && /^name/.test(next)) add("name", w.x);
      else if (/^(student|candidate)/.test(t) && /^sign/.test(next)) add("sign", w.x);
      else if (/^name/.test(t) && !cols.some((c) => c.col === "name")) add("name", w.x);
      else if (/^enrol/.test(t)) add("enrollmentNo", w.x);
      else if (/^roll/.test(t)) add("rollNo", w.x);
      else if (/^(booklet|copy)/.test(t) || (/^answer/.test(t) && /^book/.test(next))) add("copyNo", w.x);
      else if (/^sign/.test(t)) add("sign", w.x);
      else if (/^(attend|status|present)/.test(t)) add("attendance", w.x);
      else if (/^(class|section)/.test(t)) add("className", w.x);
      else if (/^subject/.test(t)) add("subject", w.x);
    });
    if (!cols.some((c) => c.col === "rollNo" || c.col === "enrollmentNo")) continue;
    cols.sort((a, b) => a.x - b.x);
    const colOf = (x: number) => { let c: Col = cols[0].col; for (const k of cols) if (x >= k.x - 0.02) c = k.col; return c; };
    for (const l of p.lines.slice(hi + 1)) {
      if (/^\s*(total|invigilator|remarks|signature\s*of|present\s*:)/i.test(l.text)) break;
      const cell: Partial<Record<Col, string[]>> = {};
      const pos: Partial<Record<Col, { t: string; x: number; r: number }[]>> = {};
      for (const w of l.words) { if (/^[|¦]$/.test(w.text)) continue; const c = colOf(w.x + Math.min(w.w, 0.02) / 2); (cell[c] ??= []).push(w.text); (pos[c] ??= []).push({ t: w.text, x: w.x, r: w.x + w.w }); }
      // A heading the OCR missed (e.g. "Roll No.") makes two columns run together: split an ID cell at a wide gap
      // and give the second value to the missing ID column.
      for (const c of ["sno", "enrollmentNo", "rollNo", "copyNo", "name"] as Col[]) {
        const ws = pos[c]; if (!ws || ws.length < 2) continue;
        const k = ws.findIndex((w, i) => i > 0 && w.x - ws[i - 1].r > 0.025); // characters of one ID are never this far apart
        if (k < 0) continue;
        const rest = ws.slice(k).map((w) => w.t).join("");
        const target = (["rollNo", "enrollmentNo", "copyNo"] as Col[]).find((t) => t !== c && !cols.some((x) => x.col === t) && !cell[t]);
        if (c === "sno" || c === "name") { // a serial number / name cell followed by an ID from a column whose heading was missed
          if (!target || !/^[A-Z0-9-]*\d[A-Z0-9-]*$/i.test(rest) || rest.length < 4) continue;
          cell[c] = ws.slice(0, k).map((w) => w.t); cell[target] = [rest]; continue;
        }
        if (!target || !/\d/.test(rest)) continue;
        cell[c] = ws.slice(0, k).map((w) => w.t); cell[target] = [rest];
      }
      const get = (c: Col, id = false) => { const v = (cell[c] ?? []).join(id ? "" : " ").replace(/[‐-―−]/g, "-").replace(/[|=]/g, "").trim(); return v || undefined; };
      const rollNo = get("rollNo", true), enrollmentNo = get("enrollmentNo", true);
      if (!(rollNo && /\d/.test(rollNo)) && !(enrollmentNo && /\d/.test(enrollmentNo))) continue;
      const copyRaw = get("copyNo", true), att = get("attendance") ?? "";
      const isAbsent = absent(att) || /^ab(sent)?$/i.test(copyRaw ?? "");
      const name = get("name")?.replace(/[^A-Za-z.\s'-]/g, " ").replace(/\s+/g, " ").trim();
      out.push({ rowNo: out.length + 1, name: name || undefined, rollNo: rollNo && /\d/.test(rollNo) ? rollNo : undefined, enrollmentNo: enrollmentNo && /\d/.test(enrollmentNo) ? enrollmentNo : undefined, copyNo: isAbsent ? undefined : copyRaw?.replace(/-{2,}/g, "-"), className: get("className"), subject: get("subject"), attendance: isAbsent ? "ABSENT" : "PRESENT" });
    }
  }
  return out;
}

export function parseMappingOcr(pages: OcrPage[], rollPattern = /^[A-Z]{1,4}\d{4,}[A-Z0-9]*$/i): MappingRow[] {
  const table = parseTableOcr(pages);
  if (table.length) return table;
  const out: MappingRow[] = [];
  for (const p of pages) for (const l of p.lines) {
    const toks = l.text.split(/\s+/);
    const roll = toks.find((t) => rollPattern.test(t));
    if (!roll) continue;
    const isAbsent = toks.some(absent);
    const copy = toks.find((t) => /^\d{4,8}$/.test(t));
    const enrol = toks.find((t) => t !== roll && /^[A-Z]{2,}\d{2}[A-Z]{2}\d{3,}$/i.test(t));
    const nameToks = toks.filter((t) => /^[A-Za-z.]+$/.test(t) && !absent(t) && !/^(present|p)$/i.test(t) && t !== roll);
    out.push({ rowNo: out.length + 1, rollNo: roll, enrollmentNo: enrol, copyNo: isAbsent ? undefined : copy, name: nameToks.join(" ") || undefined, attendance: isAbsent ? "ABSENT" : "PRESENT" });
  }
  return out;
}
