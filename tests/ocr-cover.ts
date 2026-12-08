/** Cover-page reading against realistic handwriting OCR layouts (no database needed): npx tsx tests/ocr-cover.ts */
import assert from "node:assert/strict";
import { analysePage, normId } from "../src/lib/cover";
import { wordsToLines, type OcrPage, type OcrWord } from "../src/lib/ocr/types";

let n = 0, bad = 0;
const t = (name: string, fn: () => void) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (e) { bad++; console.log(`  ✗ ${name}\n    ${(e as Error).message}`); } };
/** Words placed like Google returns them: [text, x, y] with y in page fractions; handwriting gets lower confidence. */
const W = (text: string, x: number, y: number, conf = 0.95, h = 0.018): OcrWord => ({ text, x, y, w: Math.max(0.012, text.length * 0.011), h, conf });
const pg = (words: OcrWord[]): OcrPage => { const lines = wordsToLines(words); return { text: lines.map((l) => l.text).join("\n"), lines, confidence: 0.9 }; };
const header = (y = 0.04) => [W("BARKATULLAH", 0.3, y), W("UNIVERSITY,", 0.45, y), W("BHOPAL", 0.58, y), W("ANSWER", 0.38, y + 0.04), W("BOOK", 0.48, y + 0.04)];
const printed = (label: string, x: number, y: number) => label.split(" ").map((w, i, a) => W(w, x + a.slice(0, i).reduce((s, v) => s + v.length * 0.011 + 0.006, 0), y));

t("roll number written in boxes (B U 2 0 2 6 0 1 1)", () => {
  const p = pg([...header(), ...printed("Roll No.", 0.08, 0.2), ..."BU2026011".split("").map((c, i) => W(c, 0.2 + i * 0.03, 0.2, 0.8)), ...printed("Copy No.", 0.08, 0.25), ..."10011".split("").map((c, i) => W(c, 0.2 + i * 0.03, 0.25, 0.8))]);
  const a = analysePage(p);
  assert.equal(a.isCover, true, `isCover (score ${a.score}, ${a.signals.join(",")})`);
  assert.equal(a.fields.rollNo?.value, "BU2026011");
  assert.equal(a.fields.copyNo?.value, "10011");
});
t("number written in groups (BU 2026 011)", () => {
  const a = analysePage(pg([...header(), ...printed("Roll Number :", 0.08, 0.2), W("BU", 0.25, 0.2, 0.85), W("2026", 0.3, 0.2, 0.85), W("011", 0.38, 0.2, 0.85), ...printed("Copy No.", 0.08, 0.25), W("10011", 0.25, 0.25)]));
  assert.equal(a.fields.rollNo?.value, "BU2026011");
});
t("handwriting a little below the printed line (separate OCR line)", () => {
  const a = analysePage(pg([...header(), ...printed("Roll No.", 0.08, 0.2), W("BU2026011", 0.22, 0.212, 0.8, 0.026), ...printed("Name of Student :", 0.08, 0.27), W("Rahul", 0.3, 0.281, 0.8, 0.026), W("Sharma", 0.37, 0.281, 0.8, 0.026), ...printed("Copy No.", 0.08, 0.33), W("10011", 0.22, 0.34, 0.8, 0.026)]));
  assert.equal(a.fields.rollNo?.value, "BU2026011");
  assert.equal(a.fields.name?.value, "Rahul Sharma");
  assert.equal(a.isCover, true);
});
t("value written in a box under the label", () => {
  const a = analysePage(pg([...header(), ...printed("Roll No.", 0.08, 0.2), W("BU2026011", 0.09, 0.235, 0.8), ...printed("Copy No.", 0.5, 0.2), W("10011", 0.51, 0.235, 0.8)]));
  assert.equal(a.fields.rollNo?.value, "BU2026011");
  assert.equal(a.fields.copyNo?.value, "10011");
});
t("two fields on one line (Roll No ... Copy No ...)", () => {
  const a = analysePage(pg([...header(), ...printed("Roll No.", 0.08, 0.2), W("BU2026011", 0.2, 0.2, 0.85), ...printed("Copy No.", 0.5, 0.2), W("10011", 0.62, 0.2, 0.85)]));
  assert.equal(a.fields.rollNo?.value, "BU2026011");
  assert.equal(a.fields.copyNo?.value, "10011");
});
t("bare 'Name:' with roll number on the same line", () => {
  const a = analysePage(pg([...header(), ...printed("Name :", 0.08, 0.2), W("Priya", 0.16, 0.2, 0.85), W("Jain", 0.23, 0.2, 0.85), ...printed("Roll No :", 0.5, 0.2), W("BU2026012", 0.62, 0.2, 0.85), ...printed("Copy No.", 0.08, 0.25), W("10012", 0.2, 0.25)]));
  assert.equal(a.fields.name?.value, "Priya Jain");
  assert.equal(a.fields.rollNo?.value, "BU2026012");
});
t("Father's Name is never taken as the student's name", () => {
  const a = analysePage(pg([...header(), ...printed("Father's Name :", 0.08, 0.2), W("Ramesh", 0.3, 0.2), W("Jain", 0.38, 0.2), ...printed("Roll No.", 0.08, 0.25), W("BU2026012", 0.2, 0.25), ...printed("Copy No.", 0.08, 0.3), W("10012", 0.2, 0.3)]));
  assert.equal(a.fields.name, undefined);
});
t("Hindi labels (अनुक्रमांक, परीक्षार्थी का नाम, उत्तर पुस्तिका क्रमांक)", () => {
  const a = analysePage(pg([W("बरकतउल्ला", 0.3, 0.04), W("विश्वविद्यालय", 0.45, 0.04), W("उत्तर", 0.38, 0.08), W("पुस्तिका", 0.46, 0.08), W("अनुक्रमांक", 0.08, 0.2), W(":", 0.2, 0.2), W("BU2026013", 0.23, 0.2, 0.85), W("परीक्षार्थी", 0.08, 0.25), W("का", 0.19, 0.25), W("नाम", 0.23, 0.25), W(":", 0.28, 0.25), W("Kunal", 0.31, 0.25, 0.85), W("Verma", 0.38, 0.25, 0.85), W("उत्तर", 0.08, 0.3), W("पुस्तिका", 0.14, 0.3), W("क्रमांक", 0.24, 0.3), W("10013", 0.34, 0.3, 0.85)]));
  assert.equal(a.isCover, true, `score ${a.score}`);
  assert.equal(a.fields.rollNo?.value, "BU2026013");
  assert.equal(a.fields.name?.value, "Kunal Verma");
});
t("label variants: 'Roll. No', 'RollNo', 'Enrl. No', 'Ans. Book No', 'Booklet No'", () => {
  const a = analysePage(pg([...header(), ...printed("Roll. No", 0.08, 0.2), W("BU2026014", 0.2, 0.2), ...printed("Enrolment No.", 0.08, 0.25), W("BU24SC0014", 0.25, 0.25), ...printed("Ans. Book No.", 0.08, 0.3), W("10014", 0.25, 0.3)]));
  assert.equal(a.fields.rollNo?.value, "BU2026014"); assert.equal(a.fields.enrollmentNo?.value, "BU24SC0014"); assert.equal(a.fields.copyNo?.value, "10014");
  const b = analysePage(pg([...header(), ...printed("RollNo:", 0.08, 0.2), W("BU2026015", 0.18, 0.2), ...printed("Booklet No.", 0.08, 0.25), W("10015", 0.25, 0.25)]));
  assert.equal(b.fields.rollNo?.value, "BU2026015"); assert.equal(b.fields.copyNo?.value, "10015");
});
t("OCR look-alike letters still match the student list (O/0, I/1, S/5, B/8)", () => {
  assert.equal(normId("BU2O26O11"), normId("BU2026011"));
  assert.equal(normId("8U2026011"), normId("BU2026011"));
  assert.equal(normId("BU24SCOO1I"), normId("BU24SC0011"));
  assert.equal(normId("1OO11"), normId("10011"));
  assert.notEqual(normId("BU2026011"), normId("BU2026012"));
});
t("inner pages are not covers", () => {
  assert.equal(analysePage(pg([W("Page", 0.85, 0.03), W("2", 0.9, 0.03), W("Q3.", 0.08, 0.1, 0.8), W("Molarity", 0.15, 0.1, 0.8), W("is", 0.25, 0.1, 0.8), W("moles", 0.29, 0.1, 0.8)])).isCover, false);
  // A supplementary sheet that only repeats an empty "Roll No ____" box must not start a new answer sheet.
  assert.equal(analysePage(pg([...printed("Roll No.", 0.08, 0.03), W("______", 0.2, 0.03), W("Q4.", 0.08, 0.1, 0.8), W("Answer", 0.15, 0.1, 0.8)])).isCover, false);
});
t("a name alone or the answer text is never read as a field", () => {
  const a = analysePage(pg([W("The", 0.08, 0.1), W("name", 0.13, 0.1), W("of", 0.2, 0.1), W("the", 0.24, 0.1), W("compound", 0.3, 0.1), W("is", 0.4, 0.1), W("ethanol", 0.44, 0.1)]));
  assert.equal(a.isCover, false); assert.equal(a.fields.name, undefined);
});
t("masking covers handwriting written under the label", () => {
  const a = analysePage(pg([...header(), ...printed("Roll No.", 0.08, 0.2), W("BU2026011", 0.09, 0.235, 0.8), ...printed("Copy No.", 0.5, 0.2), W("10011", 0.51, 0.235, 0.8)]));
  const covers = (x: number, y: number) => a.identityBoxes.some((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  assert.ok(covers(0.12, 0.244), "roll number under its label is masked");
  assert.ok(covers(0.53, 0.244), "copy number under its label is masked");
});
// Layout of a common printed booklet: a table on the cover, and every answer page has a printed header
// "ANSWER BOOKLET   Copy No.: ____   Page 1 of 3".
const tableCover = (name: string, enrol: string, roll: string, booklet: string) => pg([
  ...printed("DEMO EXAMINATION CENTRE", 0.32, 0.04), ...printed("MAIN ANSWER BOOKLET", 0.35, 0.065),
  ...printed("Student Name", 0.1, 0.16), ...name.split(" ").map((w, i) => W(w, 0.42 + i * 0.09, 0.161, 0.82)),
  ...printed("Enrollment Number", 0.1, 0.19), W(enrol, 0.42, 0.191, 0.82),
  ...printed("Roll Number", 0.1, 0.22), W(roll, 0.42, 0.221, 0.82),
  ...printed("Programme / Semester", 0.1, 0.25), W("M.Sc.", 0.42, 0.251, 0.8), W("CS", 0.5, 0.251, 0.8),
  ...printed("Subject", 0.1, 0.28), W("Database", 0.42, 0.281, 0.8), W("Management", 0.52, 0.281, 0.8),
  ...printed("Subject Code", 0.1, 0.31), W("CS-101", 0.42, 0.311, 0.8),
  ...printed("Answer Booklet No.", 0.1, 0.34), W(booklet, 0.42, 0.341, 0.8),
]);
const innerPage = (booklet: string, n: number, of = 3) => pg([...printed("ANSWER BOOKLET", 0.06, 0.03), ...printed("Copy No.:", 0.4, 0.03), W(booklet, 0.5, 0.03, 0.7), ...printed(`Page ${n} of ${of}`, 0.82, 0.03), W("Q1", 0.06, 0.1, 0.8), W("What", 0.1, 0.1, 0.8), W("is", 0.16, 0.1, 0.8), W("DBMS?", 0.19, 0.1, 0.8), W("A", 0.06, 0.14, 0.8), W("database", 0.09, 0.14, 0.8), W("is", 0.19, 0.14, 0.8), W("in", 0.22, 0.14, 0.8), W("tables.", 0.25, 0.14, 0.8)]);
t("table-style cover is a cover, with name / roll / booklet number read from the cells", () => {
  const a = tableCover("Meera Patel", "23MSC0103", "230103", "AB-10103");
  const r = analysePage(a);
  assert.equal(r.isCover, true, `score ${r.score} ${r.signals.join(",")}`);
  assert.equal(r.fields.name?.value, "Meera Patel"); assert.equal(r.fields.rollNo?.value, "230103"); assert.equal(r.fields.enrollmentNo?.value, "23MSC0103"); assert.equal(r.fields.copyNo?.value, "AB-10103");
});
t("answer pages with a printed 'ANSWER BOOKLET · Copy No. · Page 1 of 3' header are NOT covers", () => {
  for (const k of [1, 2, 3]) {
    const r = analysePage(innerPage("AB-10103", k));
    assert.equal(r.isCover, false, `page ${k} isCover (score ${r.score})`);
    assert.equal(r.possibleCover, false, `page ${k} flagged as possible new sheet`);
    assert.equal(r.pageLabel, k);
    assert.equal(r.fields.rollNo, undefined);
  }
});
t("words like 'in' or '.:' are never taken as a roll / copy number", () => {
  const r = analysePage(pg([...printed("Roll No.", 0.08, 0.2), W("in", 0.2, 0.2), ...printed("Copy No.:", 0.08, 0.25), W(".:", 0.2, 0.25)]));
  assert.equal(r.fields.rollNo, undefined); assert.equal(r.fields.copyNo, undefined);
});
console.log(`\n${n} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
