import { readFileSync, readdirSync } from "fs";
import { wordsToLines, type OcrPage, type OcrWord } from "../src/lib/ocr/types";
import { analysePage } from "../src/lib/cover";
import { separate } from "../src/lib/separation";
import { parseMappingOcr } from "../src/lib/mapping-parse";
import { parseQuestionPaper } from "../src/lib/qp-parse";
const DIR = __dirname + "/fixtures/booklet/";
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
function page(tsv: string): OcrPage {
  const rows = readFileSync(tsv, "utf8").trim().split("\n").slice(1).map((l) => l.split("\t"));
  const W = Number(rows[0][8]), H = Number(rows[0][9]);
  const words: OcrWord[] = [];
  for (const r of rows) if (r[0] === "5" && r[11]?.trim()) {
    // emulate Google: split punctuation into separate tokens
    const parts = r[11].match(/[A-Za-z0-9]+|[^A-Za-z0-9\s]/g) ?? [];
    const x = +r[6], y = +r[7], w = +r[8], h = +r[9]; const tot = parts.join("").length;
    let off = 0;
    for (const p of parts) { words.push({ text: p, conf: +r[10] / 100, x: (x + (w * off) / tot) / W, y: y / H, w: (w * p.length) / tot / W, h: h / H }); off += p.length; }
  }
  const lines = wordsToLines(words);
  return { text: lines.map((l) => l.text).join("\n"), lines, confidence: 0.9 };
}
const files = (p: string) => readdirSync(DIR).filter((f) => f.startsWith(p) && f.endsWith(".tsv")).sort().map((f) => page(DIR + f));
// Real scans (5 handwritten booklets in one 17-page PDF, an attendance sheet, a question paper) read by an OCR
// engine and stored as word boxes, so the detection rules are tested on real handwriting output.
const ans = files("ans");
const sp = ans.map((p, i) => ({ pageNo: i + 1, analysis: analysePage(p), lines: p.lines }));
const covers = sp.filter((p) => p.analysis.isCover).map((p) => p.pageNo);
ok(covers.join(",") === "1,4,8,11,15", `covers found on pages ${covers.join(", ")} (expected 1, 4, 8, 11, 15)`);
ok(!sp.some((p) => [5, 14].includes(p.pageNo) && (p.analysis.isCover || p.analysis.possibleCover)), "'RollNo' written inside an answer does not start a new sheet");
const groups = separate(sp, []).groups.map((g) => g.pages.join(","));
ok(groups.join(" | ") === "1,2,3 | 4,5,6,7 | 8,9,10 | 11,12,13,14 | 15,16,17", `5 answer sheets with different lengths: ${groups.join(" | ")}`);
const c1 = sp[0].analysis.fields;
ok(c1.name?.value === "Ananya Sharma" && c1.rollNo?.value === "230101" && c1.copyNo?.value === "AB-10481", `cover read: ${c1.name?.value}, ${c1.rollNo?.value}, ${c1.copyNo?.value}`);
ok(sp.filter((p) => p.analysis.isCover).every((p) => /^AB-1048\d$/.test(p.analysis.fields.copyNo?.value ?? "")), "answer booklet number read on every cover (AB-1048x)");
const reg = parseMappingOcr(files("reg"));
ok(reg.length === 5, `attendance sheet: ${reg.length} rows (expected 5)`);
ok(reg[0].name === "Ananya Sharma" && reg[0].rollNo === "230101" && reg[0].enrollmentNo === "DEMO23CS001" && reg[0].copyNo === "AB-10481", "row 1 keeps its own name, roll, enrollment and booklet number together");
ok(reg.every((r) => r.attendance === "PRESENT" && r.name && r.copyNo), "every row has a name and booklet number");
const q = parseQuestionPaper(files("qp")[0].text);
ok(q.questions.filter((x) => !x.parentKey).map((x) => `${x.number}=${x.maxMarks}`).join(" ") === "Q1=10 Q2=10 Q3=10", "question paper: 3 questions of 10 marks (instructions are not questions)");
ok(q.questions.filter((x) => x.parentKey).length === 6 && q.questions.filter((x) => x.parentKey).every((x) => x.maxMarks === 5), "6 parts of 5 marks each");
ok(q.computedTotal === 20 && q.maxMarks === 20, `'Attempt any TWO of three' → attainable 20 = Maximum Marks ${q.maxMarks}`);
ok(q.subjectCode === "CSE-305", "paper code CSE-305 read");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
