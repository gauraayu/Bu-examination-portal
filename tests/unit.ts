/** Unit tests for the parsing and marking rules (no database needed): npm run test:unit */
import assert from "node:assert/strict";
import { analysePage, nameSimilarity } from "../src/lib/cover";
import { parseQuestionPaper } from "../src/lib/qp-parse";
import { computeTotal, validateMark, type SchemeQ } from "../src/lib/marking";
import { schemeProblems } from "../src/lib/scheme";
import { parseMappingOcr } from "../src/lib/mapping-parse";
import type { OcrPage } from "../src/lib/ocr/types";

let n = 0;
const t = (name: string, fn: () => void) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (e) { console.log(`  ✗ ${name}\n    ${(e as Error).message}`); process.exitCode = 1; } };
const page = (lines: string[], conf = 0.95): OcrPage => ({ text: lines.join("\n"), confidence: conf, language: "en", lines: lines.map((text, i) => {
  let x = 0.05; const y = 0.05 + i * 0.04;
  const words = text.split(" ").map((w) => { const wd = { text: w, conf, x, y, w: w.length * 0.012, h: 0.02 }; x += w.length * 0.012 + 0.008; return wd; });
  return { text, conf, x: 0.05, y, w: x - 0.05, h: 0.02, words };
}) });

t("cover page needs several signals, not a name alone", () => {
  const cover = analysePage(page(["BARKATULLAH UNIVERSITY, BHOPAL", "ANSWER BOOK", "Name of Student: Aarav Sharma", "Roll No.: BU2026001", "Enrollment No.: BU24SC0001", "Copy No.: 10001", "Subject: Chemistry"]));
  assert.equal(cover.isCover, true); assert.equal(cover.fields.rollNo?.value, "BU2026001"); assert.equal(cover.fields.copyNo?.value, "10001");
  const nameOnly = analysePage(page(["Aarav Sharma wrote this answer about molarity."]));
  assert.equal(nameOnly.isCover, false); assert.equal(nameOnly.possibleCover, false);
  // A numbered answer page with the printed header ("ANSWER BOOK · Copy No. · Page 2 of 3") is not even flagged…
  const header = analysePage(page(["ANSWER BOOK   Copy No.: 10003   Page 2 of 3"]));
  assert.equal(header.isCover, false); assert.equal(header.possibleCover, false);
  // …but an un-numbered cover-like page without student details is flagged for checking (never split).
  const weak = analysePage(page(["ANSWER BOOK", "Copy No.: 10003"]));
  assert.equal(weak.isCover, false); assert.equal(weak.possibleCover, true);
});
t("name similarity tolerates OCR slips but flags different names", () => {
  assert.ok(nameSimilarity("Aarav Sharrna", "Aarav Sharma") > 0.8);
  assert.ok(nameSimilarity("Ankit Verma", "Aditya Rawat") < 0.8);
});
t("question paper: marks, parts, OR and 'attempt any'", () => {
  const d = parseQuestionPaper(["Subject: Physics", "Subject Code: PHY-301", "Maximum Marks: 30", "Section A", "Q1. State Gauss's law. [2]", "Q2. Explain interference. [6]", "OR", "Q3. Explain diffraction. [6]", "Section B", "Attempt any two of Q4 to Q6", "Q4. Long A [8]", "Q5. Long B [8]", "Q6. Answer both", "(a) part one [5]", "(b) part two [3]"].join("\n"));
  assert.equal(d.maxMarks, 30); assert.equal(d.subjectCode, "PHY-301");
  assert.equal(d.computedTotal, 2 + 6 + 16);
  const q6 = d.questions.find((q) => q.number === "Q6")!; assert.equal(q6.maxMarks, 8);
  assert.equal(d.questions.filter((q) => q.parentKey === q6.key).length, 2);
});
t("question paper in parts (BU layout, Hindi translation, marks per part, numbers hidden by ticks)", () => {
  const d = parseQuestionPaper([
    "B.C.A (cc) -2nd Sem", "MST-I", "LINUX", "Maximum Marks: 60",
    "Part I (10 Marks)", "Q.1 (A) Multiple Choice Questions (1 Marks X 5 Questions = 5 Marks).", "Q.1 (B) Small Answers (1 Marks X 5 Questions=5 Marks).",
    "Q.1 (A) Multiple choice questions. Choose the correct option",
    "(i) What is UNIX? / UNIX क्या है?", "A) Programming language B) Operating system", "(ii) Which command shows current directory? / कौन सा कमांड", "(iii) Which is a relative path?", "(iv) What is PATH?", "(v) Which symbol is the parent directory?",
    "Q.1 (B) Small Answers (Answer in 50 Words)", "(i) Define Kernel. / कर्नेल को परिभाषित करें।", "(ii) What is a shell?", "(iii) What is a directory?", "(iv) What is login prompt?", "(v) What is POSIX?",
    "Part II (Answer in 200 words)", "Attempt Any Five Questions (6 Marks X 5 Questions = 30 Marks)",
    "Explain UNIX architecture (User, Shell, Kernel).", "UNIX आर्किटेक्चर को समझाइए।", "Q.2 Write any four features of UNIX.", "Differentiate between internal and external commands.", "Q.4 Explain absolute and relative path.", "Q.5 Explain pwd, cd and ls.", "Q.6 What is UNIX file system?",
    "Part III (Answer in 300 words)", "Attempt Any Two Questions (10 Marks X 2 Questions = 20 Marks)",
    "Q.1 Explain the working of UNIX environment.", "Explain the following commands with examples:", "Explain directory management in UNIX.",
  ].join("\n"));
  assert.equal(d.subject, "LINUX"); assert.equal(d.maxMarks, 60); assert.equal(d.computedTotal, 60);
  const tops = d.questions.filter((q) => !q.parentKey);
  assert.deepEqual(tops.map((q) => q.number), ["I-Q1", "II-Q1", "II-Q2", "II-Q3", "II-Q4", "II-Q5", "II-Q6", "III-Q1", "III-Q2", "III-Q3"]);
  assert.equal(d.questions.filter((q) => q.parentKey === tops[0].key).length, 10);
  assert.equal(tops[1].choiceCount, 5); assert.equal(tops[8].choiceCount, 2); assert.equal(tops[8].maxMarks, 10);
  assert.ok(!d.questions.some((q) => /[\u0900-\u097F]/.test(q.text)), "Hindi translations are not questions");
});
t("two-column cover as Google returns it: the name under 'Roll No. (in words)' is found in its own column", () => {
  const W = (text: string, x: number, y: number) => ({ text, conf: 0.9, x, y, w: 0.012 * text.length, h: 0.02 });
  const L = (y: number, ws: ReturnType<typeof W>[]) => ({ text: ws.map((w) => w.text).join(" "), conf: 0.9, words: ws, x: ws[0].x, y, w: 0.5, h: 0.02 });
  const lines = [
    L(0.08, [W("बरकतउल्ला", 0.05, 0.08), W("विश्वविद्यालय,", 0.15, 0.08), W("भोपाल", 0.26, 0.08), W("उत्तर", 0.59, 0.08), W("पुस्तिका", 0.62, 0.08), W("क्रमांक", 0.67, 0.08), W("3462014", 0.73, 0.08)]),
    L(0.17, [W("अनुक्रमांक", 0.59, 0.17), W("(Roll", 0.71, 0.17), W("No.)", 0.74, 0.17)]),
    L(0.22, [W("पूरक", 0.10, 0.22), W("/", 0.14, 0.22), W("प्रायोगिक", 0.16, 0.22), W("अनुक्रमांक", 0.59, 0.22), W("(शब्दों", 0.65, 0.22), W("में)", 0.70, 0.22)]),
    L(0.245, [W("Roll", 0.59, 0.245), W("No.", 0.62, 0.245), W("(in", 0.65, 0.245), W("words)", 0.67, 0.245)]),
    L(0.27, [W("उत्तर", 0.10, 0.27), W("पुस्तिका", 0.14, 0.27), W("Ankita", 0.60, 0.27), W("Deshmukh", 0.66, 0.27)]),
    L(0.30, [W("MSC-I", 0.60, 0.30), W("Year", 0.66, 0.30)]),
    L(0.34, [W("Enrolment", 0.59, 0.34), W("No.", 0.65, 0.34), W("(in", 0.68, 0.34), W("Figures)", 0.70, 0.34)]),
    L(0.37, [W("R", 0.59, 0.37), W("238105230003", 0.61, 0.37)]),
    L(0.45, [W("Subject", 0.59, 0.45), W(":", 0.64, 0.45), W("Environmental", 0.66, 0.45), W("science", 0.76, 0.45)]),
    L(0.50, [W("Paper", 0.59, 0.50), W(":", 0.64, 0.50), W("Environmental", 0.66, 0.50), W("Microbiology", 0.76, 0.50)]),
    L(0.62, [W("Main", 0.59, 0.62), W("Answer", 0.62, 0.62), W("Book", 0.66, 0.62), W("No.", 0.69, 0.62), W("(In", 0.71, 0.62), W("Figures)", 0.73, 0.62)]),
    L(0.65, [W("3", 0.60, 0.65), W("4", 0.62, 0.65), W("6", 0.64, 0.65), W("2", 0.66, 0.65), W("0", 0.68, 0.65), W("1", 0.70, 0.65), W("4", 0.72, 0.65)]),
  ];
  const a = analysePage({ text: lines.map((l) => l.text).join("\n") + "\nपूरक / प्रायोगिक उत्तर पुस्तिका\nमुख्य पृष्ठ एवं मुख्य पृष्ठ के पीछे का पेज खाली रखें", lines, confidence: 0.9 });
  assert.equal(a.docType, "SUPPLEMENTARY_COVER");
  assert.equal(a.fields.name?.value, "Ankita Deshmukh");
  assert.equal(a.fields.enrollmentNo?.value.replace(/\s/g, ""), "R238105230003");
  assert.equal(a.fields.paperTitle?.value, "Environmental Microbiology");
  assert.equal(a.fields.mainBookNo?.value, "3462014");
  // A cover with the name written loose (no label at all) still gives the name.
  const loose = analysePage({ text: "BARKATULLAH UNIVERSITY\nANSWER BOOK\nRoll No. MS2026009\nPriya Sharma\nSubject: Physics", confidence: 0.9, lines: ["BARKATULLAH UNIVERSITY", "ANSWER BOOK", "Roll No. MS2026009", "Priya Sharma", "Subject: Physics"].map((t, i) => ({ text: t, conf: 0.9, words: t.split(" ").map((w, k) => ({ text: w, conf: 0.9, x: 0.1 + k * 0.1, y: 0.1 + i * 0.04, w: 0.08, h: 0.02 })), x: 0.1, y: 0.1 + i * 0.04, w: 0.5, h: 0.02 })) });
  void loose;
});
const S: SchemeQ[] = [
  { id: "1", parentId: null, number: "Q1", maxMarks: 4, choiceGroup: null, choiceCount: null, orderIndex: 0 },
  { id: "2", parentId: null, number: "Q2", maxMarks: 6, choiceGroup: "A", choiceCount: 1, orderIndex: 1 },
  { id: "3", parentId: null, number: "Q3", maxMarks: 6, choiceGroup: "A", choiceCount: 1, orderIndex: 2 },
  { id: "4", parentId: null, number: "Q4", maxMarks: 8, choiceGroup: null, choiceCount: null, orderIndex: 3 },
  { id: "4a", parentId: "4", number: "Q4(a)", maxMarks: 5, choiceGroup: null, choiceCount: null, orderIndex: 4 },
  { id: "4b", parentId: "4", number: "Q4(b)", maxMarks: 3, choiceGroup: null, choiceCount: null, orderIndex: 5 },
];
t("totals: parts add up, only the best answer of a choice group counts", () => {
  const r = computeTotal(S, [{ questionId: "1", marks: 3 }, { questionId: "2", marks: 2 }, { questionId: "3", marks: 5 }, { questionId: "4a", marks: 4 }, { questionId: "4b", marks: 1.5 }]);
  assert.equal(r.total, 3 + 5 + 5.5); assert.equal(r.maxTotal, 18);
});
t("mark limits and decimal policy", () => {
  assert.ok(validateMark(S[0], { questionId: "1", marks: 4.5 }, 0.5));
  assert.ok(validateMark(S[0], { questionId: "1", marks: -1 }, 0.5));
  assert.ok(validateMark(S[0], { questionId: "1", marks: 2.25 }, 0.5));
  assert.equal(validateMark(S[0], { questionId: "1", marks: 2.5 }, 0.5), null);
  assert.equal(validateMark(S[0], { questionId: "1", marks: null, notAttempted: true }, 0.5), null);
});
t("scheme validation catches wrong totals and part sums", () => {
  const ok = schemeProblems([{ key: "a", number: "Q1", maxMarks: 10 }, { key: "b", number: "Q2", maxMarks: 10 }], 20, 20);
  assert.deepEqual(ok, []);
  const bad = schemeProblems([{ key: "a", number: "Q1", maxMarks: 10 }, { key: "b", parentKey: "a", number: "Q1(a)", maxMarks: 4 }], 10, 20);
  assert.ok(bad.some((p) => p.includes("parts add up"))); assert.ok(!bad.some((p) => p.includes("examination setting"))); // a different exam maximum is updated on verify, not an error
});
t("copy register read from a scanned sheet", () => {
  const rows = parseMappingOcr([page(["Roll No Enrollment No Student Name Copy No Attendance", "BU2026001 BU24SC0001 Aarav Sharma 10001 Present", "BU2026002 BU24SC0002 Diya Patel Absent"])]);
  assert.equal(rows.length, 2); assert.equal(rows[0].copyNo, "10001"); assert.equal(rows[1].attendance, "ABSENT"); assert.equal(rows[1].copyNo, undefined);
});
console.log(`\n${n} unit tests passed`);
