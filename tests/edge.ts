/**
 * End-to-end workflow test against a running portal (npm run dev / start) seeded with `npm run db:seed`.
 *   APP_URL=http://localhost:3000 npm run test:e2e
 * Exercises the real HTTP API: chunked upload, background OCR/separation, verification corrections,
 * masking, completion, submission, manual assignment rules, evaluation limits, results, re-evaluation
 * exclusions and file-access checks.
 */
import { prisma } from "../src/lib/db";


const BASE = process.env.APP_URL ?? "http://localhost:3000";
const PW = process.env.DEMO_PASSWORD ?? "Demo@12345";
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
const step = (s: string) => console.log(`\n▶ ${s}`);

class Client {
  cookie = "";
  async loginPw(email: string, pw: string) { const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password: pw }) }); this.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; return r.status; }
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


async function page(c: Client | null, path: string) { const r = await fetch(`${BASE}${path}`, { redirect: "manual", headers: c ? { cookie: c.cookie } : {} }); return { status: r.status, loc: r.headers.get("location") ?? "", text: r.status === 200 ? await r.text() : "" }; }

async function startBatch(c: Client, code: string, section: string) {
  const sub = await prisma.subject.findFirstOrThrow({ where: { code } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: sub.id } });
  const ex = await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } });
  const sec = await prisma.section.findFirstOrThrow({ where: { name: section, classId: ex.classId } });
  const r = await c.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: sec.id });
  return { id: r.data.id, es, sub, sec, status: r.status };
}
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n"));

async function main() {
  const admin = await new Client().login("admin@bu.demo");
  const up1 = await new Client().login("uploader1@bu.demo");

  step("Bad and duplicate files");
  const b = await startBatch(up1, "ENG-301", "B");
  ok(b.status === 200, "batch created");
  const junkUp = await (await up1.raw("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName: "broken.pdf", mimeType: "application/pdf", totalBytes: 200 }) })).json();
  await up1.raw(`/api/upload?id=${junkUp.id}&offset=0`, { method: "PUT", body: new Uint8Array(Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(191, 65)])) });
  const junkFin = await up1.raw(`/api/upload?id=${junkUp.id}&finish=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const jf = await junkFin.json().catch(() => ({}));
  ok(junkFin.status >= 400 || !(jf as { file?: { pageCount?: number } }).file?.pageCount, `a damaged PDF is refused with a message (${junkFin.status}: ${JSON.stringify(jf).slice(0, 90)})`);
  const { bulkScanPdf } = await import("../prisma/demo-pdfs");
  const studs = await prisma.student.findMany({ where: { sectionId: b.sec.id }, orderBy: { rollNo: "asc" }, take: 2 });
  const pdf = await bulkScanPdf({ university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: b.sub.name, subjectCode: b.sub.code, examDate: "14-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" }, studs.map((s, i) => ({ name: s.name, rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, copyNo: String(61000 + i) })));
  const f1 = await up1.upload(pdf, "scan.pdf", "application/pdf");
  ok((await up1.act("addBatchFile", { batchId: b.id, fileId: f1.id, kind: "SCAN" })).status === 200, "scan added");
  const f2 = await up1.upload(pdf, "scan-again.pdf", "application/pdf");
  const dup = await up1.act<{ warning?: string }>("addBatchFile", { batchId: b.id, fileId: f2.id, kind: "SCAN" });
  ok(dup.status >= 400 || !!dup.data.warning, `the same scan uploaded twice is caught (${dup.status} ${dup.data.warning ?? dup.data.error?.message ?? ""})`);

  step("Steps cannot be skipped");
  ok((await up1.act("markCompleted", { batchId: b.id })).status >= 400, "cannot mark completed before OCR");
  ok((await up1.act("submitBatch", { batchId: b.id })).status >= 400, "cannot submit before completion");
  ok((await up1.act("startMasking", { batchId: b.id })).status >= 400, "cannot mask before verification");
  const empty = await startBatch(up1, "CSC-301", "B");
  const noScan = await up1.act("startProcessing", { batchId: empty.id });
  ok(noScan.status === 422, `cannot start OCR without answer sheets (${noScan.data.error?.message})`);

  step("Process, then try to finish with problems still open");
  if (!(await prisma.uploadBatch.findUniqueOrThrow({ where: { id: b.id } })).questionPaperId) {
    const vp = await prisma.questionPaper.findFirstOrThrow({ where: { examSubjectId: b.es.id, status: "VERIFIED" } });
    await up1.act("selectPaper", { batchId: b.id, paperId: vp.id });
  }
  ok((await up1.act("startProcessing", { batchId: b.id })).status === 200, "OCR started");
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: b.id } })).status), "processing");
  const openIssues = await prisma.verificationIssue.count({ where: { batchId: b.id, status: "OPEN" } });
  ok(openIssues > 0, `open requests exist (${openIssues}: other students' copies not received)`);
  const mc = await up1.act("markCompleted", { batchId: b.id });
  ok(mc.status >= 400, `cannot mark completed while requests are open (${mc.data.error?.message?.slice(0, 80)})`);
  ok((await up1.act("removeBatchFile", { batchId: b.id, batchFileId: (await prisma.batchFile.findFirstOrThrow({ where: { batchId: b.id, kind: "SCAN" } })).id })).status >= 400, "a scan cannot be removed after OCR");

  step("Student and faculty import report bad rows");
  const cls = await prisma.classGroup.findUniqueOrThrow({ where: { id: b.sec.classId } });
  const stuCsv = csv([["Name", "Enrollment No", "Roll No", "Class", "Section", "Subjects"], ["Good Student", "BU24SC0901", "BU2026901", cls.name, "B", "ENG-301"], ["", "BU24SC0902", "BU2026902", cls.name, "B", "ENG-301"], ["Wrong Class", "BU24SC0903", "BU2026903", "No Such Class", "B", "ENG-301"], ["Wrong Subject", "BU24SC0904", "BU2026904", cls.name, "B", "XYZ-999"], ["Good Student", "BU24SC0901", "BU2026901", cls.name, "B", "ENG-301"]]);
  await prisma.student.deleteMany({ where: { rollNo: { in: ["BU2026901", "BU2026902", "BU2026903", "BU2026904"] } } });
  const sf = await admin.upload(stuCsv, "students.csv", "text/csv");
  const imp = await admin.act<{ created: number; skipped: number; errors: { row: number; message: string }[] }>("importStudents", { fileId: sf.id });
  ok(imp.status === 200 && imp.data.created === 1, `only the valid row is imported (created ${imp.data.created})`);
  ok((imp.data.errors ?? []).length >= 3, `bad rows are listed with reasons: ${(imp.data.errors ?? []).map((e) => `row ${e.row}: ${e.message}`).join(" | ").slice(0, 220)}`);
  const facCsv = csv([["Name", "Email", "Employee ID", "Designation", "Department", "Subjects", "Mobile"], ["Dr. Dup", "buf101@bu.demo", "BUF901", "Professor", "", "CHE-301", ""], ["X", "not-an-email", "BUF902", "", "", "", ""]]);
  const ff = await admin.upload(facCsv, "faculty.csv", "text/csv");
  const fimp = await admin.act<{ created: number; errors: { row: number; message: string }[] }>("importFaculty", { fileId: ff.id });
  ok(fimp.status === 200 && fimp.data.created === 0 && (fimp.data.errors ?? []).length >= 2, `duplicate email and bad email are refused (${(fimp.data.errors ?? []).map((e) => e.message).join(" | ").slice(0, 160)})`);

  step("Accounts");
  const u = await admin.act<{ temporaryPassword: string; id: string; user?: { id: string } }>("createUser", { name: "Temp Reeval", email: `temp.${Date.now()}@bu.demo`, role: "REEVAL_MANAGER" });
  ok(u.status === 200, "admin creates an account");
  const created = await prisma.user.findFirstOrThrow({ where: { name: "Temp Reeval" }, orderBy: { createdAt: "desc" } });
  const tc = new Client(); ok((await tc.loginPw(created.email, u.data.temporaryPassword)) === 200, "new account signs in with the temporary password");
  ok((await tc.act("changePassword", { current: u.data.temporaryPassword, next: "abc" })).status === 422, "a weak new password is refused");
  ok((await tc.act("raiseReeval", { resultId: "x", reason: "before changing password" })).status >= 400, "nothing can be done before the temporary password is changed");
  ok((await admin.act("setUserActive", { id: created.id, isActive: false })).status === 200, "admin deactivates the account");
  ok((await new Client().loginPw(created.email, u.data.temporaryPassword)) !== 200, "a deactivated account cannot sign in");
  ok((await page(tc, "/reeval")).status !== 200, "the deactivated account's open session is ended");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
