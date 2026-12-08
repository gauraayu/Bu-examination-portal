/**
 * Gemini diagnostics:   npm run gemini:check
 *
 * Runs every check in order and prints what actually happened (✓ passed · ✗ failed · ! warning):
 *  1. API key present (never printed)          6. Image → structured JSON (a printed question paper)
 *  2. Connectivity (ListModels)                7. Questions / instructions / marks / choices checked
 *  3. Configured model available               8. Response time and token usage
 *  4. Plain text generation                    9. Usage + cost saved in MongoDB (read back)
 *  5. Error type (permission / quota / model)
 * The real portal functions are used, so a pass here means the portal can use Gemini the same way.
 */
import { createCanvas } from "@napi-rs/canvas";
import { z } from "zod";
import { prisma } from "../src/lib/db";
import { getSetting } from "../src/lib/settings";
import { askJsonRaw, configuredModel, geminiReadPaper, geminiStatus, listModels, pickModel, probeModel, saveUsage } from "../src/lib/ai/gemini";

let failed = 0, warned = 0;
const ok = (m: string) => console.log(`  ✓ ${m}`);
const bad = (m: string, fix?: string) => { failed++; console.log(`  ✗ ${m}${fix ? `\n      → ${fix}` : ""}`); };
const warn = (m: string) => { warned++; console.log(`  ! ${m}`); };
const head = (n: number, t: string) => console.log(`\n${n}. ${t}`);
const ms = (t0: number) => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
const explain = (msg: string) =>
  /403|PERMISSION|API key|not valid/i.test(msg) ? "Check the key in .env (GEMINI_API_KEY), that it was created in Google AI Studio, and that the Generative Language API is enabled with no API restriction blocking it."
  : /429|quota|rate limit|RESOURCE_EXHAUSTED/i.test(msg) ? "Quota / rate limit reached (free tier). Wait a minute, lower GEMINI_RPM in .env, or use a paid key."
  : /404|not found|not available/i.test(msg) ? "The model is not available to this key. Use the model this check suggests in GEMINI_MODEL."
  : /ENOTFOUND|ECONNREFUSED|fetch failed|network|timeout/i.test(msg) ? "This computer could not reach generativelanguage.googleapis.com (internet, proxy or firewall)."
  : "See the message above.";

/** A printed question paper, drawn here so the expected answer is known exactly. */
function samplePaper() {
  const c = createCanvas(1240, 1754); const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, 1240, 1754); g.fillStyle = "#000";
  const t = (s: string, x: number, y: number, size = 26, bold = false, align: CanvasTextAlign = "left") => { g.font = `${bold ? "bold " : ""}${size}px sans-serif`; g.textAlign = align; g.fillText(s, x, y); };
  t("BARKATULLAH UNIVERSITY, BHOPAL", 620, 110, 36, true, "center");
  t("B.Sc. Semester III Examination, November 2026", 620, 160, 26, false, "center");
  t("DATABASE MANAGEMENT SYSTEMS", 620, 215, 30, true, "center");
  t("Paper Code: CSE-305", 110, 280); t("Maximum Marks: 20", 1130, 280, 26, true, "right");
  t("Instructions", 110, 350, 28, true);
  t("1. Attempt any TWO of the three questions.", 130, 395);
  t("2. Figures in the right margin indicate full marks.", 130, 435);
  t("3. Use of calculator is not allowed.", 130, 475);
  let y = 560;
  for (const [n, a, b] of [["1", "What is a DBMS?", "Explain primary and foreign keys."], ["2", "Explain normalization.", "Explain ACID properties."], ["3", "Write an SQL query using GROUP BY.", "What is an index?"]]) {
    t(`Question ${n}`, 110, y, 28, true); t("[10 marks]", 1130, y, 26, true, "right");
    t(`(a) ${a}`, 150, y + 50); t("5", 1130, y + 50, 26, false, "right");
    t(`(b) ${b}`, 150, y + 95); t("5", 1130, y + 95, 26, false, "right");
    y += 200;
  }
  return c.toBuffer("image/png");
}

async function main() {
  console.log("Gemini check — Barkatullah University Digital Copy Evaluation Portal");

  head(1, "API key");
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!key) { bad("GEMINI_API_KEY is not set in .env", "Create a key at https://aistudio.google.com/apikey and add GEMINI_API_KEY=... to .env"); return finish(); }
  ok(`GEMINI_API_KEY is set (${key.length} characters${key.length >= 30 ? `, starts "${key.slice(0, 4)}…"` : ""} — the key itself is not shown)`);
  if (/\s|"|'/.test(key)) warn("the key contains spaces or quotes — write it in .env without them");
  if (process.env.AI_PROVIDER === "off") warn("AI_PROVIDER=off in .env — the portal will not use Gemini until you remove that line");

  head(2, "Connectivity (ListModels)");
  let t0 = Date.now(); let models: { name: string; supportedGenerationMethods?: string[] }[] = [];
  try { models = await listModels(); ok(`reached Google in ${ms(t0)} — ${models.length} models visible to this key`); }
  catch (e) { const m = (e as Error).message; bad(`could not list models (${ms(t0)}): ${m}`, explain(m)); return finish(); }

  head(3, "Configured model (tested with a real request — Google lists some models a new key may not use)");
  const want = configuredModel();
  const usable = models.filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent")).map((m) => m.name);
  const probe = await probeModel(want);
  if (probe.ok) ok(`GEMINI_MODEL = ${want} — works (${(probe.ms / 1000).toFixed(1)} s)`);
  else {
    const suggested = (probe.message.match(/use (?:models\/)?([\w.-]+)/i) ?? [])[1] ?? null;
    const pick = await pickModel([want], suggested);
    let alt = pick.model; let altOk = false;
    if (alt) altOk = (await probeModel(alt)).ok;
    bad(`GEMINI_MODEL = ${want} does NOT work for this key (${probe.status}): ${probe.message}`, alt && altOk ? `Put GEMINI_MODEL=${alt} in .env and restart the portal (it already switches to it by itself; tested: works).` : "No working model found for this key.");
  }
  console.log(`    image-reading models listed for this key: ${usable.filter((m) => /^gemini/.test(m) && !/tts|image|embedding|live|audio/.test(m)).slice(0, 12).join(", ") || "none"}`);

  head(4, "Text generation");
  t0 = Date.now();
  try {
    const r = await askJsonRaw([{ text: 'What is 7 + 5? Reply ONLY with JSON: {"answer": number}' }], z.object({ answer: z.number() }));
    if (r.value.answer === 12) ok(`answered 12 with ${r.model} in ${ms(t0)} (${r.usage.in} input / ${r.usage.out} output tokens)`);
    else bad(`answered ${r.value.answer} instead of 12`);
  } catch (e) { const m = (e as Error).message; head(5, "Error type"); bad(m, explain(m)); return finish(); }

  head(5, "Error type");
  const st = geminiStatus();
  if (st.paused) bad(`Gemini is paused: ${st.paused}`, explain(st.paused)); else ok("no permission, quota or model errors");

  head(6, "Image → structured JSON (a printed question paper, read the way the portal reads one)");
  const before = await prisma.aiUsage.count().catch(() => -1);
  t0 = Date.now();
  let d: Awaited<ReturnType<typeof geminiReadPaper>> | null = null;
  try { d = await geminiReadPaper([samplePaper()], "", { collegeId: null }); ok(`read in ${ms(t0)} — valid JSON matching the schema, ${d.questions.length} rows`); }
  catch (e) { const m = (e as Error).message; bad(`image reading failed (${ms(t0)}): ${m}`, explain(m)); }

  if (d) {
    head(7, "What Gemini understood (compared with the printed paper)");
    const tops = d.questions.filter((q) => !q.parentKey), parts = d.questions.filter((q) => q.parentKey);
    const show = tops.map((q) => `${q.number}=${q.maxMarks}${q.choiceGroup ? ` (any ${q.choiceCount})` : ""}`).join("  ");
    console.log(`    questions: ${show}`);
    console.log(`    parts: ${parts.map((q) => `${q.number}=${q.maxMarks}`).join("  ")}`);
    tops.length === 3 ? ok("3 questions found") : bad(`${tops.length} questions found (expected 3)`);
    !d.questions.some((q) => /attempt any|calculator|figures in the right/i.test(q.text)) && d.instructions.length >= 2 ? ok(`instructions kept separate (${d.instructions.length}), none taken as a question`) : bad("an instruction was taken as a question");
    tops.every((q) => q.maxMarks === 10) ? ok("each question = 10 marks") : bad("question marks wrong");
    parts.length === 6 && parts.every((q) => q.maxMarks === 5) ? ok("6 parts of 5 marks") : bad("part marks wrong");
    tops.every((q) => q.choiceGroup && q.choiceCount === 2) ? ok('"Attempt any TWO" understood as a choice') : bad('"Attempt any TWO" not understood');
    d.maxMarks === 20 && d.computedTotal === 20 ? ok("maximum marks 20 = what a student can score (20)") : bad(`maximum ${d.maxMarks}, attainable ${d.computedTotal} (expected 20 / 20)`);
    d.subjectCode?.replace(/\W/g, "").toUpperCase() === "CSE305" ? ok("paper code CSE-305") : warn(`paper code read as ${d.subjectCode ?? "nothing"}`);

    head(8, "Response time and tokens");
    const last = before >= 0 ? await prisma.aiUsage.findFirst({ orderBy: { createdAt: "desc" } }).catch(() => null) : null;
    if (last) ok(`question paper: ${ms(t0)} total, ${last.inputTokens} input / ${last.outputTokens} output tokens (${last.model})`);
  }

  head(9, "Usage and cost saved in MongoDB");
  try {
    if (before < 0) throw new Error("the ai_usage collection could not be read");
    const after = await prisma.aiUsage.count();
    if (after > before) {
      const row = await prisma.aiUsage.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
      const [pin, pout, inr] = await Promise.all([getSetting("geminiUsdPer1MInput"), getSetting("geminiUsdPer1MOutput"), getSetting("usdToInr").catch(() => 84)]);
      const usd = (row.inputTokens / 1e6) * pin + (row.outputTokens / 1e6) * pout;
      ok(`${after - before} usage record(s) saved and read back — ${row.kind}, ${row.model}, ${row.inputTokens}/${row.outputTokens} tokens ≈ $${usd.toFixed(5)} (₹${(usd * Number(inr)).toFixed(3)}) at $${pin}/$${pout} per 1M`);
      console.log("    (these real calls stay recorded, so they appear on the Super Admin's OCR Cost page)");
    } else {
      const probe = await saveUsage({ collegeId: null, examId: null, batchId: null, model: "gemini-check", kind: "CHECK", pages: 0, inputTokens: 0, outputTokens: 0, failed: true });
      await prisma.aiUsage.delete({ where: { id: probe.id } });
      warn("saving works (a test record was written, read and removed), but no record was added by the reading above");
    }
  } catch (e) { bad(`cost is NOT being saved: ${(e as Error).message}`); }

  finish();
}

function finish() {
  console.log(`\n${failed ? `✗ ${failed} check(s) failed` : "✓ All checks passed"}${warned ? ` · ${warned} warning(s)` : ""}`);
  prisma.$disconnect().finally(() => process.exit(failed ? 1 : 0));
}

main().catch((e) => { console.error(`✗ check stopped: ${(e as Error).message}`); process.exit(1); });
