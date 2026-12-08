/**
 * OCR diagnostics:   npm run ocr:check
 * Checks the OCR set-up the portal will use (Google Cloud Vision, or offline Tesseract / simulation),
 * reads one printed test page with it, and checks the OCR records in MongoDB. Credentials are never printed.
 */
import { createCanvas } from "@napi-rs/canvas";
import { prisma } from "../src/lib/db";
import { getSetting } from "../src/lib/settings";
import { billablePagesThisMonth, ocrProvider } from "../src/lib/ocr";
import { tesseractAvailable } from "../src/lib/ocr/tesseract";

let failed = 0, warned = 0;
const ok = (m: string) => console.log(`  ✓ ${m}`);
const bad = (m: string, fix?: string) => { failed++; console.log(`  ✗ ${m}${fix ? `\n      → ${fix}` : ""}`); };
const warn = (m: string) => { warned++; console.log(`  ! ${m}`); };
const head = (n: number, t: string) => console.log(`\n${n}. ${t}`);
const explain = (m: string) =>
  /API key not valid|400/i.test(m) ? "GOOGLE_VISION_API_KEY in .env is not valid — copy it again from Google Cloud → APIs & Services → Credentials."
  : /403|PERMISSION/i.test(m) ? "In the key's Google Cloud project: enable the Cloud Vision API, turn on billing, and allow the Vision API in the key's API restrictions."
  : /429|quota/i.test(m) ? "Google's quota / rate limit was reached — try again in a minute."
  : /reached|ENOTFOUND|fetch failed|timeout/i.test(m) ? "This computer could not reach vision.googleapis.com (internet, proxy or firewall)."
  : /tesseract/i.test(m) ? "Install Tesseract and make sure `tesseract --version` works in a terminal (or set TESSERACT_PATH)."
  : "See the message above.";

const EXPECTED = ["BARKATULLAH", "UNIVERSITY", "ROLL", "NUMBER", "240517", "COPY", "AB-10481"];
function testPage() {
  const c = createCanvas(1240, 600); const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, 1240, 600); g.fillStyle = "#000";
  g.font = "bold 48px sans-serif"; g.fillText("BARKATULLAH UNIVERSITY", 120, 140);
  g.font = "40px sans-serif"; g.fillText("Roll Number: 240517", 120, 280); g.fillText("Copy No: AB-10481", 120, 380);
  return c.toBuffer("image/png");
}

async function main() {
  console.log("OCR check — Barkatullah University Digital Copy Evaluation Portal");
  head(1, "Which OCR the portal will use");
  const p = ocrProvider();
  const key = process.env.GOOGLE_VISION_API_KEY ?? "";
  if (process.env.OCR_PROVIDER) console.log(`    OCR_PROVIDER=${process.env.OCR_PROVIDER}`);
  if (p.simulated) { warn("SIMULATION mode — no OCR service is configured. Scanned pages cannot be read; only demo PDFs with a text layer work."); console.log("      → Add GOOGLE_VISION_API_KEY to .env (or OCR_PROVIDER=tesseract for free offline OCR)."); }
  else if (p.name.startsWith("Google")) ok(key ? `Google Cloud Vision with an API key (${key.length} characters${key.length >= 30 ? `, starts "${key.slice(0, 4)}…"` : ""} — the key itself is not shown)` : "Google Cloud Vision with a service account");
  else ok(`${p.name}${(await tesseractAvailable()) ? "" : " — but the tesseract program was not found"}`);

  head(2, "Read a printed test page");
  if (p.simulated) warn("skipped — simulation mode does not read images");
  else {
    const t0 = Date.now();
    try {
      const [page] = await p.recognize([{ png: testPage() }]);
      const flat = page.text.toUpperCase().replace(/\s*-\s*/g, "-");
      const found = EXPECTED.filter((w) => flat.includes(w));
      const words = page.lines.reduce((a, l) => a + l.words.length, 0);
      ok(`answered in ${((Date.now() - t0) / 1000).toFixed(1)} s — ${page.lines.length} lines, ${words} words, confidence ${(page.confidence * 100).toFixed(0)}%`);
      console.log(`    text read: ${page.text.replace(/\n/g, " | ").slice(0, 120)}`);
      found.length === EXPECTED.length ? ok("every expected word read (name, roll number 240517, copy number AB-10481)") : bad(`missing: ${EXPECTED.filter((w) => !found.includes(w)).join(", ")}`);
      page.lines.every((l) => l.words.every((w) => w.w > 0 && w.h > 0)) ? ok("word positions (boxes) returned — needed to find the value beside each label") : bad("word positions missing");
    } catch (e) { const m = (e as Error).message; bad(`${m.slice(0, 300)} (${((Date.now() - t0) / 1000).toFixed(1)} s)`, explain(m)); }
  }

  head(3, "OCR records in MongoDB");
  try {
    const [usage, cache, month, budget] = await Promise.all([prisma.ocrUsage.count(), prisma.ocrCache.count(), billablePagesThisMonth(), getSetting("ocrMonthlyBudgetUsd")]);
    ok(`usage records: ${usage} · cached pages: ${cache} (a page already read is never paid for twice)`);
    ok(`billed pages this month: ${month} · monthly budget: USD ${budget}`);
  } catch (e) { bad(`could not read the OCR collections: ${(e as Error).message.slice(0, 200)}`, "Check DATABASE_URL in .env and run `npm run db:push`."); }

  console.log(`\n${failed ? `✗ ${failed} check(s) failed` : "✓ All checks passed"}${warned ? ` · ${warned} warning(s)` : ""}`);
  await prisma.$disconnect(); process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(`✗ check stopped: ${(e as Error).message}`); process.exit(1); });
