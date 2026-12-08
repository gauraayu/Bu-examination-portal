import "server-only";
import { prisma, nextNumber } from "@/lib/db";
import { storage, newKey, sha256 } from "@/lib/files/storage";
import { renderPdfPages, imagePages, pdfPageCount, redactImage, imagesToPdf, type RenderedPage } from "@/lib/pdf/render";
import { ocrPages, type OcrPage, type Box } from "@/lib/ocr";
import { analysePage, nameSimilarity, normId, type CoverAnalysis, type CoverFields } from "@/lib/cover";
import { parseMappingSpreadsheet, parseMappingOcr, type MappingRow } from "@/lib/mapping-parse";
import { parseQuestionPaper, attainableTotal } from "@/lib/qp-parse";
import { registerJob, enqueue } from "@/lib/jobs";
import type { OcrLine } from "@/lib/ocr/types";
import { audit, notify } from "@/lib/audit";
import { getSetting } from "@/lib/settings";
import { separate } from "@/lib/separation";
import { autofillMarks } from "@/lib/scheme";
import { geminiEnabled, geminiReadCover, geminiReadPaper } from "@/lib/ai/gemini";
import { findLooseName, paperTitlesDiffer, placeRegions } from "@/lib/doc-templates";
import { readOmrGrid } from "@/lib/omr";
import { readDigitsInRegion } from "@/lib/ocr/digits";

// Handwriting needs detail: pages are rendered at 200 DPI for OCR (sent as JPEG, so requests stay small).
const DPI = 200;
const CHUNK = 8;

type PageOcr = { lines: OcrPage["lines"]; text: string; confidence: number; analysis: CoverAnalysis; simulated: boolean };

/**
 * Code-first reading of a recognised booklet cover: the roll number from its OMR grid (empty bubbles → no roll
 * number, never the printed digits) and the booklet number from its box when the page reading has the wrong length.
 */
async function readTemplateRegions(a: CoverAnalysis, page: OcrPage, png: Buffer, ctx: Parameters<typeof readDigitsInRegion>[2]): Promise<CoverAnalysis> {
  const at = placeRegions(page, a.template!);
  const fields = { ...a.fields };
  const signals = [...a.signals];
  if (at.omr) {
    const r = await readOmrGrid(png, { x: 0, y: 0, w: 1, h: 1 }, { grid: at.omr.grid });
    signals.push(`OMR ${r.status.toLowerCase()}${r.value ? ` (${r.value})` : ""}`);
    if (r.status === "OK" && r.value) fields.rollNo = { value: r.value, conf: 0.97, box: { x: at.omr.grid.x0 - 0.02, y: at.omr.grid.y0 - 0.06, w: at.omr.grid.dx * at.omr.grid.cols + 0.04, h: at.omr.grid.dy * at.omr.grid.rows + 0.08 } };
    else if (r.status === "EMPTY" && fields.rollNo && fields.rollNo.conf < 0.9) delete fields.rollNo; // nothing marked: no roll number from the grid
  }
  for (const n of at.numbers ?? []) {
    const cur = fields[n.field as keyof CoverFields]?.value?.replace(/\D/g, "") ?? "";
    if (cur.length === n.digits) continue;
    const d = await readDigitsInRegion(png, n, ctx).catch(() => null);
    if (d && d.length === n.digits) { fields[n.field as keyof CoverFields] = { value: d, conf: 0.9, box: { x: n.x, y: n.y, w: n.w, h: n.h * 0.6 } }; signals.push(`${n.field} read from its box`); }
  }
  const supplementary = a.supplementary ? { serial: fields.copyNo?.value ?? a.supplementary.serial, mainBookNo: fields.mainBookNo?.value ?? a.supplementary.mainBookNo } : undefined;
  return { ...a, fields, signals, ...(supplementary ? { supplementary } : {}) };
}

export async function filePages(fileId: string): Promise<{ count: number; render: (from: number, to: number) => Promise<RenderedPage[]> }> {
  const f = await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } });
  const data = await (await storage()).get(f.storageKey);
  if (f.mimeType === "application/pdf") {
    const count = f.pageCount ?? (await pdfPageCount(data));
    return { count, render: (a, b) => renderPdfPages(data, a, b, DPI) };
  }
  const pages = await imagePages(data, f.mimeType);
  return { count: pages.length, render: async (a, b) => pages.slice(a - 1, b) };
}

async function savePageImage(collegeId: string, batchId: string, png: Buffer, userId: string | null) {
  const key = newKey("page-images", "png");
  await (await storage()).put(key, png, "image/png");
  return prisma.storedFile.create({ data: { collegeId, storageKey: key, fileName: "page.png", mimeType: "image/png", sizeBytes: png.length, sha256: sha256(png), kind: "PAGE_IMAGE", refId: batchId, createdById: userId } });
}

const range = (nums: number[]) => {
  const s = [...nums].sort((a, b) => a - b);
  if (!s.length) return "";
  return s.length === 1 ? `page ${s[0]}` : `pages ${s[0]}–${s[s.length - 1]}`;
};

// ─────────────────────────── 1. OCR + separation ───────────────────────────

/**
 * Step 5: renders every scanned page, reads it with OCR (Google or labelled simulation),
 * reads the copy-number register, separates the bulk scan into answer sheets and validates them.
 */
export async function processBatch(batchId: string, progress: (p: number, m?: string) => Promise<void>) {
  const batch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  const exam = await prisma.examination.findUnique({ where: { id: batch.examinationId } });
  const files = await prisma.batchFile.findMany({ where: { batchId }, orderBy: { createdAt: "asc" } });
  const scans = files.filter((f) => f.kind === "SCAN" || f.kind === "SCAN_SINGLE");
  if (!scans.length) throw new Error("Upload the scanned answer sheets first.");

  // Pages already read are kept (re-processing after adding files only reads the new ones).
  const existing = await prisma.scanPage.findMany({ where: { batchId }, select: { batchFileId: true } });
  const done = new Set(existing.map((p) => p.batchFileId));
  let pageNo = (await prisma.scanPage.count({ where: { batchId } }));
  const total = scans.reduce((s, f) => s + f.pageCount, 0) || 1;
  let simulated = batch.ocrSimulated;
  const blank = analysePage({ text: "", lines: [], confidence: 0 });

  for (const bf of scans) {
    if (done.has(bf.id)) continue;
    // "One PDF per student": the file IS one answer sheet — only its first page (the cover) is read by OCR,
    // the other pages are only stored as images for evaluation. Bulk scans: every page is read, to find where
    // each answer sheet starts and to check page numbers.
    const single = bf.kind === "SCAN_SINGLE";
    const src = await filePages(bf.fileId);
    for (let from = 1; from <= src.count; from += CHUNK) {
      const pages = await src.render(from, Math.min(src.count, from + CHUNK - 1));
      const toRead = single ? (from === 1 ? pages.slice(0, 1) : []) : pages;
      const ocr = toRead.length ? await ocrPages(toRead.map((p) => ({ png: p.png, textLayer: p.text })), { collegeId: batch.collegeId, examId: exam?.id, batchId, kind: "ANSWER_SHEET" }) : null;
      if (ocr) simulated = ocr.simulated;
      for (let i = 0; i < pages.length; i++) {
        const img = await savePageImage(batch.collegeId, batchId, pages[i].png, batch.uploaderUserId);
        const o = ocr?.pages[i];
        const isFirst = from + i === 1;
        let analysis = o ? analysePage(o) : { ...blank, isCover: false, possibleCover: false };
        if (single) analysis = isFirst ? { ...analysis, isCover: true, possibleCover: false } : { ...analysis, isCover: false, possibleCover: false };
        // One PDF = one student: the first page is the cover even without printed labels; a name written anywhere in
        // its identification area is taken (never from answer pages).
        if (single && isFirst && o && !analysis.fields.name) {
          const ln = findLooseName(o);
          if (ln) analysis = { ...analysis, fields: { ...analysis.fields, name: { value: ln.value, conf: 0.75, box: { x: 0.02, y: Math.max(0, ln.y - 0.005), w: 0.96, h: 0.035 } } }, identityBoxes: [...analysis.identityBoxes, { x: 0.02, y: Math.max(0, ln.y - 0.005), w: 0.96, h: 0.035 }] };
        }
        // Known booklet templates: OMR bubbles and the printed booklet number are read by code from their regions.
        if (o && analysis.isCover && analysis.template) analysis = await readTemplateRegions(analysis, o, pages[i].png, { collegeId: batch.collegeId, examId: exam?.id, batchId, kind: "ANSWER_SHEET" });
        // Gemini only where OCR is unsure — it is slow (and rate-limited on free keys), OCR is fast:
        //  • a page that may or may not be a cover, or
        //  • a cover whose roll / enrollment number or name OCR could not read clearly.
        // A cover read clearly, and every answer page, are handled by OCR alone.
        const f0 = analysis.fields;
        const idClear = ((f0.rollNo?.conf ?? 0) >= 0.8 || (f0.enrollmentNo?.conf ?? 0) >= 0.8) && (f0.name?.conf ?? 0) >= 0.7;
        const unsure = (analysis.possibleCover && !analysis.isCover) || (analysis.isCover && !idClear);
        if (o && geminiEnabled() && unsure) { analysis = await withGemini(analysis, pages[i].png, single ? isFirst : null, { collegeId: batch.collegeId, examId: exam?.id, batchId }, o.text, o.lines); }
        pageNo++;
        await prisma.scanPage.create({
          data: { batchId, batchFileId: bf.id, pageInFile: from + i, pageNo, imageFileId: img.id, width: pages[i].width, height: pages[i].height, ocrText: (o?.text ?? "").slice(0, 4000), ocr: { lines: o?.lines ?? [], confidence: o?.confidence ?? null, analysis, simulated: ocr?.simulated ?? simulated, notRead: !o } as never, coverScore: analysis.score },
        });
      }
      await progress((pageNo / total) * 80, `Reading answer sheet page ${pageNo} of ${total}…`);
    }
    await prisma.batchFile.update({ where: { id: bf.id }, data: { status: "READ" } });
  }

  // Copy-number register.
  const mapping = files.filter((f) => f.kind === "MAPPING");
  if (mapping.length) {
    await progress(82, "Reading the attendance sheet…");
    const rows: MappingRow[] = [];
    for (const mf of mapping) {
      const f = await prisma.storedFile.findUniqueOrThrow({ where: { id: mf.fileId } });
      if (/\.(xlsx|csv)$/i.test(f.fileName)) rows.push(...(await parseMappingSpreadsheet(await (await storage()).get(f.storageKey), f.fileName)));
      else {
        const src = await filePages(mf.fileId);
        const pages = await src.render(1, src.count);
        const o = await ocrPages(pages.map((p) => ({ png: p.png, textLayer: p.text })), { collegeId: batch.collegeId, examId: exam?.id, batchId, kind: "MAPPING_SHEET" });
        rows.push(...parseMappingOcr(o.pages));
      }
    }
    await prisma.mappingEntry.deleteMany({ where: { batchId } });
    await prisma.mappingEntry.createMany({ data: rows.map((r, i) => ({ batchId, rowNo: i + 1, name: r.name, rollNo: r.rollNo, enrollmentNo: r.enrollmentNo, copyNo: r.copyNo, attendance: r.attendance })) });
  }

  await progress(88, "Identifying student copies…");
  await segmentBatch(batchId);
  await progress(94, "Matching student records…");
  await validateBatch(batchId);
  const totalPages = await prisma.scanPage.count({ where: { batchId } });
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "VERIFICATION", totalPages, ocrSimulated: simulated } });
  const auto = await autoMaskIfClear(batchId, batch.uploaderUserId);
  await notify(prisma, [batch.uploaderUserId], auto
    ? { title: `Batch ${batch.code} processed`, body: "Every answer sheet was identified automatically; names are now being hidden. Then review and submit.", link: `/upload/${batchId}` }
    : { title: `Batch ${batch.code} processed`, body: "OCR and separation finished. Only the items marked Verification Required need you.", link: `/upload/${batchId}` });
}

/**
 * One click: when nothing is left to verify, masking starts by itself (after processing, and again after the
 * last verification request is resolved). The uploader only steps in for genuinely unresolved items.
 */
export async function autoMaskIfClear(batchId: string, userId: string | null, submit = false) {
  const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  if (b.status !== "VERIFICATION") return false;
  // Students without an answer sheet do not affect masking; they are handled in the Absent / Missing list.
  if (await prisma.verificationIssue.count({ where: { batchId, status: "OPEN", type: { not: "NO_ANSWER_SHEET" } } })) return false;
  if (!(await prisma.answerCopy.count({ where: { batchId } }))) return false;
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "MASKING" } });
  await enqueue(prisma, "MASK_BATCH", { userId, ...(submit ? { submit: true } : {}) }, batchId);
  await audit(prisma, { collegeId: b.collegeId, action: "MASKING_STARTED", entityType: "UploadBatch", entityId: batchId, summary: "Started automatically — nothing left to verify" });
  return true;
}

// Characters OCR commonly confuses in handwritten numbers.
const LOOKALIKE: Record<string, string> = { S: "5", O: "0", D: "0", Q: "0", I: "1", L: "1", "|": "1", ")": "1", "]": "1", "!": "1", T: "7", Z: "2", B: "8", G: "6", A: "4" };
/** Differences between a clearly printed copy number and one read from a handwritten register (same length only). */
function copyNoDistance(printed: string, handwritten: string) {
  const a = printed.toUpperCase().replace(/[^0-9A-Z]/g, "");
  const full = handwritten.toUpperCase().replace(/\s+/g, "").replace(/[^0-9A-Z|)\]!]/g, "");
  if (!a || full.length < a.length) return 99;
  // Stray marks before the number ("lance209514"): compare the last characters too.
  const dist = (b: string) => { let d = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(/\d/.test(a[i]) && LOOKALIKE[b[i]] === a[i])) d++; return d; };
  return Math.min(full.length === a.length ? dist(full) : 99, full.length > a.length ? dist(full.slice(-a.length)) : 99);
}
/**
 * The register row of an answer sheet, from its printed copy number: an exact match (allowing look-alike
 * characters such as S/5, )/1), or — when the register's handwritten number has one or two slips — the single
 * closest row whose name also agrees with the name read on the cover.
 */
export function registerRowForCopy<T extends { copyNo: string | null; name: string | null }>(rows: T[], copyNo: string, coverName?: string | null): T | undefined {
  const scored = rows.filter((r) => r.copyNo).map((r) => ({ r, d: copyNoDistance(copyNo, r.copyNo!), sim: coverName && r.name ? nameSimilarity(coverName, r.name) : 0 }));
  const exact = scored.filter((x) => x.d === 0);
  if (exact.length === 1) return exact[0].r;
  const near = scored.filter((x) => x.d <= 2 && x.sim >= 0.7).sort((p, q) => p.d - q.d || q.sim - p.sim);
  if (near.length && (near.length === 1 || near[1].d > near[0].d || near[1].sim < near[0].sim - 0.15)) return near[0].r;
  return undefined;
}

/** Splits the batch's pages into answer sheets at detected cover pages. Every page belongs to exactly one copy. */
/** Merges Gemini's reading of a page into the OCR analysis (Gemini wins on values; OCR keeps the boxes for masking). */
/**
 * Adds Gemini's reading of a page to the OCR analysis — never blindly. Each identity value is checked against
 * the OCR: the same value read by both is trusted; a value OCR did not read but whose characters appear in
 * the page's OCR text is accepted; anything else (or a disagreement) gets low confidence, so the uploader is
 * asked instead of a student being created or matched on Gemini's word alone.
 */
async function withGemini(a: CoverAnalysis, png: Buffer, forcedCover: boolean | null, ctx: { collegeId: string; examId?: string | null; batchId: string }, ocrText = "", lines?: OcrLine[]): Promise<CoverAnalysis> {
  try {
    const ai = await geminiReadCover(png, ctx, lines);
    const fields: CoverFields = { ...a.fields };
    const top = { x: 0.03, y: 0.03, w: 0.94, h: 0.4 };
    const notes: string[] = [];
    const flat = normId(ocrText.replace(/\s+/g, ""));
    const words = ocrText.toLowerCase().replace(/[^a-z\u0900-\u097F\s]/g, " ").split(/\s+/).filter((w) => w.length > 1);
    const labels: Record<string, string> = { name: "name", rollNo: "roll number", enrollmentNo: "enrollment number", copyNo: "copy number", subjectCode: "subject code" };
    for (const k of ["name", "rollNo", "enrollmentNo", "copyNo", "subjectCode"] as const) {
      const raw = ai[k]?.trim();
      if (!raw || (k !== "name" && !/\d/.test(raw))) continue;
      const v = k === "name" ? raw.replace(/\s+/g, " ") : raw.replace(/\s+/g, "");
      const o = a.fields[k];
      let conf: number;
      if (k === "name") {
        const parts = v.toLowerCase().split(" ").filter((w) => w.length > 1);
        const seen = parts.filter((w) => words.some((x) => nameSimilarity(x, w) >= 0.8)).length;
        conf = o && nameSimilarity(o.value, v) >= 0.85 ? 0.97 : parts.length && seen === parts.length ? 0.9 : seen ? 0.7 : 0.55;
        if (o && nameSimilarity(o.value, v) < 0.6 && o.conf >= 0.7) { conf = 0.5; notes.push(`OCR read the ${labels[k]} as "${o.value}", Gemini as "${v}"`); }
      } else {
        const same = o && normId(o.value) === normId(v);
        conf = same ? 0.98 : flat.includes(normId(v)) ? 0.9 : 0.55;
        if (o && !same && o.conf >= 0.7) { conf = 0.5; notes.push(`OCR read the ${labels[k]} as "${o.value}", Gemini as "${v}"`); }
      }
      fields[k] = { value: v, conf, box: o?.box ?? top };
    }
    const isCover = forcedCover ?? (ai.isCover && !!(fields.rollNo || fields.enrollmentNo || fields.name));
    // If Gemini sees a student's details but OCR found no box to hide, hide the top of the page.
    const identityBoxes = (fields.name || fields.rollNo || fields.enrollmentNo) && !a.identityBoxes.length ? [top] : a.identityBoxes;
    const signals = [...a.signals, `read by Gemini (${ai.isCover ? "cover" : "answer page"})`, ...notes.map((n) => `check: ${n}`)];
    return { ...a, fields, isCover, possibleCover: forcedCover === null && !isCover && a.possibleCover && ai.isCover, identityBoxes, signals };
  } catch (e) {
    return { ...a, signals: [...a.signals, `Gemini unavailable: ${(e as Error).message.slice(0, 80)}`] };
  }
}

/**
 * Re-reads the stored OCR text of every page with the current cover / separation rules and separates
 * the batch again — no page is sent to OCR again, so it costs nothing. Corrections already made in
 * Verify students are cleared (the answer sheets are rebuilt).
 */
export async function reanalyseBatch(batchId: string) {
  const pages = await prisma.scanPage.findMany({ where: { batchId }, orderBy: { pageNo: "asc" } });
  const files = new Map((await prisma.batchFile.findMany({ where: { batchId } })).map((f) => [f.id, f]));
  for (const p of pages) {
    const o = p.ocr as unknown as (PageOcr & { notRead?: boolean }) | null;
    if (!o || o.notRead || !o.lines) continue;
    let analysis = analysePage({ text: o.text ?? p.ocrText ?? "", lines: o.lines, confidence: o.confidence ?? 0 });
    if (files.get(p.batchFileId ?? "")?.kind === "SCAN_SINGLE") analysis = { ...analysis, isCover: p.pageInFile === 1, possibleCover: false };
    await prisma.scanPage.update({ where: { id: p.id }, data: { ocr: { ...o, analysis } as never, coverScore: analysis.score, copyId: null } });
  }
  await prisma.verificationIssue.deleteMany({ where: { batchId } });
  await segmentBatch(batchId);
  await validateBatch(batchId);
}

export async function segmentBatch(batchId: string) {
  const batch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  const pages = await prisma.scanPage.findMany({ where: { batchId }, orderBy: { pageNo: "asc" } });
  const students = await prisma.student.findMany({ where: { sectionId: batch.sectionId }, select: { id: true, name: true, rollNo: true, enrollmentNo: true } });
  await prisma.answerCopy.deleteMany({ where: { batchId } });
  const byNo = new Map(pages.map((p) => [p.pageNo, p]));
  const { groups, identities } = separate(pages.map((p) => { const o = p.ocr as unknown as PageOcr | null; return { pageNo: p.pageNo, analysis: o?.analysis ?? null, lines: o?.lines ?? [] }; }), students);
  // Pages showing a student's name / roll without printed labels: remember where, so masking hides it.
  for (const [no, who] of identities) {
    if (!who.boxes.length) continue;
    const p = byNo.get(no)!; const o = p.ocr as unknown as PageOcr;
    if (!o?.analysis) continue;
    await prisma.scanPage.update({ where: { id: p.id }, data: { ocr: { ...o, analysis: { ...o.analysis, identityBoxes: [...(o.analysis.identityBoxes ?? []), ...who.boxes] } } as never } });
  }
  // Supplementary booklets belong to a main answer booklet: their pages join the main booklet whose number they give
  // (validated: the printed main booklet number must match). Without that booklet they stay a separate, tracked
  // copy awaiting association — never a new student on their own.
  const suppOf = (g: (typeof groups)[number]) => (g.cover as (CoverAnalysis & { supplementary?: { serial: string | null; mainBookNo: string | null } }) | null)?.supplementary;
  for (const g of [...groups]) {
    const sp = suppOf(g);
    if (!sp?.mainBookNo) continue;
    const main = groups.find((x) => x !== g && !suppOf(x) && x.cover?.fields.copyNo && normId(x.cover.fields.copyNo.value) === normId(sp.mainBookNo!));
    if (main) { main.pages.push(...g.pages); groups.splice(groups.indexOf(g), 1); (main as { supplements?: string[] }).supplements = [...((main as { supplements?: string[] }).supplements ?? []), sp.serial ?? "?"]; }
  }
  let seq = 0;
  for (const g of groups) {
    seq++;
    const gp = g.pages.map((n) => byNo.get(n)!);
    const c = await prisma.answerCopy.create({
      data: { batchId, collegeId: batch.collegeId, examSubjectId: batch.examSubjectId, seq, detected: (g.cover ? { fields: g.cover.fields, signals: g.cover.signals, coverPage: gp[0].pageNo, startedBy: g.startedBy, docType: g.cover.docType ?? null, template: g.cover.template ?? null, ...(suppOf(g) ? { supplementary: suppOf(g) } : {}), ...((g as { supplements?: string[] }).supplements ? { supplementsLinked: (g as { supplements?: string[] }).supplements } : {}), ...(g.cover.corrections ? { corrections: g.cover.corrections } : {}) } : { fields: {}, signals: [], noCover: true }) as never, copyNo: g.cover?.fields.copyNo?.value ?? null, pageCount: gp.length, status: "NEEDS_VERIFICATION" },
    });
    await prisma.scanPage.updateMany({ where: { id: { in: gp.map((p) => p.id) } }, data: { copyId: c.id } });
    for (let i = 0; i < gp.length; i++) await prisma.scanPage.update({ where: { id: gp[i].id }, data: { orderInCopy: i + 1 } });
  }
}

// ─────────────────────────── 2. Validation & verification requests ───────────────────────────

type Confirm = { identity?: { by: string; at: string }; copyNo?: { by: string; at: string }; separation?: { by: string; at: string }; excluded?: { by: string; at: string; reason: string } };
type NewIssue = { key: string; type: string; message: string; copyId?: string | null; studentId?: string | null; pages: number[]; detected?: unknown; expected?: unknown; suggestion?: unknown };

/**
 * Cross-checks every separated copy against the student records and the copy-number register and
 * writes specific, student-level verification requests. Only uncertain or conflicting records are
 * flagged; a copy is auto-matched only when the evidence agrees. Re-run after every correction.
 */
/**
 * Adds a student found on a cover or in the register to the student list, without asking, when the
 * details are reliable. Never invents details: a missing enrollment number gets a PENDING placeholder.
 * Returns null (and a reason) when it is not safe to create — the uploader is then asked instead.
 */
async function autoRegister(batch: { id: string; code: string; collegeId: string; sectionId: string }, subjectId: string, d: { name?: string | null; rollNo?: string | null; enrollmentNo?: string | null }, source: string) {
  const rollNo = (d.rollNo ?? "").toUpperCase().replace(/[\s]+/g, "");
  const name = (d.name ?? "").replace(/[^A-Za-z\u0900-\u097F.'\s-]/g, " ").replace(/\s+/g, " ").trim();
  const enrol = (d.enrollmentNo ?? "").toUpperCase().replace(/\s+/g, "");
  if (!/\d/.test(rollNo) || rollNo.length < 3 || name.replace(/[^A-Za-z\u0900-\u097F]/g, "").length < 3) return { student: null, reason: "roll number or name not clear" } as const;
  const existing = await prisma.student.findFirst({ where: { collegeId: batch.collegeId, rollNo } });
  if (existing) {
    // Same roll number + same name in another section of the same class (sections often sit the exam together
    // and their copies come in one bundle): it is the same student — link, never create a duplicate.
    const batchClass = (await prisma.section.findUniqueOrThrow({ where: { id: batch.sectionId } })).classId;
    const sameClass = existing.sectionId === batch.sectionId || existing.classId === batchClass;
    if (!sameClass || nameSimilarity(existing.name, name) < (existing.sectionId === batch.sectionId ? 0.75 : 0.85)) return { student: null, reason: "roll number belongs to someone else" } as const;
    if (!existing.subjectIds.includes(subjectId)) return { student: await prisma.student.update({ where: { id: existing.id }, data: { subjectIds: { push: subjectId } } }), created: false } as const;
    return { student: existing, created: false } as const;
  }
  const enrollOk = /\d/.test(enrol) && enrol.length >= 5 && !(await prisma.student.findUnique({ where: { enrollmentNo: enrol } }));
  const sec = await prisma.section.findUniqueOrThrow({ where: { id: batch.sectionId } });
  const cls = await prisma.classGroup.findUniqueOrThrow({ where: { id: sec.classId } });
  const student = await prisma.student.create({ data: {
    collegeId: batch.collegeId, name, rollNo,
    enrollmentNo: enrollOk ? enrol : `PENDING-${batch.collegeId.slice(-6).toUpperCase()}-${rollNo}`,
    courseId: cls.courseId, branchId: cls.branchId, classId: cls.id, sectionId: sec.id, year: cls.year, semester: cls.semester, subjectIds: [subjectId],
  } });
  await audit(prisma, { collegeId: batch.collegeId, action: "STUDENT_AUTO_REGISTERED", entityType: "Student", entityId: student.id, summary: `${student.name} (Roll Number ${student.rollNo}) automatically registered from ${source} in batch ${batch.code}${enrollOk ? "" : " — enrollment number to be completed"}` });
  return { student, created: true } as const;
}

export async function validateBatch(batchId: string, resolution?: { by: string; text: string }) {
  const batch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: batch.examSubjectId } });
  const subject = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
  const students = await prisma.student.findMany({ where: { sectionId: batch.sectionId, subjectIds: { has: es.subjectId } } });
  const allCollege = await prisma.student.findMany({ where: { collegeId: batch.collegeId }, select: { id: true, rollNo: true, enrollmentNo: true, name: true, sectionId: true, classId: true } });
  const batchClassId = (await prisma.section.findUniqueOrThrow({ where: { id: batch.sectionId } })).classId;
  const sectionName = new Map((await prisma.section.findMany({ where: { classId: batchClassId } })).map((x) => [x.id, x.name]));
  const otherSectionNote = new Map<string, string>(); // copy id -> note shown on the copy
  const copies = await prisma.answerCopy.findMany({ where: { batchId }, orderBy: { seq: "asc" } });
  const pages = await prisma.scanPage.findMany({ where: { batchId, excludedReason: null }, orderBy: [{ copyId: "asc" }, { orderInCopy: "asc" }] });
  const mapping = await prisma.mappingEntry.findMany({ where: { batchId } });
  const absentees = await prisma.batchAbsentee.findMany({ where: { batchId } });
  const absentSet = new Set(absentees.map((a) => a.studentId));
  const byRoll = new Map(students.map((s) => [normId(s.rollNo), s]));
  const byEnrol = new Map(students.map((s) => [normId(s.enrollmentNo), s]));
  const issues: NewIssue[] = [];
  const autoReg = await getSetting("autoRegisterStudents", batch.collegeId);
  const autoRegistered = new Set<string>();
  const registerRecovered = new Set<string>(); // copies identified through the attendance sheet / register

  // Register rows → students (unknown students are registered automatically). A row is used to create a
  // student only when its roll number has the same shape as most rows (e.g. BU2026131 → AA9999999): a roll
  // number the OCR garbled ("u2026135") is never stored. A garbled enrollment number is left pending.
  const shape = (v: string | null) => (v ?? "").toUpperCase().replace(/\s+/g, "").replace(/[A-Z]/g, "A").replace(/\d/g, "9");
  const commonShape = (vals: (string | null)[]) => { const n = new Map<string, number>(); for (const v of vals) if (v) n.set(shape(v), (n.get(shape(v)) ?? 0) + 1); const top = [...n].sort((a, b) => b[1] - a[1])[0]; return top && top[1] >= 3 && top[1] / vals.filter(Boolean).length >= 0.6 ? top[0] : null; };
  const rollShape = commonShape(mapping.map((m) => m.rollNo)), enrolShape = commonShape(mapping.map((m) => m.enrollmentNo));
  const cleanName = (n: string | null) => { let w = (n ?? "").replace(/[^A-Za-z\u0900-\u097F.'\s-]/g, " ").split(/\s+/).filter((x) => /[A-Za-z\u0900-\u097F]{1,}/.test(x));
    while (w.length > 2 && /^[a-z]/.test(w[0]) && w.slice(1).filter((x) => /^[A-Z]/.test(x)).length >= 2) w = w.slice(1);
    return w.map((x) => (x.length > 1 && /^[a-z]/.test(x) ? x[0].toUpperCase() + x.slice(1) : x)).join(" ").replace(/\s+\./g, ".").trim(); };
  for (const m of mapping) {
    const s = (m.rollNo && byRoll.get(normId(m.rollNo))) || (m.enrollmentNo && byEnrol.get(normId(m.enrollmentNo))) || null;
    if (s && m.studentId !== s.id) await prisma.mappingEntry.update({ where: { id: m.id }, data: { studentId: s.id } });
    m.studentId = s?.id ?? null;
    // No common roll-number shape (a handwritten register read poorly): students are registered from the covers instead.
    if (!s && autoReg && rollShape && shape(m.rollNo) === rollShape) {
      const row = { name: cleanName(m.name), rollNo: m.rollNo, enrollmentNo: !enrolShape || shape(m.enrollmentNo) === enrolShape ? m.enrollmentNo : null };
      const r = await autoRegister(batch, es.subjectId, row, "the copy number register");
      if (r.student) {
        const st = r.student; if (!students.some((x) => x.id === st.id)) students.push(st);
        byRoll.set(normId(st.rollNo), st); byEnrol.set(normId(st.enrollmentNo), st);
        if (!allCollege.some((x) => x.id === st.id)) allCollege.push(st);
        if (r.created) autoRegistered.add(st.id);
        await prisma.mappingEntry.update({ where: { id: m.id }, data: { studentId: st.id } });
        m.studentId = st.id;
        continue;
      }
    }
    // A row whose roll number the OCR garbled is not raised on its own: the answer sheet with that copy number
    // already asks the uploader to identify the student, showing this row.
    if (!s && autoReg && (!rollShape || shape(m.rollNo) !== rollShape)) continue;
    if (!s) issues.push({ key: `MAP_UNKNOWN:${m.id}`, type: "REGISTER_UNKNOWN_STUDENT", pages: [], message: `Row ${m.rowNo} of the copy number register lists Roll Number ${m.rollNo ?? "(blank)"}${m.name ? ` (${m.name})` : ""}, who is not a registered student of this class and subject. Please correct the register entry or the student records.`, detected: { rollNo: m.rollNo, name: m.name, copyNo: m.copyNo } });
  }
  const mapByStudent = new Map(mapping.filter((m) => m.studentId).map((m) => [m.studentId!, m]));
  const mapByCopyNo = new Map(mapping.filter((m) => m.copyNo).map((m) => [normId(m.copyNo), m]));
  const copyNoCount = new Map<string, number>();
  for (const m of mapping) if (m.copyNo) copyNoCount.set(normId(m.copyNo), (copyNoCount.get(normId(m.copyNo)) ?? 0) + 1);
  for (const [cn, n] of copyNoCount) if (n > 1) issues.push({ key: `MAP_DUPCOPY:${cn}`, type: "REGISTER_DUPLICATE_COPY_NO", pages: [], message: `Copy Number ${cn} appears ${n} times in the copy number register. Each answer book must have a unique copy number. Please correct the register.` });

  const qp = batch.questionPaperId ? await prisma.questionPaper.findUnique({ where: { id: batch.questionPaperId } }) : null;
  const qpDet = (qp?.detected ?? {}) as { subject?: string; meta?: { title?: string } | null };
  const paperTitle = qpDet.meta?.title ?? qpDet.subject ?? null;
  const studentOfCopy = new Map<string, string>();
  const studentLabel = (id: string) => { const s = students.find((x) => x.id === id) ?? allCollege.find((x) => x.id === id); return s ? `${s.name} (Roll Number ${s.rollNo})` : "the student"; };

  for (const c of copies) {
    const cp = pages.filter((p) => p.copyId === c.id);
    const nums = cp.map((p) => p.pageNo);
    const where = range(nums);
    const conf = (c.confirmations ?? {}) as Confirm;
    const det = (c.detected ?? {}) as { fields?: CoverFields; noCover?: boolean };
    const f = det.fields ?? {};
    if (conf.excluded) continue;

    // A supplementary booklet whose main booklet is not in this batch.
    const supp = (det as { supplementary?: { serial: string | null; mainBookNo: string | null } }).supplementary;
    if (supp) issues.push({ key: `SUPP:${c.id}`, type: "SUPPLEMENTARY_UNLINKED", copyId: c.id, pages: nums, message: `Supplementary booklet ${supp.serial ?? ""} (${where}) ${supp.mainBookNo ? `belongs to main answer book ${supp.mainBookNo}, which is not in this batch` : "does not show a readable main answer book number"}. Join it to the right answer sheet, or confirm it is a standalone practical answer sheet.`, detected: { ...supp } });
    // The paper title on the cover differs from the question paper of this batch.
    const coverTitle = f.paperTitle?.value;
    if (coverTitle && paperTitle && paperTitlesDiffer(coverTitle, paperTitle)) {
      issues.push({ key: `PAPER:${c.id}`, type: "PAPER_MISMATCH", copyId: c.id, pages: nums, message: `The cover of ${where} names the paper "${coverTitle}", but this batch's question paper is "${paperTitle}". Check that the sheet belongs to this paper.`, detected: { paperTitle: coverTitle }, expected: { paperTitle } });
    }
    // Separation checks.
    if (det.noCover && !conf.identity) issues.push({ key: `NOCOVER:${c.id}`, type: "NO_COVER_PAGE", copyId: c.id, pages: nums, message: `Scanned ${where} do not start with an answer-sheet cover page, so they could not be linked to a student. Merge them into the correct answer sheet, identify the student, or mark them as not part of any answer sheet.` });
    if (!conf.separation) {
      for (const p of cp.slice(1)) {
        const a = (p.ocr as unknown as PageOcr | null)?.analysis;
        if (a?.possibleCover) issues.push({ key: `SEP:${c.id}:${p.pageNo}`, type: "POSSIBLE_NEW_SHEET", copyId: c.id, pages: [p.pageNo], message: `A possible new answer sheet begins on page ${p.pageNo}. Please verify the copy separation.`, detected: { signals: a.signals, fields: a.fields }, suggestion: { action: "SPLIT", atPage: p.pageNo } });
      }
      const labels = cp.map((p) => (p.ocr as unknown as PageOcr | null)?.analysis?.pageLabel).filter((n): n is number => typeof n === "number");
      if (labels.length >= 2) {
        const seen = new Set<number>();
        const dups = labels.filter((n) => (seen.has(n) ? true : (seen.add(n), false)));
        const max = Math.max(...labels);
        const missing = Array.from({ length: max - 1 }, (_, i) => i + 2).filter((n) => !seen.has(n));
        const who = c.studentId ? `the answer sheet of ${studentLabel(c.studentId)}` : `the answer sheet on scanned ${where}`;
        if (missing.length) issues.push({ key: `MISSING:${c.id}`, type: "MISSING_PAGES", copyId: c.id, pages: nums, message: `${who[0].toUpperCase()}${who.slice(1)} appears to be missing answer page${missing.length > 1 ? "s" : ""} ${missing.join(", ")} (scanned ${where}). Re-upload the affected pages or confirm the sheet is complete.`, detected: { pageLabels: labels } });
        if (dups.length) issues.push({ key: `DUPPAGE:${c.id}`, type: "DUPLICATE_PAGES", copyId: c.id, pages: nums, message: `Answer page${dups.length > 1 ? "s" : ""} ${[...new Set(dups)].join(", ")} of ${who} appear more than once. This usually means two answer sheets are joined together, or a page was scanned twice. Remove the duplicate scan or confirm.`, detected: { pageLabels: labels } });
      }
    }

    // Identity.
    let sid: string | null = conf.identity ? c.studentId : null;
    if (!conf.identity && !det.noCover) {
      const roll = f.rollNo, enrol = f.enrollmentNo, name = f.name;
      // A register read poorly (no common roll-number shape) is trusted for a copy number only when the name agrees too.
      const regExact = c.copyNo ? mapByCopyNo.get(normId(c.copyNo)) : undefined;
      const regByCopy = regExact && (rollShape || (name && regExact.name && nameSimilarity(name.value, regExact.name) >= 0.7)) ? regExact : undefined;
      const sByRoll = roll ? byRoll.get(normId(roll.value)) : undefined;
      const sByEnrol = enrol ? byEnrol.get(normId(enrol.value)) : undefined;
      let s = sByRoll ?? sByEnrol;
      // A student is linked only on evidence the page itself confirms: the number that matched was read clearly
      // (a value only Gemini read has low confidence), or the copy register says so, or the name OCR read clearly
      // agrees. A match resting only on Gemini's reading is never linked automatically — the uploader confirms it.
      const regConfirms = (st?: { id: string } | null) => !!st && !!regByCopy?.studentId && regByCopy.studentId === st.id;
      const confirmedFor = (st: { id: string; name: string; rollNo: string; enrollmentNo: string }) =>
        (roll && normId(st.rollNo) === normId(roll.value) && roll.conf >= 0.6) ||
        (enrol && normId(st.enrollmentNo) === normId(enrol.value) && enrol.conf >= 0.6) ||
        regConfirms(st) || (!!name && name.conf >= 0.7 && nameSimilarity(name.value, st.name) >= 0.85);
      const cand = s ?? allCollege.find((x) => (roll && normId(x.rollNo) === normId(roll.value)) || (enrol && normId(x.enrollmentNo) === normId(enrol.value)));
      if (cand && !confirmedFor(cand)) {
        issues.push({ key: `UNVERIFIED:${c.id}`, type: "LOW_CONFIDENCE", copyId: c.id, pages: nums, detected: f,
          message: `${name?.value ? `"${name.value}", ` : ""}Roll Number ${roll?.value ?? enrol?.value} on scanned ${where} was read only by Gemini — the OCR of the page does not confirm it${name && name.conf >= 0.7 ? ` (OCR reads the name as "${name.value}")` : ""}. Please confirm the student.`,
          suggestion: { studentId: cand.id, label: `${cand.name} (Roll Number ${cand.rollNo})`, reason: "read by Gemini only" } });
        continue;
      }
      // Same exam, another subject: the roll number already belongs to a student of this section who was
      // created from an earlier subject's cover (or the student list) but is not yet registered for this
      // subject. When the name agrees (or the roll number was read clearly) it is the same student — the
      // subject is added to that student, so all subjects end up on one consolidated marksheet.
      if (!s && (roll || enrol)) {
        // The same student: same roll / enrollment number in this section, or in another section of the same class
        // (sections often write the exam together), where the name must match closely too.
        const same = allCollege.find((x) => (x.sectionId === batch.sectionId || x.classId === batchClassId) && ((roll && normId(x.rollNo) === normId(roll.value)) || (enrol && normId(x.enrollmentNo) === normId(enrol.value))));
        const otherSec = !!same && same.sectionId !== batch.sectionId;
        const nameOk = name ? nameSimilarity(name.value, same?.name ?? "") >= (otherSec ? 0.85 : 0.8) : !otherSec && (roll?.conf ?? enrol?.conf ?? 0) >= 0.85;
        if (same && nameOk) {
          const cur = await prisma.student.findUniqueOrThrow({ where: { id: same.id } });
          const full = cur.subjectIds.includes(es.subjectId) ? cur : await prisma.student.update({ where: { id: same.id }, data: { subjectIds: { push: es.subjectId } } });
          if (otherSec) otherSectionNote.set(c.id, `Registered in Section ${sectionName.get(same.sectionId) ?? "?"}`);
          students.push(full); byRoll.set(normId(full.rollNo), full); byEnrol.set(normId(full.enrollmentNo), full);
          if (full !== cur) await audit(prisma, { collegeId: batch.collegeId, action: "STUDENT_SUBJECT_ADDED", entityType: "Student", entityId: full.id, summary: `${subject.code} added to ${full.name} (Roll Number ${full.rollNo}) — same roll number found on answer sheet ${c.seq} of batch ${batch.code}` });
          s = full;
        }
      }
      const suggestStudent = regByCopy?.studentId ? { studentId: regByCopy.studentId, label: studentLabel(regByCopy.studentId), reason: `Copy Number ${c.copyNo} is registered to this student in the copy number register` } : undefined;

      if (!roll && !enrol) {
        // No roll number (handwritten boxes are the hardest field to read). The attendance sheet / register
        // fills the gap: the printed copy number of this sheet — read reliably — finds its row there, allowing
        // for the usual slips in the register's handwritten booklet numbers when the name agrees too.
        // The student (name, roll, enrollment) then comes from the register row.
        const reg = c.copyNo ? registerRowForCopy(mapping, c.copyNo, name?.value) : undefined;
        const regTaken = reg?.studentId ? copies.some((o) => o.id !== c.id && studentOfCopy.get(o.id) === reg.studentId) : true;
        // Otherwise, a name was read (e.g. plain sheets with only the name written at the top):
        // a clear, unique match with a student of this section/subject links the sheet; a close one is suggested.
        const ranked = name ? students.map((x) => ({ x, sim: nameSimilarity(name.value, x.name) })).sort((a, b) => b.sim - a.sim) : [];
        const best = ranked[0], second = ranked[1];
        const taken = best ? copies.some((o) => o.id !== c.id && studentOfCopy.get(o.id) === best.x.id) : false;
        if (reg?.studentId && !regTaken) { sid = reg.studentId; registerRecovered.add(c.id); }
        else if (best && best.sim >= 0.92 && (!second || second.sim < best.sim - 0.1) && !taken) sid = best.x.id;
        else issues.push({ key: `NOROLL:${c.id}`, type: "ROLL_NOT_DETECTED", copyId: c.id, pages: nums, message: reg && !reg.studentId ? `The roll number on scanned ${where} could not be read. The attendance sheet row with the same copy number (${c.copyNo}) reads "${reg.name ?? "?"}", Roll Number "${reg.rollNo ?? "?"}", which is unclear. Please identify the student.` : name ? `No roll number was found on scanned ${where}; the name reads "${name.value}". Please identify the student.` : `The roll number on scanned ${where} could not be detected. Please identify the student.`, detected: f, suggestion: best && best.sim >= 0.75 && !taken ? { studentId: best.x.id, label: studentLabel(best.x.id), reason: `the name "${name!.value}" matches this student` } : reg && !reg.studentId ? { newName: cleanName(reg.name) } : suggestStudent });
      } else if (!s) {
        const other = allCollege.find((x) => normId(x.rollNo) === normId(roll?.value) || normId(x.enrollmentNo) === normId(enrol?.value));
        let registeredNow = false;
        if (!other && autoReg) {
          // Not in the student list at all: register the student from the cover (the register row, when
          // there is one for this roll number / copy number, fills in what the cover lacks).
          const regRow = mapping.find((m) => roll && m.rollNo && normId(m.rollNo) === normId(roll.value)) ?? regByCopy;
          const conflictReg = regByCopy && regByCopy.rollNo && roll && normId(regByCopy.rollNo) !== normId(roll.value);
          // Clear enough to create the student: a confident roll / enrollment reading, a register row, or a clearly read
          // name together with a well-formed number (letters + at least 4 digits, e.g. MS2026002 / R238105230003).
          const idv = (roll?.value ?? enrol?.value ?? "").replace(/\s/g, "");
          const wellFormed = /^[A-Z]{0,4}\d{4,}[A-Z0-9]*$/i.test(idv) && (name?.conf ?? 0) >= 0.75;
          const clear = (roll?.conf ?? enrol?.conf ?? 0) >= 0.6 || !!regRow || wellFormed;
          if (!conflictReg && clear) {
            const r = await autoRegister(batch, es.subjectId, { name: name?.value ?? regRow?.name, rollNo: roll?.value ?? regRow?.rollNo ?? enrol?.value, enrollmentNo: enrol?.value ?? regRow?.enrollmentNo }, "an answer-sheet cover");
            if (r.student) {
              const st = r.student;
              students.push(st); allCollege.push(st); byRoll.set(normId(st.rollNo), st); byEnrol.set(normId(st.enrollmentNo), st);
              if (r.created) autoRegistered.add(st.id);
              sid = st.id;
              registeredNow = true;
            }
          }
        }
        if (registeredNow) { /* linked to the newly registered student */ }
        else if (!other) {
          // Could not be registered safely (unclear or conflicting details): ask the uploader.
          const nm = name?.value?.trim();
          issues.push({
            key: `NEWSTUDENT:${c.id}`, type: "NEW_STUDENT", copyId: c.id, pages: nums, detected: f,
            message: `${nm ? `${nm} (Roll Number ${roll?.value ?? enrol?.value})` : `Roll Number ${roll?.value ?? enrol?.value}`} on scanned ${where} is not in the student list yet. Check the details read from the cover and add the student.`,
            suggestion: { newStudent: { name: nm ?? "", rollNo: roll?.value ?? "", enrollmentNo: enrol?.value ?? "" }, ...(suggestStudent ?? {}) },
          });
          continue;
        }
        if (!registeredNow && other) {
          const sameSection = other.sectionId === batch.sectionId;
          issues.push({
            key: `UNKNOWN:${c.id}`, type: "UNKNOWN_STUDENT", copyId: c.id, pages: nums, detected: f,
            // Same section, different name on the cover: most likely the same student — one click links it and adds the subject.
            suggestion: sameSection ? { studentId: other.id, label: `${other.name} (Roll Number ${other.rollNo})`, reason: "same roll number in this section; the name on the cover differs" } : suggestStudent,
            message: sameSection ? `Roll Number ${roll?.value ?? enrol?.value} on scanned ${where} belongs to ${other.name}, but the name on the cover reads "${name?.value ?? "—"}". If it is the same student, link the copy — ${subject.name} will be added to the student.` : other ? `Roll Number ${roll?.value ?? enrol?.value} on scanned ${where} belongs to ${other.name} of another section. Please verify the student or the batch.` : `Roll Number ${roll?.value ?? enrol?.value} read on scanned ${where} does not match any registered student of this class and subject. Please select the correct student.`,
          });
        }
      } else {
        sid = s.id;
        const reg = mapByStudent.get(s.id);
        const nameSim = name ? nameSimilarity(name.value, s.name) : 0;
        const corroborated = !!(reg?.copyNo && c.copyNo && normId(reg.copyNo) === normId(c.copyNo)) || nameSim >= 0.9;
        if (name && nameSim < 0.8) issues.push({ key: `NAME:${c.id}`, type: "NAME_MISMATCH", copyId: c.id, studentId: s.id, pages: nums, message: `Please verify the answer sheet belonging to Roll Number ${s.rollNo}. The detected student name ("${name.value}") does not match the registered student name ("${s.name}").`, detected: { name: name.value, rollNo: roll?.value }, expected: { name: s.name, rollNo: s.rollNo }, suggestion: { studentId: s.id, label: studentLabel(s.id) } });
        else if (roll && roll.conf < 0.85 && !corroborated) issues.push({ key: `LOWCONF:${c.id}`, type: "LOW_CONFIDENCE", copyId: c.id, studentId: s.id, pages: nums, message: `The handwritten roll number on scanned ${where} was read as ${roll.value}, but the reading is uncertain (${Math.round(roll.conf * 100)}% confidence) and nothing else confirms it. Please confirm the student.`, detected: f, suggestion: { studentId: s.id, label: studentLabel(s.id) } });
        if (f.subjectCode && normId(f.subjectCode.value) !== normId(subject.code)) issues.push({ key: `SUBJ:${c.id}`, type: "SUBJECT_MISMATCH", copyId: c.id, studentId: s.id, pages: nums, message: `The answer sheet of Roll Number ${s.rollNo} (${where}) shows subject code ${f.subjectCode.value}, but this batch is for ${subject.name} (${subject.code}). Please check that the sheet belongs to this batch.`, detected: { subjectCode: f.subjectCode.value }, expected: { subjectCode: subject.code } });
      }
    }
    if (sid) studentOfCopy.set(c.id, sid);

    // Copy number against the register.
    if (sid && !conf.copyNo && mapping.length) {
      const s = students.find((x) => x.id === sid);
      let reg = mapByStudent.get(sid);
      // A register row whose roll number could not be read: the sheet's copy number (and the name) find it, and
      // the row is linked to this student — so a student identified by the uploader is "in the register" too.
      if (!reg && c.copyNo) {
        const row = registerRowForCopy(mapping.filter((m) => !m.studentId), c.copyNo, s?.name ?? f.name?.value);
        if (row) { await prisma.mappingEntry.update({ where: { id: row.id }, data: { studentId: sid } }); row.studentId = sid; mapByStudent.set(sid, row); reg = row; }
      }
      if (reg?.attendance === "ABSENT") issues.push({ key: `ABSENTPRESENT:${c.id}`, type: "MARKED_ABSENT_BUT_FOUND", copyId: c.id, studentId: sid, pages: nums, message: `Roll Number ${s?.rollNo} is marked absent in the copy number register, but an answer sheet for this student was found on scanned ${where}. Please verify.` });
      else if (!reg) issues.push({ key: `NOTINREG:${c.id}`, type: "NOT_IN_REGISTER", copyId: c.id, studentId: sid, pages: nums, message: `Roll Number ${s?.rollNo} (${s?.name}) has an answer sheet on scanned ${where}, but is not listed in the copy number register. Please verify the register.` });
      else if (!c.copyNo) issues.push({ key: `NOCOPYNO:${c.id}`, type: "COPY_NO_NOT_DETECTED", copyId: c.id, studentId: sid, pages: nums, message: `The copy number on the answer sheet of Roll Number ${s?.rollNo} (${where}) could not be read. The register lists Copy Number ${reg.copyNo}. Please confirm or correct it.`, expected: { copyNo: reg.copyNo }, suggestion: { copyNo: reg.copyNo } });
      // The sheet's own copy number is printed and read clearly; the register's is handwritten. One or two
      // look-alike slips in the register's number are expected and not raised.
      else if (reg.copyNo && normId(reg.copyNo) !== normId(c.copyNo) && !((f.copyNo?.conf ?? 0) >= 0.85 && copyNoDistance(c.copyNo, reg.copyNo) <= 2)) issues.push({ key: `COPYNO:${c.id}`, type: "COPY_NO_MISMATCH", copyId: c.id, studentId: sid, pages: nums, message: `Copy Number ${c.copyNo} does not match the uploaded copy number register. Roll Number ${s?.rollNo} is registered with Copy Number ${reg.copyNo}. Please verify and correct it.`, detected: { copyNo: c.copyNo }, expected: { copyNo: reg.copyNo }, suggestion: { copyNo: reg.copyNo } });
    }
  }

  // Duplicates.
  const seenStudent = new Map<string, string>();
  for (const c of copies) {
    const sid = studentOfCopy.get(c.id);
    if (!sid) continue;
    if (seenStudent.has(sid)) {
      const first = copies.find((x) => x.id === seenStudent.get(sid))!;
      issues.push({ key: `DUPSTUDENT:${c.id}`, type: "DUPLICATE_STUDENT", copyId: c.id, studentId: sid, pages: pages.filter((p) => p.copyId === c.id).map((p) => p.pageNo), message: `Two answer sheets are linked to ${studentLabel(sid)}: answer sheet ${first.seq} and answer sheet ${c.seq}. Please select the correct student for one of them, or merge them if they are one answer sheet.` });
    } else seenStudent.set(sid, c.id);
  }
  const copyNos = new Map<string, number[]>();
  for (const c of copies) if (c.copyNo && !((c.confirmations ?? {}) as Confirm).excluded) copyNos.set(normId(c.copyNo), [...(copyNos.get(normId(c.copyNo)) ?? []), c.seq]);
  for (const [cn, seqs] of copyNos) if (seqs.length > 1) issues.push({ key: `DUPCOPYNO:${cn}`, type: "DUPLICATE_COPY_NO", pages: [], message: `Copy Number ${cn} was read on more than one answer sheet (answer sheets ${seqs.join(", ")}). Please correct the copy numbers.` });

  // Registered students without an answer sheet.
  const matched = new Set(studentOfCopy.values());
  for (const s of students) {
    if (matched.has(s.id) || absentSet.has(s.id)) continue;
    const reg = mapByStudent.get(s.id);
    if (reg?.attendance === "ABSENT") { await prisma.batchAbsentee.create({ data: { batchId, studentId: s.id, reason: "Absent as per the copy number register", markedBy: "SYSTEM" } }).catch(() => undefined); continue; }
    issues.push({ key: `NOCOPY:${s.id}`, type: "NO_ANSWER_SHEET", studentId: s.id, pages: [], message: `The registered student with Roll Number ${s.rollNo} (${s.name}) has no matched answer sheet. Please check the uploaded documents${reg?.copyNo ? ` for Copy Number ${reg.copyNo}` : ""}, or mark the student absent.`, expected: { rollNo: s.rollNo, name: s.name, copyNo: reg?.copyNo } });
  }

  // Requests the uploader already confirmed as correct are not raised again.
  const ack = new Set(batch.acknowledged);
  for (let k = issues.length - 1; k >= 0; k--) if (ack.has(issues[k].key)) issues.splice(k, 1);

  // Save copy links and statuses.
  const issueByCopy = new Set(issues.filter((i) => i.copyId).map((i) => i.copyId!));
  for (const c of copies) {
    const sid = studentOfCopy.get(c.id) ?? (((c.confirmations ?? {}) as Confirm).identity ? c.studentId : null);
    const conf = (c.confirmations ?? {}) as Confirm;
    const status = conf.excluded ? "VERIFIED" : issueByCopy.has(c.id) || !sid ? "NEEDS_VERIFICATION" : conf.identity ? "VERIFIED" : "MATCHED";
    const det = (c.detected ?? {}) as Record<string, unknown>;
    const auto = !!sid && autoRegistered.has(sid);
    // A student linked from another section of the class (however they were matched) is marked on the copy.
    const linked = sid ? allCollege.find((x) => x.id === sid) : undefined;
    const note = otherSectionNote.get(c.id) ?? (linked && linked.sectionId !== batch.sectionId ? `Registered in Section ${sectionName.get(linked.sectionId) ?? "?"}` : null);
    const detPatch: Record<string, unknown> = { ...(auto ? { autoRegistered: true } : {}), ...(registerRecovered.has(c.id) ? { fromRegister: true } : {}), ...(note !== ((det as Record<string, unknown>).sectionNote ?? null) ? { sectionNote: note } : {}) };
    const changed = Object.keys(detPatch).some((k) => (det as Record<string, unknown>)[k] !== detPatch[k]);
    if (c.studentId !== sid || c.status !== status || changed) await prisma.answerCopy.update({ where: { id: c.id }, data: { studentId: sid, status, ...(changed ? { detected: { ...det, ...detPatch } as never } : {}) } });
  }

  // Keep open issues stable; close ones that no longer apply (with who/what), add new ones.
  const open = await prisma.verificationIssue.findMany({ where: { batchId, status: "OPEN" } });
  const openByKey = new Map(open.map((o) => [(o.suggestion as { _key?: string } | null)?._key ?? o.id, o]));
  const newKeys = new Set(issues.map((i) => i.key));
  for (const o of open) {
    const k = (o.suggestion as { _key?: string } | null)?._key ?? o.id;
    if (!newKeys.has(k)) await prisma.verificationIssue.update({ where: { id: o.id }, data: { status: "RESOLVED", resolution: resolution?.text ?? "No longer applies after re-checking", resolvedBy: resolution?.by ?? "SYSTEM", resolvedAt: new Date() } });
  }
  for (const i of issues) {
    const ex = openByKey.get(i.key);
    const data = { type: i.type, message: i.message, copyId: i.copyId ?? null, studentId: i.studentId ?? null, pages: i.pages, detected: (i.detected ?? null) as never, expected: (i.expected ?? null) as never, suggestion: { ...(i.suggestion as object | undefined), _key: i.key } as never };
    if (ex) await prisma.verificationIssue.update({ where: { id: ex.id }, data });
    else await prisma.verificationIssue.create({ data: { batchId, ...data } });
  }
  return { open: issues.length };
}

// ─────────────────────────── 3. Masking & anonymous IDs ───────────────────────────

/** Default redaction template for the cover page (normalised regions), configurable per university. */
export const DEFAULT_COVER_TEMPLATE: Box[] = [
  { x: 0.05, y: 0.215, w: 0.9, h: 0.245 }, // student particulars block (name, roll, enrolment, signature)
  { x: 0.66, y: 0.10, w: 0.30, h: 0.085 }, // copy number / barcode box
];

/**
 * Step 7: writes, for every verified copy, the original multi-page PDF and a separate permanently
 * redacted evaluation PDF (images only — no text, layers or metadata to recover), and assigns the
 * anonymous evaluation ID (BU-COPY-000001…).
 */
export async function maskCopy(copyId: string, userId: string | null, regionsOverride?: Record<number, Box[]>) {
  const c = await prisma.answerCopy.findUniqueOrThrow({ where: { id: copyId } });
  const pages = await prisma.scanPage.findMany({ where: { copyId, excludedReason: null }, orderBy: { orderInCopy: "asc" } });
  const st = await storage();
  const template = await getSetting("coverTemplate", c.collegeId);
  const originals: { png: Buffer; width: number; height: number }[] = [];
  const masked: { png: Buffer; width: number; height: number }[] = [];
  const regionsUsed: Record<number, Box[]> = {};
  // Safety net: wherever the student's own roll / enrollment number or name was read on ANY page
  // (e.g. written again at the top of page 3), hide that line too.
  const stu = c.studentId ? await prisma.student.findUnique({ where: { id: c.studentId } }) : null;
  const ownLines = (lines: OcrPage["lines"]): Box[] => {
    if (!stu) return [];
    const ids = [normId(stu.rollNo), normId(stu.enrollmentNo)].filter((x) => x.length >= 5);
    const k = stu.name.split(/\s+/).length;
    return lines.filter((l) => {
      if (ids.some((id) => normId(l.text).includes(id))) return true;
      const w = l.text.split(/\s+/);
      for (let j = 0; j + k <= w.length; j++) if (k >= 2 && nameSimilarity(w.slice(j, j + k).join(" "), stu.name) >= 0.85) return true;
      return false;
    }).map((l) => ({ x: Math.max(0, l.x - 0.01), y: Math.max(0, l.y - 0.006), w: Math.min(1, l.w + 0.03), h: l.h + 0.012 }));
  };
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const img = await prisma.storedFile.findUniqueOrThrow({ where: { id: p.imageFileId! } });
    const png = await st.get(img.storageKey);
    originals.push({ png, width: p.width ?? 1000, height: p.height ?? 1400 });
    const a = (p.ocr as unknown as PageOcr | null)?.analysis;
    let regions: Box[] = [...(a?.identityBoxes ?? [])];
    for (const v of Object.values(a?.fields ?? {})) if (v && ["name", "rollNo", "enrollmentNo", "copyNo"].some((k) => a?.fields[k as keyof CoverFields] === v)) regions.push(v.box);
    regions.push(...ownLines(((p.ocr as unknown as PageOcr | null)?.lines) ?? []));
    if (i === 0) regions.push(...(Array.isArray(template) ? template : DEFAULT_COVER_TEMPLATE));
    if (regionsOverride?.[i + 1]) regions = regionsOverride[i + 1];
    regionsUsed[i + 1] = regions;
    masked.push(regions.length ? await redactImage(png, regions) : { png, width: p.width ?? 1000, height: p.height ?? 1400 });
  }
  const anon = c.anonymousId ?? `BU-COPY-${String(await nextNumber(prisma, "BU-COPY")).padStart(6, "0")}`;
  const put = async (buf: Buffer, kind: string) => {
    const key = newKey(kind === "COPY_MASKED" ? "copies-masked" : "copies-original");
    await st.put(key, buf, "application/pdf");
    return prisma.storedFile.create({ data: { collegeId: c.collegeId, storageKey: key, fileName: `${kind === "COPY_MASKED" ? anon : `copy-${c.seq}`}.pdf`, mimeType: "application/pdf", sizeBytes: buf.length, sha256: sha256(buf), pageCount: pages.length, kind, refId: c.id, createdById: userId } });
  };
  const orig = c.originalFileId ? null : await put(await imagesToPdf(originals, `Answer sheet ${c.seq}`), "COPY_ORIGINAL");
  const mask = await put(await imagesToPdf(masked, anon), "COPY_MASKED");
  await prisma.answerCopy.update({ where: { id: c.id }, data: { anonymousId: anon, maskedFileId: mask.id, ...(orig ? { originalFileId: orig.id } : {}), maskRegions: regionsUsed as never, maskStatus: "DONE", pageCount: pages.length } });
  return anon;
}

export async function maskBatch(batchId: string, userId: string | null, progress: (p: number, m?: string) => Promise<void>) {
  const copies = await prisma.answerCopy.findMany({ where: { batchId }, orderBy: { seq: "asc" } });
  const usable = copies.filter((c) => !((c.confirmations ?? {}) as Confirm).excluded && c.studentId);
  for (let i = 0; i < usable.length; i++) {
    await maskCopy(usable[i].id, userId);
    await progress(((i + 1) / usable.length) * 100, `Preparing evaluation batch — hiding student details (${i + 1} of ${usable.length})…`);
  }
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "READY" } });
}

// ─────────────────────────── 4. Question paper OCR ───────────────────────────

export async function processPaper(paperId: string, progress: (pct: number, message?: string) => Promise<void> = async () => {}) {
  const paper = await prisma.questionPaper.findUniqueOrThrow({ where: { id: paperId } });
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: paper.examSubjectId } });
  await prisma.questionPaper.update({ where: { id: paperId }, data: { status: "PROCESSING" } });
  const src = await filePages(paper.fileId);
  await progress(5, `Question paper: preparing ${src.count} page${src.count === 1 ? "" : "s"}…`);
  const rendered = await src.render(1, src.count);
  // Read page by page so the screen can show "page 3 of 10" while it works (cached pages are instant).
  const oPages: OcrPage[] = [];
  let simulatedQ = false, providerQ = "";
  for (let i = 0; i < rendered.length; i++) {
    await progress(10 + (i / rendered.length) * 60, `Question paper: reading page ${i + 1} of ${rendered.length}…`);
    const r1 = await ocrPages([{ png: rendered[i].png, textLayer: rendered[i].text }], { collegeId: paper.collegeId, examId: es.examinationId, kind: "QUESTION_PAPER" });
    oPages.push(r1.pages[0]); simulatedQ = r1.simulated; providerQ = r1.provider;
  }
  const o = { pages: oPages, simulated: simulatedQ, provider: providerQ };
  const text = o.pages.map((p) => p.text).join("\n");
  await progress(75, "Question paper: finding sections, questions and marks…");
  // Gemini understands the paper's layout (instructions are not questions; OR / attempt-any-N choices);
  // the OCR-text rules are the fallback.
  let draft = parseQuestionPaper(text);
  let reader = "ocr-rules";
  // Code first: when the rules read a complete paper (every question has marks and text, and the total equals the
  // printed maximum) Gemini is not asked at all — no tokens, and no waiting on a busy or rate-limited key.
  const rulesComplete = draft.maxMarks != null && Math.abs(draft.computedTotal - draft.maxMarks) < 1e-9 && draft.questions.length >= 2 && draft.questions.every((q) => q.maxMarks != null) && draft.questions.every((q) => q.parentKey || q.text.trim().length > 0);
  // Order: OCR text → code rules → Gemini reads the page images WITH the rules' result and checks it.
  // When the rules already give a complete paper, Gemini only confirms: if it reads a different structure (other
  // question count or total), the rules' version is kept and the difference is shown for the teacher to check.
  {
    const tops = draft.questions.filter((q) => !q.parentKey);
    await progress(80, `Question paper: ${tops.length} question${tops.length === 1 ? "" : "s"} found by OCR${draft.maxMarks ? `, total ${draft.computedTotal} of ${draft.maxMarks} marks` : ""}${geminiEnabled() ? " — Gemini is checking…" : ""}`);
  }
  if (geminiEnabled() && (!rulesComplete || process.env.GEMINI_PAPER_CHECK !== "0")) {
    try {
      const g = await geminiReadPaper(rendered.map((p) => p.png), text, { collegeId: paper.collegeId, examId: es.examinationId }, draft);
      const gt = g.questions.filter((q) => !q.parentKey).length, rt = draft.questions.filter((q) => !q.parentKey).length;
      if (!g.questions.length) { /* nothing better */ }
      else if (!rulesComplete) { draft = g; reader = "gemini"; }
      else if (gt === rt && Math.abs(g.computedTotal - draft.computedTotal) < 1e-9) { draft = { ...g, meta: (draft as { meta?: unknown }).meta, examination: g.examination ?? draft.examination, subjectCode: draft.subjectCode ?? g.subjectCode } as typeof draft; reader = "ocr-rules+gemini (agreed)"; }
      else draft.warnings.push(`Gemini read the paper differently (${gt} questions, total ${g.computedTotal}) from the OCR rules (${rt} questions, total ${draft.computedTotal}); the OCR rules' version is shown — please check.`);
    } catch (e) { draft.warnings.push(`Gemini could not read the paper (${(e as Error).message.slice(0, 100)}); the OCR rules were used.`); }
  }
  // Fill marks the paper makes clear (sum of parts, equal split of a question's marks, OR alternatives).
  const filled = autofillMarks(draft.questions);
  if (filled.notes.length) {
    draft = { ...draft, questions: filled.rows };
    draft.computedTotal = attainableTotal(draft.questions.filter((q) => !q.parentKey).map((q) => ({ id: q.key, maxMarks: q.maxMarks ?? 0, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })));
    draft.warnings = draft.warnings.filter((w) => !/maximum marks could not|could not be determined|add up to|Maximum Marks \d/i.test(w));
    for (const q of draft.questions) if (q.maxMarks == null || q.maxMarks <= 0) draft.warnings.push(`${q.number} was detected, but its maximum marks could not be determined.`);
    if (draft.maxMarks != null && Math.abs(draft.maxMarks - draft.computedTotal) > 1e-9) draft.warnings.push(`The questions a student can attempt add up to ${draft.computedTotal}, but the paper says Maximum Marks ${draft.maxMarks}. Check the marks and choices.`);
    draft.warnings.push(...filled.notes.map((n) => `Filled automatically — ${n}`));
  }
  await prisma.schemeQuestion.deleteMany({ where: { paperId } });
  const ids = new Map<string, string>();
  let order = 0;
  for (const q of draft.questions) {
    const row = await prisma.schemeQuestion.create({ data: { paperId, parentId: q.parentKey ? ids.get(q.parentKey) ?? null : null, number: q.number, text: q.text.slice(0, 1000), maxMarks: q.maxMarks ?? 0, section: q.section, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount, orderIndex: order++ } });
    ids.set(q.key, row.id);
  }
  // Approved automatically when OCR found the questions; a paper with no questions read still needs a person.
  // Only when the reading is consistent: at least two questions, and the question marks add up to the paper's maximum marks.
  const consistent = draft.questions.length >= 2 && draft.questions.every((q) => q.maxMarks != null && q.maxMarks > 0) && (draft.maxMarks == null || Math.abs((draft.computedTotal ?? 0) - draft.maxMarks) < 0.01);
  const auto = (await getSetting("autoApprovePapers", paper.collegeId)) && consistent;
  const total = draft.maxMarks ?? (draft.computedTotal || null);
  if (auto) {
    const a = await alignExamMax(paper.examSubjectId, total);
    if (a && !a.blocked) draft.warnings.push(`The examination's maximum marks were changed from ${a.from} to ${a.to} to match this paper (pass marks now ${a.pass}).`);
  }
  await prisma.questionPaper.update({
    where: { id: paperId },
    data: { status: auto ? "VERIFIED" : "NEEDS_REVIEW", ...(auto ? { verifiedById: paper.uploadedById, verifiedAt: new Date() } : {}), ocrSimulated: o.simulated, ocrText: text.slice(0, 20000), totalMarks: auto ? total : draft.maxMarks ?? null, detected: { autoApproved: auto, examination: draft.examination, subject: draft.subject, subjectCode: draft.subjectCode, maxMarks: draft.maxMarks, meta: (draft as { meta?: unknown }).meta ?? null, instructions: draft.instructions, warnings: draft.warnings, computedTotal: draft.computedTotal, provider: o.provider, reader } as never },
  });
  if (auto) await adoptAsSubjectPaper(paperId);
}

/** An approved paper becomes the subject's paper (used by new batches) when the subject has no approved paper yet. */
export async function adoptAsSubjectPaper(paperId: string) {
  const p = await prisma.questionPaper.findUniqueOrThrow({ where: { id: paperId } });
  if (p.status !== "VERIFIED") return;
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: p.examSubjectId } });
  const cur = es.questionPaperId ? await prisma.questionPaper.findUnique({ where: { id: es.questionPaperId } }) : null;
  if (cur?.status === "VERIFIED") return;
  await prisma.examSubject.update({ where: { id: es.id }, data: { questionPaperId: p.id } });
  // Batches of this subject that have no paper yet use it straight away.
  await prisma.uploadBatch.updateMany({ where: { examSubjectId: es.id, questionPaperId: null, status: "DRAFT" }, data: { questionPaperId: p.id } });
}

/**
 * The question paper is the authority on its maximum marks. When it differs from the examination setting and no
 * marks have been given yet for this subject, the setting is updated (pass marks scaled to match).
 */
export async function alignExamMax(examSubjectId: string, paperMax: number | null | undefined) {
  if (!paperMax || paperMax <= 0) return null;
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: examSubjectId } });
  if (Math.abs(es.maxMarks - paperMax) < 1e-9) return null;
  if (await prisma.result.count({ where: { examSubjectId } })) return { blocked: true as const, from: es.maxMarks, to: paperMax };
  const pass = Math.ceil((es.passMarks * paperMax) / es.maxMarks * 2) / 2;
  await prisma.examSubject.update({ where: { id: es.id }, data: { maxMarks: paperMax, passMarks: pass } });
  await audit(prisma, { collegeId: es.collegeId, action: "EXAM_MAX_UPDATED", entityType: "ExamSubject", entityId: es.id, summary: `Maximum marks ${es.maxMarks} → ${paperMax} (pass marks ${es.passMarks} → ${pass}) to match the question paper` });
  return { blocked: false as const, from: es.maxMarks, to: paperMax, pass };
}

// ─────────────────────────── Job registration ───────────────────────────

registerJob("PROCESS_BATCH", async (job, progress) => {
  try {
    await processBatch(job.batchId!, progress);
  } catch (e) {
    await prisma.uploadBatch.update({ where: { id: job.batchId! }, data: { status: "DRAFT" } }).catch(() => undefined);
    throw e;
  }
});
registerJob("MASK_BATCH", async (job, progress) => {
  await maskBatch(job.batchId!, (job.payload.userId as string) ?? null, progress);
  // "Submit Batch for Evaluation" was clicked while details were still being hidden: finish it now.
  if (job.payload.submit && job.payload.userId) {
    const { completeAndSubmit } = await import("./batch");
    const u = await prisma.user.findUniqueOrThrow({ where: { id: job.payload.userId as string } });
    const f = u.role === "FACULTY" ? await prisma.faculty.findUnique({ where: { userId: u.id } }) : null;
    const user = { id: u.id, name: u.name, email: u.email, role: u.role, collegeId: u.collegeId, collegeName: null, facultyId: f?.id ?? u.ownerFacultyId ?? null, mustChangePassword: false };
    try { await completeAndSubmit(user, job.batchId!); }
    catch (e) { await notify(prisma, [u.id], { title: "Batch not submitted yet", body: e instanceof Error ? e.message : "Please open the batch and submit again.", link: `/upload/${job.batchId}` }); }
  }
});
registerJob("PROCESS_PAPER", async (job, progress) => processPaper(job.payload.paperId as string, progress));

export async function queueBatchProcessing(batchId: string, user: { id: string; name: string; collegeId: string | null }) {
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "PROCESSING" } });
  await enqueue(prisma, "PROCESS_BATCH", { userId: user.id }, batchId);
  await audit(prisma, { user, action: "BATCH_PROCESSING_STARTED", entityType: "UploadBatch", entityId: batchId });
}
