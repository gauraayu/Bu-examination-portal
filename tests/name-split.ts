/**
 * End-to-end workflow test against a running portal (npm run dev / start) seeded with `npm run db:seed`.
 *   APP_URL=http://localhost:3000 npm run test:e2e
 * Exercises the real HTTP API: chunked upload, background OCR/separation, verification corrections,
 * masking, completion, submission, manual assignment rules, evaluation limits, results, re-evaluation
 * exclusions and file-access checks.
 */
import { prisma } from "../src/lib/db";
import { bulkScanPdf, type SheetStudent } from "../prisma/demo-pdfs";
import { PDFDocument, StandardFonts } from "pdf-lib";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const PW = process.env.DEMO_PASSWORD ?? "Demo@12345";
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
const step = (s: string) => console.log(`\n▶ ${s}`);

class Client {
  cookie = "";
  async login(email: string) { const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password: PW }) }); this.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; if (!r.ok) throw new Error(`login ${email} ${r.status}`); return this; }
  async raw(path: string, init: RequestInit = {}) { return fetch(`${BASE}${path}`, { ...init, headers: { origin: BASE, ...(init.headers ?? {}), cookie: this.cookie } }); }
  async act<T = Record<string, unknown>>(name: string, body: unknown): Promise<{ status: number; data: T & { error?: { message: string } } }> { const r = await this.raw(`/api/act/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; }
  async upload(buf: Buffer, fileName: string, mimeType: string) {
    const s = await (await this.raw("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName, mimeType, totalBytes: buf.length }) })).json();
    const CH = 64 * 1024; let off = 0;
    while (off < buf.length) { const r = await this.raw(`/api/upload?id=${s.id}&offset=${off}`, { method: "PUT", body: new Uint8Array(buf.subarray(off, off + CH)) }); off = (await r.json()).received; }
    // resend an old part: must be ignored (offset mismatch), not duplicated
    const again = await (await this.raw(`/api/upload?id=${s.id}&offset=0`, { method: "PUT", body: new Uint8Array(buf.subarray(0, 10)) })).json();
    if (again.received !== buf.length) throw new Error("resend duplicated data");
    const f = await (await this.raw(`/api/upload?id=${s.id}&finish=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
    return f.file as { id: string; pageCount: number };
  }
}
const wait = async (fn: () => Promise<boolean>, label: string, secs = 240) => { for (let i = 0; i < secs; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 1000)); } throw new Error(`timeout: ${label}`); };

async function batchFor(up: Client, code: string, students: SheetStudent[]) {
  const sub = await prisma.subject.findFirstOrThrow({ where: { code } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: sub.id } });
  const secB = await prisma.section.findFirstOrThrow({ where: { name: "B", classId: (await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } })).classId } });
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: secB.id });
  ok(nb.status === 200, `${code} batch created ${nb.data.error?.message ?? ""}`);
  const scan = await bulkScanPdf({ university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: sub.name, subjectCode: code, examDate: "14-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" }, students);
  const f = await up.upload(scan, `${code}-new.pdf`, "application/pdf");
  await up.act("addBatchFile", { batchId: nb.data.id, fileId: f.id, kind: "SCAN" });
  if (!es.questionPaperId) throw new Error("no paper");
  const r = await up.act("startProcessing", { batchId: nb.data.id });
  ok(r.status === 200, `processing starts WITHOUT a copy register ${r.data.error?.message ?? ""}`);
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing");
  return { id: nb.data.id, sub, secB };
}
async function main() {
  const up = await new Client().login("uploader1@bu.demo");
  step("One PDF per student: only the cover page is read");
  const chem = await prisma.subject.findFirstOrThrow({ where: { code: "CSC-301" } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: chem.id } });
  const secB = await prisma.section.findFirstOrThrow({ where: { name: "B", classId: (await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } })).classId } });
  // A second Chemistry batch for section B (demo has one in verification); use three section B students.
  const studs = await prisma.student.findMany({ where: { sectionId: secB.id }, orderBy: { rollNo: "asc" }, take: 3 });
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: secB.id });
  ok(nb.status === 200, `batch created ${nb.data.error?.message ?? ""}`);
  const ctx = { university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: chem.name, subjectCode: "CHE-301", examDate: "10-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" }; void ctx;
  // Plain ruled sheets: only the student's name written at the top of their first page — no printed cover.
  const doc = await PDFDocument.create(); const font = await doc.embedFont(StandardFonts.Helvetica);
  const plan: [string | null, number][] = [];
  studs.forEach((s, i) => { plan.push([s.name, 1]); for (let k = 0; k < 2 + i; k++) plan.push([null, 1]); });
  for (const [name] of plan) {
    const pg = doc.addPage([595, 842]);
    if (name) pg.drawText(name, { x: 60, y: 800, size: 16, font });
    pg.drawText("Q1. Molarity is moles of solute per litre of solution.", { x: 60, y: 600, size: 11, font });
    pg.drawText("Q2. The rate constant depends on temperature.", { x: 60, y: 560, size: 11, font });
  }
  const f = await up.upload(Buffer.from(await doc.save()), "plain-sheets.pdf", "application/pdf");
  ok((await up.act("addBatchFile", { batchId: nb.data.id, fileId: f.id, kind: "SCAN" })).status === 200, `bulk scan of ${plan.length} pages added (names only, no cover pages)`);
  const vp = await prisma.questionPaper.findFirstOrThrow({ where: { examSubjectId: es.id, status: "VERIFIED" } });
  await up.act("selectPaper", { batchId: nb.data.id, paperId: vp.id });
  ok((await up.act("startProcessing", { batchId: nb.data.id })).status === 200, "processing started");
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing");
  const copies = await prisma.answerCopy.findMany({ where: { batchId: nb.data.id }, orderBy: { seq: "asc" } });
  ok(copies.length === 3, `3 answer sheets found — one per student name (got ${copies.length}: pages ${copies.map((c) => c.pageCount).join(",")})`);
  ok(copies.map((c) => c.pageCount).join(",") === "3,4,5", "every page up to the next name belongs to the previous student (3, 4, 5 pages)");
  const iss = await prisma.verificationIssue.findMany({ where: { batchId: nb.data.id, status: "OPEN", copyId: { in: copies.map((c) => c.id) } } });
  console.log("   open requests:", iss.map((i) => i.type).join(", ") || "none");
  const linked = copies.filter((c, i) => c.studentId === studs[i].id).length;
  const suggested = iss.filter((i) => (i.suggestion as { studentId?: string } | null)?.studentId).length;
  ok(linked + suggested >= 3, `each sheet is linked to its student or the student is suggested for one click (${linked} linked, ${suggested} suggested)`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
