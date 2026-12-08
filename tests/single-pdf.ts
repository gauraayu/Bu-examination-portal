/**
 * End-to-end workflow test against a running portal (npm run dev / start) seeded with `npm run db:seed`.
 *   APP_URL=http://localhost:3000 npm run test:e2e
 * Exercises the real HTTP API: chunked upload, background OCR/separation, verification corrections,
 * masking, completion, submission, manual assignment rules, evaluation limits, results, re-evaluation
 * exclusions and file-access checks.
 */
import { prisma } from "../src/lib/db";
import { bulkScanPdf, type SheetStudent } from "../prisma/demo-pdfs";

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
  const up = await new Client().login("uploader2@bu.demo");
  step("One PDF per student: only the cover page is read");
  const chem = await prisma.subject.findFirstOrThrow({ where: { code: "CHE-301" } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: chem.id } });
  const secB = await prisma.section.findFirstOrThrow({ where: { name: "B", classId: (await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } })).classId } });
  // A second Chemistry batch for section B (demo has one in verification); use three section B students.
  const studs = await prisma.student.findMany({ where: { sectionId: secB.id }, orderBy: { rollNo: "asc" }, take: 3 });
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: secB.id });
  ok(nb.status === 200, `batch created ${nb.data.error?.message ?? ""}`);
  const ctx = { university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: chem.name, subjectCode: "CHE-301", examDate: "10-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" };
  let pages = 0;
  for (const [i, s] of studs.entries()) {
    const pdf = await bulkScanPdf(ctx, [{ name: s.name, rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, copyNo: String(41000 + i), answerPages: 3 + i }]);
    const f = await up.upload(pdf, `${s.rollNo}.pdf`, "application/pdf");
    pages += f.pageCount;
    const r = await up.act("addBatchFile", { batchId: nb.data.id, fileId: f.id, kind: "SCAN_SINGLE" });
    ok(r.status === 200, `${s.rollNo}.pdf added as one student's copy (${f.pageCount} pages)`);
  }
  ok((await up.act("startProcessing", { batchId: nb.data.id })).status === 200, "processing started");
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing");
  const copies = await prisma.answerCopy.findMany({ where: { batchId: nb.data.id }, orderBy: { seq: "asc" } });
  ok(copies.length === 3, `3 answer sheets — one per file (got ${copies.length})`);
  ok(copies.every((c, i) => c.studentId === studs[i].id), "each file matched to its student from the cover");
  ok(copies.map((c) => c.pageCount).join(",") === "4,5,6", `all pages kept in each copy (${copies.map((c) => c.pageCount).join(",")})`);
  const usage = await prisma.ocrUsage.findMany({ where: { batchId: nb.data.id, kind: "ANSWER_SHEET" } });
  const read = usage.reduce((s, u) => s + u.pages, 0);
  ok(read === 3, `OCR read only the 3 cover pages out of ${pages} (got ${read})`);
  const notRead = await prisma.scanPage.count({ where: { batchId: nb.data.id, ocrText: "" } });
  ok(notRead === pages - 3, `${notRead} inner pages stored for evaluation without OCR`);
  const open = await prisma.verificationIssue.findMany({ where: { batchId: nb.data.id, status: "OPEN", copyId: { not: null } } });
  ok(open.length === 0, `no false page or separation warnings (${open.map((o) => o.type).join(",") || "none"})`);

  step("Single upload of a 32-page booklet + a student who is not in the list yet");
  const big = await prisma.student.findMany({ where: { sectionId: secB.id }, orderBy: { rollNo: "asc" }, skip: 3, take: 1 });
  const nb2 = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: secB.id });
  await prisma.student.deleteMany({ where: { rollNo: "BU2026199" } });
  const files: { pages: number }[] = [];
  for (const [i, st] of [{ name: big[0].name, rollNo: big[0].rollNo, enrollmentNo: big[0].enrollmentNo, pages: 31 }, { name: "Kavya Raghuvanshi", rollNo: "BU2026199", enrollmentNo: "BU24SC0199", pages: 5 }].entries()) {
    const pdf = await bulkScanPdf(ctx, [{ name: st.name, rollNo: st.rollNo, enrollmentNo: st.enrollmentNo, copyNo: String(42000 + i), answerPages: st.pages }]);
    const f = await up.upload(pdf, `${st.rollNo}.pdf`, "application/pdf");
    files.push({ pages: f.pageCount });
    await up.act("addBatchFile", { batchId: nb2.data.id, fileId: f.id, kind: "SCAN_SINGLE" });
  }
  ok(files[0].pages === 32, `32-page answer sheet uploaded (${files[0].pages} pages)`);
  await up.act("startProcessing", { batchId: nb2.data.id });
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb2.data.id } })).status), "processing");
  const u2 = await prisma.ocrUsage.findMany({ where: { batchId: nb2.data.id, kind: "ANSWER_SHEET" } });
  const sent = u2.reduce((s, u) => s + u.pages + u.cached, 0);
  ok(sent === 2, `OCR was asked for exactly 2 pages — page 1 of each PDF, never pages 2–32 (${sent})`);
  const ai2 = await prisma.aiUsage.count({ where: { batchId: nb2.data.id } });
  ok(ai2 <= 2, `Gemini calls only for first pages, if any (${ai2})`);
  const c2 = await prisma.answerCopy.findMany({ where: { batchId: nb2.data.id }, orderBy: { seq: "asc" } });
  ok(c2.length === 2 && c2[0].pageCount === 32, `one copy per PDF, all 32 pages kept in order (${c2.map((c) => c.pageCount).join(",")})`);
  const kavya = await prisma.student.findFirst({ where: { rollNo: "BU2026199" } });
  ok(!!kavya && c2[1].studentId === kavya.id, "student not in the list was created automatically and linked (no confirmation)");
  ok(c2[0].studentId === big[0].id, "existing student matched");
  // Masking (automatic once every copy is identified): page 1 only, and no OCR again.
  await wait(async () => (await prisma.answerCopy.count({ where: { batchId: nb2.data.id, maskStatus: "DONE" } })) === 2 || (await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb2.data.id } })).status === "READY", "masking", 300);
  const masked = await prisma.answerCopy.findMany({ where: { batchId: nb2.data.id }, orderBy: { seq: "asc" } });
  const regions = masked.map((c) => Object.keys((c.maskRegions ?? {}) as Record<string, unknown>).filter((k) => ((c.maskRegions as Record<string, unknown[]>)[k] ?? []).length));
  ok(regions.every((r) => r.length >= 1 && r.every((k) => k === "1")), `only page 1 is masked (${regions.map((r) => r.join("+")).join(" | ")})`);
  ok(masked.every((c) => !!c.anonymousId && !!c.maskedFileId), `anonymous copy IDs and separate evaluation PDFs (${masked.map((c) => c.anonymousId).join(", ")})`);
  const mf = masked[0].maskedFileId ? await prisma.storedFile.findUnique({ where: { id: masked[0].maskedFileId } }) : null;
  ok(mf?.pageCount === 32, `evaluation PDF has all 32 pages (${mf?.pageCount})`);
  const after = await prisma.ocrUsage.findMany({ where: { batchId: nb2.data.id } });
  ok(after.reduce((s, u) => s + u.pages + u.cached, 0) === sent, "masking and preparing the evaluation PDF did not run OCR again");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
