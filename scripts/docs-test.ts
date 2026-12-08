/**
 * Real-engine check of the three supplied BU documents (tests/fixtures/bu-samples) with the OCR engine and Gemini
 * configured in .env — Google Vision / Gemini when their keys are set. Nothing is mocked. Prints expected vs found
 * and writes DOCUMENT_DETECTION_REAL_RUN.md. Usage (server not needed, database needed for the OCR cache/usage):
 *   npm run docs:test
 */
import { readFileSync, writeFileSync } from "node:fs";
import { prisma } from "../src/lib/db";
import { renderPdfPages } from "../src/lib/pdf/render";
import { ocrPages, ocrProvider } from "../src/lib/ocr";
import { analysePage } from "../src/lib/cover";
import { classifyPage, extractTemplateFields, placeRegions } from "../src/lib/doc-templates";
import { readOmrGrid } from "../src/lib/omr";
import { readDigitsInRegion } from "../src/lib/ocr/digits";
import { parseQuestionPaper } from "../src/lib/qp-parse";
import { separate } from "../src/lib/separation";
import { geminiEnabled, geminiReadCover, geminiReadPaper } from "../src/lib/ai/gemini";

const DIR = "tests/fixtures/bu-samples";
const rows: [string, string, string, boolean | null][] = [];
const check = (what: string, expected: string, found: unknown, okay?: boolean) => { const f = found == null || found === "" ? "—" : String(found); const r = okay ?? f === expected; rows.push([what, expected, f, r]); console.log(`${r ? "✓" : "✗"} ${what}: expected ${expected}, found ${f}`); };

async function main() {
  const t0 = Date.now();
  const since = new Date();
  const provider = ocrProvider().name;
  console.log(`OCR engine: ${provider} · Gemini: ${geminiEnabled() ? "on" : "off"}\n`);
  const read = async (f: string, kind: "ANSWER_SHEET" | "QUESTION_PAPER") => { const pages = await renderPdfPages(readFileSync(`${DIR}/${f}`), 1, 60, 200); const o = await ocrPages(pages.map((p) => ({ png: p.png })), { kind }); return { pages, ocr: o.pages }; };

  const A = await read("answer-booklet-sem-wise.pdf", "ANSWER_SHEET");
  const a0 = analysePage(A.ocr[0]);
  check("A · page 1 type", "MAIN_BOOKLET_COVER", a0.docType);
  const ra = a0.template ? placeRegions(A.ocr[0], a0.template) : {};
  const omr = ra.omr ? await readOmrGrid(A.pages[0].png, { x: 0, y: 0, w: 1, h: 1 }, { grid: ra.omr.grid }) : null;
  check("A · OMR roll number (bubbles empty)", "EMPTY", omr?.status);
  const bn = a0.fields.copyNo?.value?.length === 7 ? a0.fields.copyNo.value : ra.numbers?.[0] ? await readDigitsInRegion(A.pages[0].png, ra.numbers[0], { kind: "ANSWER_SHEET" }) : null;
  check("A · answer book number", "0062917", bn);
  check("A · page 2 type", "BOOKLET_INSTRUCTIONS", classifyPage(A.ocr[1]).pageType);
  check("A · booklets in the PDF", "1", separate(A.ocr.map((o, i) => ({ pageNo: i + 1, analysis: analysePage(o), lines: o.lines })), []).groups.length);

  const B = await read("supplementary-copy-sample.pdf", "ANSWER_SHEET");
  const b0 = analysePage(B.ocr[0]);
  check("B · page 1 type", "SUPPLEMENTARY_COVER", b0.docType);
  const rb = b0.template ? placeRegions(B.ocr[0], b0.template) : {};
  let serial = b0.fields.copyNo?.value ?? null;
  if (serial?.length !== 7 && rb.numbers?.[0]) serial = await readDigitsInRegion(B.pages[0].png, rb.numbers[0], { kind: "ANSWER_SHEET" });
  check("B · booklet serial", "3462014", serial);
  const fb = b0.template ? extractTemplateFields(B.ocr[0], b0.template) : [];
  const g = (k: string) => fb.find((x) => (x.correctedTo ?? x.key) === k)?.value ?? null;
  let name = g("name"), enrol = g("enrollmentNo")?.replace(/\s/g, "") ?? null;
  if ((!name || !enrol) && geminiEnabled()) { const ai = await geminiReadCover(B.pages[0].png, {}, B.ocr[0].lines); name ??= ai.name ?? null; enrol ??= ai.enrollmentNo?.replace(/\s/g, "") ?? null; console.log("  (Gemini asked for the cover)"); }
  check("B · student name (written in 'Roll No. in words')", "Ankita Deshmukh", name, /ankita\s+deshmukh/i.test(name ?? ""));
  check("B · class", "M.Sc. I Year", g("class"), /m\.?\s?sc/i.test(g("class") ?? ""));
  check("B · enrollment number", "R238105230003", enrol);
  check("B · subject", "Environmental Science", g("subject"), /environ\w*\s+science/i.test(g("subject") ?? ""));
  check("B · paper title", "Environmental Microbiology", g("paperTitle"), /microbiology/i.test(g("paperTitle") ?? ""));
  check("B · date", "07/12/26", g("examDate"));
  check("B · main answer book number", "3462014", g("mainBookNo"));
  check("B · booklets in the PDF", "1", separate(B.ocr.map((o, i) => ({ pageNo: i + 1, analysis: analysePage(o), lines: o.lines })), []).groups.length);

  const C = await read("bu-sample-question.pdf", "QUESTION_PAPER");
  const text = C.ocr.map((p) => p.text).join("\n");
  let d = parseQuestionPaper(text) as ReturnType<typeof parseQuestionPaper> & { meta?: Record<string, unknown> };
  const ruleTotal = d.computedTotal;
  const tops = () => d.questions.filter((q) => !q.parentKey);
  check("C · paper code", "EB-182", d.meta?.paperCode ?? d.subjectCode);
  check("C · additional code", "CC-22", d.meta?.additionalCode);
  check("C · title", "BIODIVERSITY AND CONSERVATION", d.meta?.title ?? d.subject);
  check("C · main questions (rules)", "24", tops().length);
  check("C · questions with text (rules)", "24", tops().filter((q) => q.text).length);
  check("C · maximum obtainable (rules)", "60", ruleTotal);
  if (geminiEnabled() && (tops().length !== 24 || ruleTotal !== 60)) { d = (await geminiReadPaper(C.pages.map((p) => p.png), text, {}, d)) as typeof d; check("C · main questions (after Gemini)", "24", tops().length); check("C · maximum (after Gemini)", "60", d.computedTotal); }
  check("C · blank 10th page", "BLANK", classifyPage(C.ocr[9]).pageType);

  const usage = await prisma.aiUsage.findMany({ where: { createdAt: { gte: since } } });
  const ocrU = await prisma.ocrUsage.findMany({ where: { createdAt: { gte: since } } });
  const tin = usage.reduce((s, u) => s + u.inputTokens, 0), tout = usage.reduce((s, u) => s + u.outputTokens, 0);
  const vis = ocrU.reduce((s, u) => s + u.pages, 0), cached = ocrU.reduce((s, u) => s + u.cached, 0);
  const passed = rows.filter((r) => r[3]).length;
  const md = [`# Document detection — real run`, ``, `Run: ${new Date().toISOString()} · OCR: ${provider} · Gemini: ${geminiEnabled() ? "on" : "off"} · ${Math.round((Date.now() - t0) / 1000)} s`, ``,
    `Result: **${passed} / ${rows.length}** checks passed.`, ``, `| Check | Expected | Found | |`, `|---|---|---|---|`, ...rows.map((r) => `| ${r[0]} | ${r[1]} | ${r[2]} | ${r[3] ? "✓" : "✗"} |`), ``,
    `OCR pages sent: ${vis} (cached: ${cached}) · Gemini calls: ${usage.length} · tokens in/out: ${tin} / ${tout}`].join("\n");
  writeFileSync("DOCUMENT_DETECTION_REAL_RUN.md", md);
  console.log(`\n${passed} / ${rows.length} passed · OCR pages ${vis} (cached ${cached}) · Gemini ${usage.length} calls, ${tin} in / ${tout} out tokens\nWritten: DOCUMENT_DETECTION_REAL_RUN.md`);
  await prisma.$disconnect();
}
main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
