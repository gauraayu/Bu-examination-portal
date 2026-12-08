/**
 * Regression test for the three Barkatullah University documents supplied for this work
 * (tests/fixtures/bu-samples): main answer booklet, supplementary booklet, bilingual question paper.
 *
 *   Part 1 — pure code on the real PDFs, read by the offline engine (Tesseract). No mocks.
 *   Part 2 — the question-paper parser on a hand-made transcript of the paper (what a good OCR returns).
 *   Part 3 — through the running portal (OCR_PROVIDER=tesseract): exam created from the paper, booklets uploaded,
 *            separated, checked; supplementary and paper-title checks.
 * Expected values live HERE (manually verified from the documents), never in the detection code.
 * Fields that only a handwriting OCR can read (student name, enrollment number on the supplementary cover) are not
 * asserted on Tesseract output — run `npm run docs:test` with Google Vision / Gemini for those.
 *
 *   OCR_PROVIDER=tesseract TESSERACT_LANG=hin+eng npm run test:bu-docs
 */
import { readFileSync } from "node:fs";
import { prisma } from "../src/lib/db";
import { renderPdfPages } from "../src/lib/pdf/render";
import { tesseractProvider } from "../src/lib/ocr/tesseract";
import { analysePage } from "../src/lib/cover";
import { classifyPage, extractTemplateFields, paperTitlesDiffer, placeRegions } from "../src/lib/doc-templates";
import { readOmrGrid } from "../src/lib/omr";
import { readDigitsInRegion } from "../src/lib/ocr/digits";
import { parseQuestionPaper } from "../src/lib/qp-parse";
import { separate } from "../src/lib/separation";
import type { OcrPage } from "../src/lib/ocr/types";

// These documents are bilingual: read them with Hindi + English (the offline default is English only).
process.env.TESSERACT_LANG ??= "hin+eng";
process.env.OCR_PROVIDER ??= "tesseract"; // Part 1 reads with the offline engine; the portal (Part 3) must run with OCR_PROVIDER=tesseract too
const DIR = "tests/fixtures/bu-samples";
const BASE = process.env.APP_URL ?? "http://localhost:3000";
const PW = process.env.DEMO_PASSWORD ?? "Demo@12345";
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
const step = (s: string) => console.log(`\n▶ ${s}`);
const t0 = Date.now();

async function read(file: string, kind: string) {
  const pages = await renderPdfPages(readFileSync(`${DIR}/${file}`), 1, 60, 200);
  const ocr = await tesseractProvider.recognize(pages.map((p) => ({ png: p.png })), { kind });
  return { pages, ocr };
}

class Client {
  cookie = "";
  async login(email: string) { const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password: PW }) }); this.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; if (!r.ok) throw new Error(`login ${email} ${r.status}`); return this; }
  async raw(path: string, init: RequestInit = {}) { return fetch(`${BASE}${path}`, { ...init, headers: { origin: BASE, ...(init.headers ?? {}), cookie: this.cookie } }); }
  async act<T = Record<string, unknown>>(name: string, body: unknown): Promise<{ status: number; data: T & { error?: { message: string } } }> { const r = await this.raw(`/api/act/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; }
  async upload(buf: Buffer, fileName: string, mimeType: string) {
    const s = await (await this.raw("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName, mimeType, totalBytes: buf.length }) })).json();
    const CH = 256 * 1024; let off = 0;
    while (off < buf.length) { const r = await this.raw(`/api/upload?id=${s.id}&offset=${off}`, { method: "PUT", body: new Uint8Array(buf.subarray(off, off + CH)) }); off = (await r.json()).received; }
    const f = await (await this.raw(`/api/upload?id=${s.id}&finish=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
    return f.file as { id: string; pageCount: number };
  }
}
const wait = async (fn: () => Promise<boolean>, label: string, secs = 600) => { for (let i = 0; i < secs; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 1000)); } throw new Error(`timeout: ${label}`); };

async function main() {
  // ───────────── Test A — main answer booklet ─────────────
  step("Test A — BU main answer booklet (real PDF, Tesseract)");
  const A = await read("answer-booklet-sem-wise.pdf", "ANSWER_SHEET");
  const a0 = analysePage(A.ocr[0]);
  ok(a0.docType === "MAIN_BOOKLET_COVER" && a0.template === "BU_MAIN_ANSWER_BOOKLET", `page 1 recognised as the main booklet cover (${a0.docType})`);
  const regA = placeRegions(A.ocr[0], a0.template!);
  const omr = regA.omr ? await readOmrGrid(A.pages[0].png, { x: 0, y: 0, w: 1, h: 1 }, { grid: regA.omr.grid }) : null;
  ok(omr?.status === "EMPTY" && omr.value === null, `empty OMR bubbles give no roll number (${omr?.status})`);
  ok(!a0.fields.rollNo, "no roll number taken from the printed bubble digits");
  const bk = regA.numbers?.find((n) => n.field === "copyNo");
  const bookNo = bk ? await readDigitsInRegion(A.pages[0].png, bk, { kind: "ANSWER_SHEET" }) : null;
  ok(bookNo === "0062917", `printed answer book number read with its leading zeros (${bookNo})`);
  const fA = extractTemplateFields(A.ocr[0], a0.template!);
  ok(!fA.some((x) => ["enrollmentNo", "examDate", "subjectCode", "centreCode"].includes(x.key)), `blank fields stay empty (${fA.map((x) => x.key).join(", ") || "none filled"})`);
  ok(!fA.some((x) => x.key === "name" || x.correctedTo === "name"), "no student name invented (the main booklet has no name field)");
  ok(classifyPage(A.ocr[1]).pageType === "BOOKLET_INSTRUCTIONS", "page 2 is the instruction page (not a question paper, not a cover)");
  const sepA = separate(A.ocr.map((o, i) => ({ pageNo: i + 1, analysis: analysePage(o), lines: o.lines })), []);
  ok(sepA.groups.length === 1 && sepA.groups[0].pages.length === 4, `Part-I + Part-II cover, instructions and writing pages = ONE booklet (${sepA.groups.map((g) => g.pages.join(",")).join(" | ")})`);

  // ───────────── Test B — supplementary booklet ─────────────
  step("Test B — BU supplementary booklet (real PDF, Tesseract)");
  const B = await read("supplementary-copy-sample.pdf", "ANSWER_SHEET");
  const b0 = analysePage(B.ocr[0]);
  ok(b0.docType === "SUPPLEMENTARY_COVER", `page 1 recognised as a supplementary / practical booklet (${b0.docType})`);
  const regB = placeRegions(B.ocr[0], b0.template!);
  const serialBox = regB.numbers?.find((n) => n.field === "copyNo");
  const serial = serialBox ? await readDigitsInRegion(B.pages[0].png, serialBox, { kind: "ANSWER_SHEET" }) : null;
  ok(serial === "3462014", `printed booklet serial number (${serial})`);
  ok(!!b0.supplementary, "kept as a supplementary booklet (its main answer book number is a separate field)");
  const sepB = separate(B.ocr.map((o, i) => ({ pageNo: i + 1, analysis: analysePage(o), lines: o.lines })), []);
  ok(sepB.groups.length === 1 && sepB.groups[0].pages.length === 11, `all 11 pages stay in one booklet — rotated / blank / spread pages are not new copies (${sepB.groups.length} group(s))`);
  const blank = B.ocr.map((o, i) => [i + 1, classifyPage(o).pageType] as const).filter(([, t]) => t === "BLANK").map(([n]) => n);
  ok(blank.length >= 4, `empty ruled pages recognised as blank (pages ${blank.join(", ")})`);
  // Field semantics on what a handwriting OCR returns for this cover (transcript; Tesseract cannot read the handwriting).
  const lines = ["उत्तर पुस्तिका क्रमांक 3462014", "अनुक्रमांक (अंकों में) (Roll No.)", "पूरक / प्रायोगिक उत्तर पुस्तिका", "अनुक्रमांक (शब्दों में)", "Roll No. (in words)", "Ankita Deshmukh", "MSC-I Year", "नामांकन क्रमांक (अंकों में)", "Enrolment No. (in Figures)", "R 2 3 8 1 0 5 2 3 0 0 0 3", "Subject : Environmental science", "Paper : Environmental Microbiology", "Date : 07/12/26", "Main Answer Book No. (In Figures)", "3 4 6 2 0 1 4", "Main Answer book No. (In words)"];
  const page: OcrPage = { text: lines.join("\n"), confidence: 0.9, lines: lines.map((t, i) => ({ text: t, conf: 0.9, words: [], x: 0.6, y: 0.08 + i * 0.03, w: 0.3, h: 0.02 })) };
  const fB = extractTemplateFields(page, "BU_SUPPLEMENTARY_BOOKLET");
  const get = (k: string) => fB.find((x) => (x.correctedTo ?? x.key) === k)?.value;
  ok(get("name") === "Ankita Deshmukh", `name written in "Roll No. (in words)" recognised as the student's name (${get("name")})`);
  ok(/msc/i.test(get("class") ?? ""), `the line under it is the class (${get("class")})`);
  ok(get("enrollmentNo")?.replace(/\s/g, "") === "R238105230003", `enrollment number from its boxes (${get("enrollmentNo")})`);
  ok(get("subject") === "Environmental science" && get("paperTitle") === "Environmental Microbiology", "subject and paper title kept apart");
  ok(get("examDate") === "07/12/26", "date");
  ok(get("mainBookNo") === "3462014" && get("copyNo") === "3462014", "booklet serial and main answer book number stored as two fields, even with the same value");
  ok(!fB.some((x) => x.key === "rollNo" && /ankita/i.test(x.value)), "the name is never used as a roll number");

  // ───────────── Test C — question paper ─────────────
  step("Test C — BU question paper EB-182");
  const tr = parseQuestionPaper(readFileSync("tests/fixtures/bu-eb182-transcript.txt", "utf8")) as ReturnType<typeof parseQuestionPaper> & { meta?: Record<string, unknown> };
  const tops = tr.questions.filter((q) => !q.parentKey);
  const secs = [...new Set(tops.map((q) => q.section))];
  ok(tr.meta?.paperCode === "EB-182" && tr.meta?.additionalCode === "CC-22", `paper code EB-182, additional code CC-22 (${tr.meta?.paperCode}, ${tr.meta?.additionalCode})`);
  ok(/M\. ?Sc\. \(NEP\)-Diploma\/PG \(2 Year\)/.test(String(tr.meta?.course)) && tr.meta?.category === "REG./PVT." && tr.meta?.examType === "Main Examination" && tr.meta?.year === "2026" && tr.meta?.semester === "Second Semester", "course, category, examination type, year and semester");
  ok(tr.meta?.title === "BIODIVERSITY AND CONSERVATION" && tr.meta?.durationHours === 3 && tr.maxMarks === 60 && tr.meta?.totalQuestions === 24 && tr.meta?.printedPages === 9, "title, 3 hours, maximum 60, 24 questions, 9 printed pages");
  ok(secs.length === 3, `exactly three sections (${secs.join(" | ")})`);
  ok(tops.length === 24, `exactly 24 main questions — Hindi and English not counted twice (${tops.length})`);
  ok(secs.every((s) => tops.filter((q) => q.section === s).every((q) => q.choiceCount === 5)), "five answers count in every section");
  const each = secs.map((s) => tops.find((q) => q.section === s)!.maxMarks);
  ok(JSON.stringify(each) === "[1,4,7]", `marks per question 1 / 4 / 7 (${each.join(" / ")})`);
  ok(tr.computedTotal === 60, `maximum obtainable 5 + 20 + 35 = 60 (${tr.computedTotal})`);
  ok(!tops.some((q) => /attempt|distribution of marks|scanned|EB-182\(TR\)/i.test(q.text)), "instructions, footers and the scanner mark are not questions");
  ok(tops.find((q) => q.number === "Q15")?.text.includes("Vulnerable") && !tr.questions.some((q) => q.parentKey), "sub-parts without their own marks stay inside their question (no invented split)");
  ok(!tops.some((q) => /[ऀ-ॿ]/.test(q.text)), "English text kept for every question");
  // Google-Vision-style layout: "5×1=5" and question numbers on lines of their own.
  const vl = parseQuestionPaper(readFileSync("tests/fixtures/bu-eb182-vision-layout.txt", "utf8"));
  const vt = vl.questions.filter((q) => !q.parentKey);
  ok(vl.computedTotal === 60 && vt.length === 24 && vt.every((q) => q.maxMarks && q.text), `marks line and question numbers on their own lines: 24 questions with text, total ${vl.computedTotal}`);
  step("Test C — same paper read by Tesseract from the real PDF");
  const C = await read("bu-sample-question.pdf", "QUESTION_PAPER");
  const oc = parseQuestionPaper(C.ocr.map((p) => p.text).join("\n")) as typeof tr;
  const otops = oc.questions.filter((q) => !q.parentKey);
  ok(classifyPage(C.ocr[9]).pageType === "BLANK", "the blank tenth PDF page is recognised as blank");
  ok(otops.length === 24 && new Set(otops.map((q) => q.section)).size === 3, `structure: 24 questions in 3 sections (${otops.length})`);
  ok(oc.computedTotal === 60, `total 60 even from Tesseract (${oc.computedTotal})`);
  const missingText = otops.filter((q) => !q.text).map((q) => q.number);
  console.log(`    (Tesseract left ${missingText.length} question text(s) empty: ${missingText.join(", ") || "none"}; paper code read as ${oc.meta?.paperCode} — Google Vision is expected to read these; see the report)`);

  // ───────────── Test D — cross-document ─────────────
  step("Test D — Environmental Microbiology vs Biodiversity and Conservation");
  ok(paperTitlesDiffer("Environmental Microbiology", "Biodiversity and Conservation"), "recognised as different papers");
  ok(!paperTitlesDiffer("Biodiversity & Conservation", "BIODIVERSITY AND CONSERVATION"), "the same paper written differently is not a mismatch");

  // ───────────── Through the portal ─────────────
  step("Portal — exam from the paper, booklets uploaded and processed (OCR_PROVIDER=tesseract)");
  const up = await new Client().login("uploader1@bu.demo");
  const qpFile = await up.upload(readFileSync(`${DIR}/bu-sample-question.pdf`), "bu-sample-question.pdf", "application/pdf");
  const det = await up.act<{ target: unknown; newExam: { name: string } | null }>("detectUploadTarget", { fileId: qpFile.id, kind: "PAPER" });
  ok(det.status === 200 && !det.data.target && !!det.data.newExam, `no existing examination matches; a new one is offered: ${det.data.newExam?.name ?? det.data.error?.message}`);
  const ce = await up.act<{ examId: string; examSubjectId: string; sectionId: string; created: boolean }>("createExamFromPaper", { fileId: qpFile.id });
  ok(ce.status === 200 && ce.data.created, `examination created automatically ${ce.data.error?.message ?? ""}`);
  const exam = await prisma.examination.findUniqueOrThrow({ where: { id: ce.data.examId } });
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: ce.data.examSubjectId } });
  ok(exam.semester === 2 && exam.session === "2026" && exam.type === "Main" && es.maxMarks === 60, `${exam.name} · semester 2 · 2026 · maximum 60`);
  const again = await up.act<{ examId: string; created: boolean }>("createExamFromPaper", { fileId: qpFile.id });
  ok(again.data.examId === exam.id && !again.data.created, "uploading the paper again reuses the examination (no duplicate)");
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: ce.data.sectionId });
  ok(nb.status === 200, `batch created for the new examination ${nb.data.error?.message ?? ""}`);
  await up.act("uploadPaper", { examSubjectId: es.id, fileId: qpFile.id, batchId: nb.data.id });
  await wait(async () => { const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } }); const p = b.questionPaperId ? await prisma.questionPaper.findUnique({ where: { id: b.questionPaperId } }) : null; return !!p && !["UPLOADED", "PROCESSING"].includes(p.status); }, "paper read");
  const paper = await prisma.questionPaper.findFirstOrThrow({ where: { examSubjectId: es.id } });
  const schemeQs = await prisma.schemeQuestion.findMany({ where: { paperId: paper.id, parentId: null } });
  ok(schemeQs.length === 24, `marking scheme in the database: ${schemeQs.length} questions`);
  for (const [f, n] of [["answer-booklet-sem-wise.pdf", 4], ["supplementary-copy-sample.pdf", 11]] as const) {
    const u = await up.upload(readFileSync(`${DIR}/${f}`), f, "application/pdf");
    ok(u.pageCount === n, `${f}: ${u.pageCount} pages uploaded`);
    await up.act("addBatchFile", { batchId: nb.data.id, fileId: u.id, kind: "SCAN" });
  }
  const st = await up.act("startProcessing", { batchId: nb.data.id });
  ok(st.status === 200, `processing started ${st.data.error?.message ?? ""}`);
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing");
  const copies = await prisma.answerCopy.findMany({ where: { batchId: nb.data.id }, orderBy: { seq: "asc" } });
  const pagesIn = await prisma.scanPage.count({ where: { batchId: nb.data.id } });
  ok(copies.length === 2, `two booklets found in 15 pages: main booklet and supplementary (${copies.map((c) => `${c.copyNo ?? "?"}: ${c.pageCount} p`).join(" | ")})`);
  ok(pagesIn === 15 && copies.reduce((s, c) => s + c.pageCount, 0) === 15, "every page accounted for — none lost, none duplicated");
  ok(copies[0]?.copyNo === "0062917", `main booklet number kept with its leading zeros (${copies[0]?.copyNo})`);
  ok(copies[1]?.copyNo === "3462014", `supplementary serial (${copies[1]?.copyNo})`);
  const issues = await prisma.verificationIssue.findMany({ where: { batchId: nb.data.id, status: "OPEN" } });
  ok(issues.some((i) => i.type === "SUPPLEMENTARY_UNLINKED" && i.copyId === copies[1]?.id), "supplementary booklet without its main booklet is tracked, awaiting association");
  ok(!issues.some((i) => i.type === "NEW_STUDENT") && (await prisma.student.count({ where: { rollNo: { in: ["1234567890", "123456789"] } } })) === 0, "no student created from empty OMR bubbles");
  ok(issues.some((i) => i.type === "PAPER_MISMATCH" && i.copyId === copies[1]?.id) || !(copies[1]?.detected as { fields?: { paperTitle?: unknown } })?.fields?.paperTitle, "a different paper title on the supplementary cover is flagged (when the title could be read)");
  console.log(`\nProcessing time ${Math.round((Date.now() - t0) / 1000)} s`);
  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect();
  process.exit(fail ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
