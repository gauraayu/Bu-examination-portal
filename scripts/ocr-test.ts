/**
 * Reads your own documents exactly as the portal would, and prints what was detected:
 *
 *   npm run ocr:test -- answers.pdf paper.pdf register.pdf
 *   npm run ocr:test -- --gemini paper.pdf          (also ask Gemini, and compare it with OCR)
 *
 * For each file: every page is rendered (200 DPI), read with the configured OCR (Google Vision, or
 * OCR_PROVIDER=tesseract), and classified (question paper · answer-sheet cover · continuation page ·
 * attendance / copy register · unknown). Then, per document type:
 *   answer sheets → the separate answer sheets (page ranges) and each cover's name / roll / enrollment / copy no.
 *   question paper → questions, parts, marks, choices, instructions, maximum marks, and what needs review
 *   register → every row (name, roll, enrollment, copy number, attendance)
 * With --gemini, Gemini also reads the covers and the paper, and every value is compared with the OCR text.
 * Nothing is saved except the OCR usage / cache records (so the same pages are free next time).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pdfPageCount, renderPdfPages, imagePages, type RenderedPage } from "../src/lib/pdf/render";
import { ocrPages, ocrProvider, type OcrPage } from "../src/lib/ocr";
import { analysePage, nameSimilarity, normId } from "../src/lib/cover";
import { separate } from "../src/lib/separation";
import { parseQuestionPaper } from "../src/lib/qp-parse";
import { parseMappingOcr } from "../src/lib/mapping-parse";
import { autofillMarks } from "../src/lib/scheme";
import { geminiEnabled, geminiReadCover, geminiReadPaper } from "../src/lib/ai/gemini";
import { prisma } from "../src/lib/db";

const args = process.argv.slice(2);
const useGemini = args.includes("--gemini");
const files = args.filter((a) => !a.startsWith("--"));
const sec = (t0: number) => `${((Date.now() - t0) / 1000).toFixed(1)} s`;

type Kind = "QUESTION_PAPER" | "COVER" | "CONTINUATION" | "REGISTER" | "BLANK" | "UNKNOWN";
function classify(o: OcrPage): Kind {
  const t = o.text;
  if (t.replace(/\s/g, "").length < 15) return "BLANK";
  const header = o.lines.find((l) => (/roll/i.test(l.text) ? 1 : 0) + (/enrol/i.test(l.text) ? 1 : 0) + (/copy|booklet/i.test(l.text) ? 1 : 0) + (/name/i.test(l.text) ? 1 : 0) >= 3);
  if (header && /attendance|register|sign/i.test(t)) return "REGISTER";
  const a = analysePage(o);
  if (a.isCover) return "COVER";
  const qHeads = (t.match(/^\s*(?:question\s*\d+|q\.?\s*\d+[.)]?|\d{1,2}[.)]\s+\S)/gim) ?? []).length;
  if (/max(?:imum)?\.?\s*marks/i.test(t) && qHeads >= 2 && !/answer\s*booklet/i.test(t.slice(0, 200))) return "QUESTION_PAPER";
  if (a.pageLabel !== undefined || a.possibleCover || o.lines.length > 3) return "CONTINUATION";
  return "UNKNOWN";
}

async function load(file: string): Promise<RenderedPage[]> {
  const data = await readFile(file);
  if (/\.pdf$/i.test(file)) { const n = await pdfPageCount(data); return renderPdfPages(data, 1, n, 200); }
  const mime = /\.png$/i.test(file) ? "image/png" : /\.tiff?$/i.test(file) ? "image/tiff" : "image/jpeg";
  return imagePages(data, mime);
}

async function main() {
  if (!files.length) { console.log("Usage: npm run ocr:test -- [--gemini] <file.pdf|jpg|png> [more files]"); process.exit(1); }
  const p = ocrProvider();
  console.log(`OCR: ${p.name}${p.simulated ? " — SIMULATION: scanned pages cannot be read (set GOOGLE_VISION_API_KEY or OCR_PROVIDER=tesseract)" : ""}`);
  console.log(`Gemini: ${useGemini ? (geminiEnabled() ? "on (--gemini)" : "requested, but GEMINI_API_KEY is not set") : "off (add --gemini to compare)"}`);
  for (const file of files) {
    console.log(`\n━━━ ${path.basename(file)} ━━━`);
    let t0 = Date.now();
    const pages = await load(file);
    console.log(`rendered ${pages.length} page(s) in ${sec(t0)}`);
    t0 = Date.now();
    const o = await ocrPages(pages.map((pg) => ({ png: pg.png, textLayer: pg.text })), { kind: "ANSWER_SHEET" });
    console.log(`OCR read ${o.pages.length} page(s) in ${sec(t0)}`);
    const kinds = o.pages.map(classify);
    console.log("pages:", kinds.map((k, i) => `${i + 1}:${k === "QUESTION_PAPER" ? "paper" : k === "COVER" ? "COVER" : k === "CONTINUATION" ? "cont" : k.toLowerCase()}`).join("  "));

    // Question paper
    if (kinds.includes("QUESTION_PAPER")) {
      const idx = kinds.map((k, i) => (k === "QUESTION_PAPER" ? i : -1)).filter((i) => i >= 0);
      const text = idx.map((i) => o.pages[i].text).join("\n");
      const ocrDraft = parseQuestionPaper(text);
      const filled = autofillMarks(ocrDraft.questions);
      console.log("\nQUESTION PAPER (OCR rules)");
      console.log(`  subject code ${ocrDraft.subjectCode ?? "?"} · maximum marks ${ocrDraft.maxMarks ?? "?"} · attainable ${ocrDraft.computedTotal}`);
      for (const q of filled.rows) console.log(`  ${q.parentKey ? "    " : ""}${q.number.padEnd(7)} ${String(q.maxMarks ?? "?").padStart(4)} marks${q.choiceGroup ? `  [choice: any ${q.choiceCount}]` : ""}  ${q.text.slice(0, 60)}`);
      console.log(`  instructions (${ocrDraft.instructions.length}): ${ocrDraft.instructions.slice(0, 4).join(" / ").slice(0, 200)}`);
      for (const n of filled.notes) console.log(`  filled: ${n}`);
      for (const w of ocrDraft.warnings) console.log(`  review: ${w}`);
      if (useGemini && geminiEnabled()) {
        t0 = Date.now();
        try {
          const g = await geminiReadPaper(idx.map((i) => pages[i].png), text, {}, ocrDraft);
          console.log(`\nQUESTION PAPER (Gemini, ${sec(t0)})`);
          for (const q of g.questions) console.log(`  ${q.parentKey ? "    " : ""}${q.number.padEnd(7)} ${String(q.maxMarks ?? "?").padStart(4)} marks${q.choiceGroup ? `  [choice: any ${q.choiceCount}]` : ""}  ${q.text.slice(0, 60)}`);
          console.log(`  maximum ${g.maxMarks ?? "?"} · attainable ${g.computedTotal}`);
          // Cross-check: every question number Gemini gives must appear in the OCR text; marks compared with OCR.
          const flat = text.replace(/\s+/g, " ");
          for (const q of g.questions.filter((x) => !x.parentKey)) {
            const n = q.number.replace(/^Q/i, "");
            const inText = new RegExp(`(?:question|q\\.?)\\s*${n}\\b|^\\s*${n}[.)]`, "im").test(flat) || new RegExp(`(?:question|q\\.?)\\s*${n}\\b`, "i").test(text);
            const o2 = filled.rows.find((x) => x.number === q.number);
            console.log(`  check ${q.number}: ${inText ? "found in OCR text" : "NOT found in OCR text"} · marks Gemini ${q.maxMarks ?? "?"} / OCR ${o2?.maxMarks ?? "?"}${o2?.maxMarks != null && q.maxMarks != null && o2.maxMarks !== q.maxMarks ? "  ← DIFFERENT" : ""}`);
          }
          for (const w of g.warnings) console.log(`  review: ${w}`);
        } catch (e) { console.log(`  Gemini failed: ${(e as Error).message}`); }
      }
    }

    // Register
    if (kinds.includes("REGISTER")) {
      // Registers are read again the way the portal reads them (as an attendance / register sheet).
      const regIdx = kinds.map((k, i) => (k === "REGISTER" ? i : -1)).filter((i) => i >= 0);
      const ro = await ocrPages(regIdx.map((i) => ({ png: pages[i].png, textLayer: pages[i].text })), { kind: "MAPPING_SHEET" });
      const rows = parseMappingOcr(ro.pages);
      console.log(`\nREGISTER: ${rows.length} row(s)`);
      for (const r of rows) console.log(`  ${String(r.rowNo).padStart(3)}. ${(r.name ?? "?").padEnd(22)} roll ${(r.rollNo ?? "?").padEnd(10)} enrol ${(r.enrollmentNo ?? "?").padEnd(13)} copy ${(r.copyNo ?? "-").padEnd(10)} ${r.attendance ?? ""}`);
    }

    // Answer sheets
    const sheetPages = kinds.map((k, i) => (k === "COVER" || k === "CONTINUATION" || k === "BLANK" || k === "UNKNOWN" ? i : -1)).filter((i) => i >= 0);
    if (kinds.includes("COVER") || (!kinds.includes("QUESTION_PAPER") && !kinds.includes("REGISTER"))) {
      const sp = sheetPages.map((i) => ({ pageNo: i + 1, analysis: analysePage(o.pages[i]), lines: o.pages[i].lines }));
      const { groups } = separate(sp, []);
      console.log(`\nANSWER SHEETS: ${groups.length} found`);
      for (const [k, g] of groups.entries()) {
        const f = g.cover?.fields ?? {};
        const range = g.pages.length > 1 ? `pages ${g.pages[0]}–${g.pages[g.pages.length - 1]}` : `page ${g.pages[0]}`;
        console.log(`  ${k + 1}. ${range.padEnd(12)} (${g.pages.length} pages, started by ${g.startedBy})  name: ${f.name?.value ?? "?"} · roll: ${f.rollNo?.value ?? "?"} · enrol: ${f.enrollmentNo?.value ?? "?"} · copy: ${f.copyNo?.value ?? "?"}`);
        if (useGemini && geminiEnabled() && g.cover) {
          const i = g.pages[0] - 1;
          try {
            const ai = await geminiReadCover(pages[i].png, {}, o.pages[i].lines);
            const flat = normId(o.pages[i].text.replace(/\s+/g, ""));
            const cmp = (label: string, gv?: string | null, ov?: string) => {
              if (!gv) return `${label}: Gemini ?`;
              const same = ov && (label === "name" ? nameSimilarity(ov, gv) >= 0.85 : normId(ov) === normId(gv));
              const seen = label !== "name" && flat.includes(normId(gv));
              return `${label}: Gemini "${gv}" ${same ? "= OCR ✓" : seen ? "(in OCR text ✓)" : ov ? `≠ OCR "${ov}" ✗` : "(not in OCR — review)"}`;
            };
            console.log(`       Gemini → ${[cmp("name", ai.name, f.name?.value), cmp("roll", ai.rollNo, f.rollNo?.value), cmp("enrol", ai.enrollmentNo, f.enrollmentNo?.value), cmp("copy", ai.copyNo, f.copyNo?.value)].join(" · ")}`);
          } catch (e) { console.log(`       Gemini failed: ${(e as Error).message}`); }
        }
      }
    }
  }
  if (useGemini && geminiEnabled()) {
    // Real token use of this run, from Gemini's own usage figures (saved per call).
    const rows = await prisma.aiUsage.findMany({ where: { createdAt: { gte: started } } });
    const { getSetting } = await import("../src/lib/settings");
    const inP = Number(await getSetting("geminiUsdPer1MInput", null).catch(() => 0.75)) || 0.75;
    const outP = Number(await getSetting("geminiUsdPer1MOutput", null).catch(() => 3.75)) || 3.75;
    console.log(`\nGEMINI USAGE (this run, cover crop ${process.env.GEMINI_COVER_CROP === "0" ? "OFF — whole pages" : "ON"})`);
    const byKind = new Map<string, { calls: number; inp: number; out: number }>();
    for (const r of rows) { const k = byKind.get(r.kind) ?? { calls: 0, inp: 0, out: 0 }; k.calls++; k.inp += r.inputTokens; k.out += r.outputTokens; byKind.set(r.kind, k); }
    let ti = 0, to = 0;
    for (const [k, v] of byKind) { ti += v.inp; to += v.out; console.log(`  ${k.padEnd(14)} ${v.calls} call(s) · input ${v.inp} · output ${v.out} tokens · ${v.calls ? Math.round(v.inp / v.calls) : 0} input tokens per call`); }
    console.log(`  total input ${ti} · output ${to} tokens · estimated cost $${((ti * inP + to * outP) / 1e6).toFixed(4)} (prices $${inP}/$${outP} per million — set yours under OCR Cost)`);
  }
  await prisma.$disconnect();
}
const started = new Date();
main().catch((e) => { console.error(`✗ ${(e as Error).message}`); process.exit(1); });
