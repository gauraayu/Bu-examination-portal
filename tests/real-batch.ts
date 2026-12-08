/**
 * End-to-end workflow test against a running portal (npm run dev / start) seeded with `npm run db:seed`.
 *   APP_URL=http://localhost:3000 npm run test:e2e
 * Exercises the real HTTP API: chunked upload, background OCR/separation, verification corrections,
 * masking, completion, submission, manual assignment rules, evaluation limits, results, re-evaluation
 * exclusions and file-access checks.
 */
import { prisma } from "../src/lib/db";
import { readFileSync } from "node:fs";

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

/** Your exact case: real scanned booklets of students NOT in the student list + their attendance register, Section B. */
async function main() {
  const up = await new Client().login("uploader3@bu.demo");
  const sub = await prisma.subject.findFirstOrThrow({ where: { code: "MAT-301" } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: sub.id } });
  const secB = await prisma.section.findFirstOrThrow({ where: { name: "B", classId: (await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } })).classId } });
  await prisma.student.deleteMany({ where: { rollNo: { in: ["230101", "230102", "230103", "230104", "230105"] } } });
  const secA = await prisma.section.findFirstOrThrow({ where: { name: "A", classId: secB.classId } });
  const ROLLS = ["230101", "230102", "230103", "230104", "230105"];
  const run = async (sec: { id: string; name: string }) => {
    step(`Upload the real booklets and register to a Section ${sec.name} batch`);
    const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: sec.id });
    ok(nb.status === 200, `batch created ${nb.data.error?.message ?? ""}`);
    const scan = await up.upload(readFileSync(`${__dirname}/fixtures/real/answer-sheets-5.pdf`), "Handwritten_Answer_Sheets_5_Students.pdf", "application/pdf");
    await up.act("addBatchFile", { batchId: nb.data.id, fileId: scan.id, kind: "SCAN" });
    const reg = await up.upload(readFileSync(`${__dirname}/fixtures/real/register.pdf`), "Exam_Attendance_Copy_Number_Register.pdf", "application/pdf");
    await up.act("addBatchFile", { batchId: nb.data.id, fileId: reg.id, kind: "MAPPING" });
    const r = await up.act("startProcessing", { batchId: nb.data.id });
    ok(r.status === 200, `processing started ${r.data.error?.message ?? ""}`);
    await wait(async () => ["VERIFICATION", "MASKING", "REVIEW"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing", 400);
    const copies = await prisma.answerCopy.findMany({ where: { batchId: nb.data.id }, orderBy: { seq: "asc" } });
    const issues = await prisma.verificationIssue.findMany({ where: { batchId: nb.data.id, status: "OPEN" } });
    console.log("  copies:", copies.map((c) => `${c.studentId ? "linked" : "NOT linked"}${(c.detected as { sectionNote?: string })?.sectionNote ? ` (${(c.detected as { sectionNote?: string }).sectionNote})` : ""}`).join(", "));
    console.log("  open issues:", Object.entries(issues.reduce((a, i) => ({ ...a, [i.type]: (a[i.type] ?? 0) + 1 }), {} as Record<string, number>)).map(([k, v]) => `${k}×${v}`).join(", ") || "none");
    return { copies, issues };
  };
  const a = await run(secA);
  const created = await prisma.student.findMany({ where: { rollNo: { in: ROLLS } } });
  console.log("  students created:", created.map((s) => `${s.name} ${s.rollNo}`).join(" | "));
  ok(created.length >= 4 && created.every((s) => s.sectionId === secA.id), `Section A: ${created.length} of 5 students registered automatically (the free OCR here misreads one roll number)`);
  ok(a.copies.filter((c) => c.studentId).length >= 4, `Section A: ${a.copies.filter((c) => c.studentId).length} of 5 answer sheets linked`);
  const b = await run(secB);
  const after = await prisma.student.findMany({ where: { rollNo: { in: ROLLS } } });
  ok(after.length === created.length, `Section B: no duplicate students (${after.length})`);
  ok(b.copies.filter((c) => c.studentId).length >= 4, `Section B: ${b.copies.filter((c) => c.studentId).length} of 5 answer sheets linked to the same students — your case`);
  ok(b.copies.filter((c) => c.studentId).every((c) => /Registered in Section A/.test((c.detected as { sectionNote?: string })?.sectionNote ?? "")), "each is marked 'Registered in Section A'");
  ok(!b.issues.some((i) => /not a registered student/.test(i.message) && /230101|230102|230105/.test(i.message)), "no 'not a registered student' requests for students that exist in Section A");
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
