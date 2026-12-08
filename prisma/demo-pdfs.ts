/**
 * Generators for SYNTHETIC demonstration documents (clearly labelled as such):
 *  - bulk-scan PDFs holding several students' answer sheets one after another
 *  - question papers
 *  - copy-number registers (Excel and scanned-PDF form)
 * Printed text uses Helvetica; text standing for handwriting uses Times Italic, which the OCR
 * simulation reads with lower confidence. No real student or university record is reproduced.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type SheetStudent = {
  name: string; rollNo: string; enrollmentNo: string; copyNo: string;
  /** how the cover is filled in, for demonstration cases */
  writtenName?: string; writtenRoll?: string | null; writtenEnrol?: string | null; writtenCopyNo?: string;
  answerPages?: number; skipPageLabel?: number; weakCover?: boolean; answers?: string[];
};
export type SheetContext = { university: string; college: string; collegeCode: string; examination: string; subject: string; subjectCode: string; examDate: string; session: string; course: string; branch: string; semester: string };

const W = 595, H = 842;
const ink = rgb(0.12, 0.16, 0.35);
const grey = rgb(0.45, 0.45, 0.45);

function scanBackground(p: PDFPage, seed: number) {
  p.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(0.985, 0.98, 0.965) });
  // faint scanner speckle so pages look scanned
  for (let i = 0; i < 40; i++) {
    const r = ((seed * 9301 + i * 49297) % 233280) / 233280;
    const r2 = ((seed * 4271 + i * 7919) % 104729) / 104729;
    p.drawCircle({ x: 20 + r * (W - 40), y: 20 + r2 * (H - 40), size: 0.35, color: rgb(0.7, 0.7, 0.7) });
  }
  p.drawRectangle({ x: 28, y: 28, width: W - 56, height: H - 56, borderColor: rgb(0.55, 0.15, 0.17), borderWidth: 1.2 });
}

function demoFooter(p: PDFPage, f: PDFFont) {
  p.drawText("SYNTHETIC DEMONSTRATION RECORD - NOT A REAL UNIVERSITY DOCUMENT", { x: 150, y: 36, size: 6.5, font: f, color: grey });
}

function scribble(p: PDFPage, x: number, y: number, w: number) {
  let px = x, py = y;
  for (let i = 0; i < 14; i++) {
    const nx = x + (w * (i + 1)) / 14, ny = y + (i % 2 ? 7 : -3) + (i % 3);
    p.drawLine({ start: { x: px, y: py }, end: { x: nx, y: ny }, thickness: 1, color: ink });
    px = nx; py = ny;
  }
}

/** One cover page. Layout matches the default redaction template (particulars block, copy-number box). */
function cover(doc: PDFDocument, f: { reg: PDFFont; bold: PDFFont; hand: PDFFont }, ctx: SheetContext, s: SheetStudent, seed: number) {
  const p = doc.addPage([W, H]);
  scanBackground(p, seed);
  const top = (t: number) => H - t;
  if (!s.weakCover) {
    p.drawText(ctx.university.toUpperCase(), { x: 120, y: top(62), size: 15, font: f.bold, color: rgb(0.45, 0.1, 0.12) });
  }
  p.drawText("ANSWER BOOK", { x: 70, y: top(96), size: 13, font: f.bold });
  // copy-number box (top right)
  p.drawRectangle({ x: 400, y: top(150), width: 160, height: 62, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 0.8 });
  p.drawText("Copy No.:", { x: 410, y: top(116), size: 10, font: f.reg });
  p.drawText(s.writtenCopyNo ?? s.copyNo, { x: 470, y: top(116), size: 13, font: f.bold });
  for (let i = 0; i < 26; i++) p.drawRectangle({ x: 412 + i * 5.4, y: top(144), width: i % 3 ? 1.4 : 2.6, height: 18, color: rgb(0.1, 0.1, 0.1) }); // barcode
  if (s.weakCover) { demoFooter(p, f.reg); return; }
  // particulars block
  p.drawText("PARTICULARS OF THE CANDIDATE", { x: 50, y: top(196), size: 9.5, font: f.bold, color: grey });
  const row = (label: string, value: string | null | undefined, y: number) => {
    p.drawText(label, { x: 50, y: top(y), size: 11, font: f.reg });
    const lx = 50 + f.reg.widthOfTextAtSize(label, 11) + 8;
    p.drawLine({ start: { x: lx, y: top(y) - 3 }, end: { x: 540, y: top(y) - 3 }, thickness: 0.5, color: grey });
    if (value) p.drawText(value, { x: lx + 4, y: top(y), size: 14, font: f.hand, color: ink });
  };
  row("Name of Student:", s.writtenName ?? s.name, 228);
  row("Roll No.:", s.writtenRoll === undefined ? s.rollNo : s.writtenRoll, 262);
  if (s.writtenRoll === null) scribble(p, 120, top(262) + 2, 90);
  row("Enrollment No.:", s.writtenEnrol === undefined ? s.enrollmentNo : s.writtenEnrol, 296);
  if (s.writtenEnrol === null) scribble(p, 160, top(296) + 2, 80);
  p.drawText("Signature of Student:", { x: 50, y: top(336), size: 11, font: f.reg });
  scribble(p, 175, top(336) + 2, 110);
  // examination details (not identifying)
  const det = (label: string, value: string, y: number, x = 50) => {
    p.drawText(label, { x, y: top(y), size: 10.5, font: f.reg });
    p.drawText(value, { x: x + f.reg.widthOfTextAtSize(label, 10.5) + 6, y: top(y), size: 12.5, font: f.hand, color: ink });
  };
  det("Examination:", ctx.examination, 418);
  det("Subject:", ctx.subject, 446);
  det("Subject Code:", ctx.subjectCode, 446, 330);
  det("Course:", `${ctx.course}`, 474);
  det("Semester:", ctx.semester, 474, 330);
  det("College:", ctx.college, 502);
  det("College Code:", ctx.collegeCode, 530);
  det("Date of Exam:", ctx.examDate, 530, 330);
  det("Session:", ctx.session, 558);
  p.drawText("Signature of Invigilator: ____________________", { x: 50, y: top(620), size: 10, font: f.reg, color: grey });
  p.drawText("FOR EXAMINER'S USE ONLY", { x: 50, y: top(668), size: 9.5, font: f.bold, color: grey });
  p.drawRectangle({ x: 50, y: top(770), width: 495, height: 92, borderColor: rgb(0.5, 0.5, 0.5), borderWidth: 0.6 });
  demoFooter(p, f.reg);
}

function answerPage(doc: PDFDocument, f: { reg: PDFFont; hand: PDFFont }, label: number, lines: string[], seed: number) {
  const p = doc.addPage([W, H]);
  scanBackground(p, seed);
  p.drawText(`Page ${label}`, { x: 500, y: H - 50, size: 9, font: f.reg, color: grey });
  for (let y = H - 80; y > 60; y -= 26) p.drawLine({ start: { x: 50, y }, end: { x: 545, y }, thickness: 0.35, color: rgb(0.75, 0.8, 0.88) });
  p.drawLine({ start: { x: 80, y: 50 }, end: { x: 80, y: H - 60 }, thickness: 0.6, color: rgb(0.85, 0.45, 0.45) });
  let y = H - 76;
  for (const l of lines) { p.drawText(l, { x: 86, y, size: 13, font: f.hand, color: ink }); y -= 26; if (y < 70) break; }
  demoFooter(p, f.reg);
}

const DEFAULT_ANSWERS = [
  ["Q1. Ans: The definition is stated with an example.", "Q2. Ans: Two points are explained clearly.", "Q3. Ans: The derivation proceeds in three steps,", "the final expression is obtained and verified."],
  ["Q4. Ans: The diagram is labelled; working shown.", "Q5. (a) Ans: Correct method, minor slip in units.", "Q5. (b) Ans: Explained with a short table.", "Q6. Ans: Brief answer with a conclusion."],
  ["Q7. Ans: Application to a real example.", "Remaining space left blank."],
];

/** A bulk scan: every student's cover page followed by their answer pages, in one PDF. */
export async function bulkScanPdf(ctx: SheetContext, students: SheetStudent[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const f = { reg: await doc.embedFont(StandardFonts.Helvetica), bold: await doc.embedFont(StandardFonts.HelveticaBold), hand: await doc.embedFont(StandardFonts.TimesRomanItalic) };
  let seed = 1;
  for (const s of students) {
    cover(doc, f, ctx, s, seed++);
    const n = s.answerPages ?? 2;
    for (let k = 2; k <= n + 1; k++) {
      if (s.skipPageLabel === k) continue;
      answerPage(doc, f, k, s.answers?.[k - 2] ? [s.answers[k - 2]] : DEFAULT_ANSWERS[(k - 2) % DEFAULT_ANSWERS.length], seed++);
    }
  }
  doc.setTitle(`Bulk scan - ${ctx.subject}`);
  doc.setProducer("Demo scanner (synthetic)");
  return Buffer.from(await doc.save());
}

export type PaperQ = { n: number; text: string; marks: number; parts?: { l: string; text: string; marks: number }[]; orNext?: boolean };
export async function questionPaperPdf(ctx: SheetContext, maxMarks: number, sections: { title: string; note?: string; questions: PaperQ[] }[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let p = doc.addPage([W, H]);
  let y = H - 60;
  const line = (t: string, opt: { b?: boolean; x?: number; size?: number } = {}) => {
    if (y < 70) { demoFooter(p, reg); p = doc.addPage([W, H]); y = H - 60; }
    p.drawText(t, { x: opt.x ?? 56, y, size: opt.size ?? 11, font: opt.b ? bold : reg });
    y -= (opt.size ?? 11) + 9;
  };
  line(ctx.university.toUpperCase(), { b: true, x: 150, size: 14 });
  line(`Examination: ${ctx.examination}`);
  line(`Subject: ${ctx.subject}`);
  line(`Subject Code: ${ctx.subjectCode}`);
  line(`Time: 3 Hours                         Maximum Marks: ${maxMarks}`);
  line("Instructions: Answer all questions of Section A. Figures in brackets show marks.");
  y -= 6;
  for (const s of sections) {
    line(s.title, { b: true });
    if (s.note) line(s.note);
    for (const q of s.questions) {
      line(`Q${q.n}. ${q.text}${q.parts ? "" : ` [${q.marks}]`}`);
      for (const pt of q.parts ?? []) line(`(${pt.l}) ${pt.text} [${pt.marks}]`, { x: 76 });
      if (q.orNext) line("OR", { b: true, x: 280 });
    }
    y -= 4;
  }
  demoFooter(p, reg);
  doc.setTitle(`Question paper - ${ctx.subject}`);
  return Buffer.from(await doc.save());
}

export type RegisterRow = { rollNo: string; enrollmentNo: string; name: string; copyNo: string | null; attendance: "Present" | "Absent" };

/** Copy-number register as a scanned-looking PDF. */
export async function registerPdf(ctx: SheetContext, section: string, rows: RegisterRow[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold), hand = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const p = doc.addPage([W, H]);
  scanBackground(p, 99);
  p.drawText("COPY NUMBER REGISTER", { x: 200, y: H - 70, size: 14, font: bold });
  p.drawText(`${ctx.subject} (${ctx.subjectCode})  Section ${section}  ${ctx.examDate}`, { x: 60, y: H - 96, size: 10, font: reg });
  const cols = [60, 160, 270, 420, 490];
  ["Roll No", "Enrollment No", "Student Name", "Copy No", "Attendance"].forEach((h, i) => p.drawText(h, { x: cols[i], y: H - 130, size: 10, font: bold }));
  rows.forEach((r, i) => {
    const y = H - 156 - i * 24;
    p.drawText(r.rollNo, { x: cols[0], y, size: 11, font: reg });
    p.drawText(r.enrollmentNo, { x: cols[1], y, size: 11, font: reg });
    p.drawText(r.name, { x: cols[2], y, size: 11, font: reg });
    if (r.copyNo) p.drawText(r.copyNo, { x: cols[3], y, size: 12, font: hand, color: ink });
    p.drawText(r.attendance, { x: cols[4], y, size: 11, font: hand, color: ink });
  });
  demoFooter(p, reg);
  return Buffer.from(await doc.save());
}

/** Copy-number register as an Excel workbook. */
export async function registerXlsx(rows: RegisterRow[]): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Copy register");
  ws.addRow(["Roll No", "Enrollment No", "Student Name", "Copy No", "Attendance"]);
  for (const r of rows) ws.addRow([r.rollNo, r.enrollmentNo, r.name, r.copyNo ?? "", r.attendance]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
