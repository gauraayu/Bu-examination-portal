/** Bulk-scan separation by student (no database): npx tsx tests/separation.ts */
import assert from "node:assert/strict";
import { analysePage } from "../src/lib/cover";
import { wordsToLines, type OcrWord } from "../src/lib/ocr/types";
import { separate, type SepStudent } from "../src/lib/separation";

let n = 0, bad = 0;
const t = (name: string, fn: () => void) => { try { fn(); n++; console.log(`  ✓ ${name}`); } catch (e) { bad++; console.log(`  ✗ ${name}\n    ${(e as Error).message}`); } };
const W = (text: string, x: number, y: number, conf = 0.9): OcrWord => ({ text, x, y, w: Math.max(0.012, text.length * 0.011), h: 0.018, conf });
const line = (text: string, y: number, x = 0.08) => { let cx = x; return text.split(" ").map((w) => { const o = W(w, cx, y); cx += w.length * 0.011 + 0.008; return o; }); };
const page = (pageNo: number, ws: OcrWord[]) => { const lines = wordsToLines(ws); const o = { text: lines.map((l) => l.text).join("\n"), lines, confidence: 0.9 }; return { pageNo, analysis: analysePage(o), lines }; };
const body = (y = 0.4) => [...line("Q1. Molarity is the number of moles of solute per litre", y), ...line("of solution. Molality is moles per kg of solvent.", y + 0.04)];
const cover = (no: number, name: string, roll: string, copy: string) => page(no, [...line("BARKATULLAH UNIVERSITY, BHOPAL", 0.04, 0.3), ...line("ANSWER BOOK", 0.08, 0.38), ...line(`Name of Student : ${name}`, 0.2), ...line(`Roll No. : ${roll}`, 0.25), ...line(`Copy No. : ${copy}`, 0.3)]);
const S: SepStudent[] = [
  { id: "s1", name: "Rahul Sharma", rollNo: "BU2026101", enrollmentNo: "BU24SC0101" },
  { id: "s2", name: "Priya Jain", rollNo: "BU2026102", enrollmentNo: "BU24SC0102" },
  { id: "s3", name: "Kunal Verma", rollNo: "BU2026103", enrollmentNo: "BU24SC0103" },
];
const split = (pages: ReturnType<typeof page>[]) => separate(pages, S).groups.map((g) => g.pages.join(","));

t("printed covers: a new sheet at each cover", () => {
  assert.deepEqual(split([cover(1, "Rahul Sharma", "BU2026101", "1"), page(2, body()), page(3, body()), cover(4, "Priya Jain", "BU2026102", "2"), page(5, body())]), ["1,2,3", "4,5"]);
});
t("no printed cover: name at the top of page 1, next student's name on page 5 → pages 1–4 are the first student's", () => {
  const r = separate([page(1, [...line("Rahul Sharma", 0.05), ...body()]), page(2, body()), page(3, body()), page(4, body()), page(5, [...line("Priya Jain", 0.05), ...body()]), page(6, body())], S);
  assert.deepEqual(r.groups.map((g) => g.pages.join(",")), ["1,2,3,4", "5,6"]);
  assert.equal(r.groups[1].startedBy, "student-change");
  assert.equal(r.groups[0].cover?.fields.name?.value, "Rahul Sharma");
});
t("roll number alone at the top also starts the next student's sheet", () => {
  assert.deepEqual(split([page(1, [...line("Roll BU2026101", 0.05), ...body()]), page(2, body()), page(3, [...line("BU2026103", 0.05), ...body()]), page(4, body())]), ["1,2", "3,4"]);
});
t("the same student's name written on every page stays one sheet", () => {
  assert.deepEqual(split([page(1, [...line("Rahul Sharma", 0.05), ...body()]), page(2, [...line("Rahul Sharma", 0.05), ...body()]), page(3, [...line("Rahul  Sharma", 0.05), ...body()]), page(4, [...line("Priya Jain", 0.05), ...body()])]), ["1,2,3", "4"]);
});
t("labelled 'Name:' on inner pages works the same way", () => {
  assert.deepEqual(split([page(1, [...line("Name : Rahul Sharma", 0.05), ...body()]), page(2, body()), page(3, [...line("Name : Kunal Verma", 0.05), ...body()]), page(4, body())]), ["1,2", "3,4"]);
});
t("a cover followed by an unlabelled name of another student", () => {
  assert.deepEqual(split([cover(1, "Rahul Sharma", "BU2026101", "1"), page(2, body()), page(3, body()), page(4, body()), page(5, [...line("Priya Jain", 0.06), ...body()]), page(6, body())]), ["1,2,3,4", "5,6"]);
});
t("an unknown / misread name on an inner page never cuts a sheet", () => {
  assert.deepEqual(split([page(1, [...line("Rahul Sharma", 0.05), ...body()]), page(2, [...line("Name : Rxhol Shxrma", 0.05), ...body()]), page(3, body())]), ["1,2,3"]);
});
t("a student's name inside the answer text (lower on the page) is ignored", () => {
  assert.deepEqual(split([page(1, [...line("Rahul Sharma", 0.05), ...body()]), page(2, [...body(0.2), ...line("as Priya Jain showed in class", 0.6)])]), ["1,2"]);
});
t("blank first page: details on page 2 still belong to the same sheet", () => {
  const r = separate([page(1, body()), page(2, [...line("Kunal Verma", 0.05), ...body()]), page(3, body()), page(4, [...line("Rahul Sharma", 0.05)])], S);
  assert.deepEqual(r.groups.map((g) => g.pages.join(",")), ["1,2,3", "4"]);
  assert.equal(r.groups[0].cover?.fields.name?.value, "Kunal Verma");
});
t("masking boxes are produced for unlabelled names", () => {
  const r = separate([page(1, [...line("Rahul Sharma", 0.05), ...body()]), page(2, [...line("Priya Jain", 0.05)])], S);
  assert.ok(r.identities.get(1)!.boxes.length === 1 && r.identities.get(2)!.boxes.length === 1);
});
t("booklets with a table cover and 'ANSWER BOOKLET · Copy No. · Page 1 of 3' on every answer page", () => {
  const tcover = (no: number, name: string, roll: string, b: string) => page(no, [...line("DEMO EXAMINATION CENTRE", 0.04, 0.32), ...line("MAIN ANSWER BOOKLET", 0.065, 0.35), ...line("Student Name", 0.16), ...line(name, 0.161, 0.42), ...line("Roll Number", 0.22), ...line(roll, 0.221, 0.42), ...line("Answer Booklet No.", 0.34), ...line(b, 0.341, 0.42)]);
  const inner = (no: number, b: string, k: number) => page(no, [...line("ANSWER BOOKLET", 0.03, 0.06), ...line(`Copy No.: ${b}`, 0.03, 0.4), ...line(`Page ${k} of 3`, 0.03, 0.82), ...body(0.12)]);
  const pages = [tcover(1, "Rahul Sharma", "BU2026101", "AB-1"), inner(2, "AB-1", 1), inner(3, "AB-1", 2), inner(4, "AB-1", 3), tcover(5, "Priya Jain", "BU2026102", "AB-2"), inner(6, "AB-2", 1), inner(7, "AB-2", 2), tcover(8, "Kunal Verma", "BU2026103", "AB-3"), inner(9, "AB-3", 1)];
  assert.deepEqual(split(pages), ["1,2,3,4", "5,6,7", "8,9"]);
});
console.log(`\n${n} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
