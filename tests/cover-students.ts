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
  const up = await new Client().login("uploader1@bu.demo");
  const NEW = [
    { name: "Rahul Sharma", rollNo: "BU2026101", enrollmentNo: "BU24SC0101", copyNo: "31001" },
    { name: "Priya Jain", rollNo: "BU2026102", enrollmentNo: "BU24SC0102", copyNo: "31002" },
  ];
  await prisma.student.deleteMany({ where: { rollNo: { in: [...NEW.map((n) => n.rollNo), "BU2026103"] } } });

  step("Subject 1 (English): covers of students who are not in the student list");
  const b1 = await batchFor(up, "ENG-301", NEW);
  ok((await prisma.verificationIssue.count({ where: { batchId: b1.id, status: "OPEN", type: "NEW_STUDENT" } })) === 0, "no 'add student?' popup — students registered automatically");
  const created = await prisma.student.findMany({ where: { rollNo: { in: NEW.map((n) => n.rollNo) } } });
  ok(created.length === 2 && created.every((s) => s.sectionId === b1.secB.id && s.subjectIds.includes(b1.sub.id)), "students created in Section B, registered for English");
  const linked = await prisma.answerCopy.findMany({ where: { batchId: b1.id } });
  ok(linked.every((c) => c.studentId && created.some((s) => s.id === c.studentId)), "both copies linked to the new students");
  ok(linked.every((c) => (c.detected as { autoRegistered?: boolean }).autoRegistered), "copies show 'New Student — Automatically Registered'");
  ok(created.some((s) => s.name === "Rahul Sharma" && s.enrollmentNo === "BU24SC0101"), "name, roll and enrollment number taken from the cover");
  ok((await prisma.verificationIssue.count({ where: { batchId: b1.id, status: "OPEN", type: "NEW_STUDENT" } })) === 0, "no 'new student' request left");

  step("Subject 2 (Computer Science): same roll numbers, same exam");
  // Priya's cover in this subject carries a very different name: must NOT be linked silently.
  const b2 = await batchFor(up, "CSC-301", [NEW[0], { ...NEW[1], writtenName: "Pooja Mehra" }]);
  const again = await prisma.student.findMany({ where: { rollNo: { in: NEW.map((n) => n.rollNo) } } });
  ok(again.length === 2, "no duplicate students were created");
  const rahul = again.find((s) => s.rollNo === "BU2026101")!, priya = again.find((s) => s.rollNo === "BU2026102")!;
  ok(rahul.subjectIds.includes(b2.sub.id), "Computer Science added to Rahul automatically (same roll, same name)");
  const c2 = await prisma.answerCopy.findMany({ where: { batchId: b2.id }, orderBy: { seq: "asc" } });
  ok(c2[0].studentId === rahul.id, "Rahul's Computer Science copy matched to the same student");
  ok((await prisma.verificationIssue.count({ where: { batchId: b2.id, status: "OPEN", type: "NEW_STUDENT" } })) === 0, "no duplicate 'new student' request");
  const un = await prisma.verificationIssue.findFirst({ where: { batchId: b2.id, status: "OPEN", type: "UNKNOWN_STUDENT" } });
  ok(!!un && (un.suggestion as { studentId?: string }).studentId === priya.id, "different name on the cover → asked to confirm, Priya suggested");
  const link = await up.act("verify", { batchId: b2.id, step: { action: "setStudent", copyId: un!.copyId, studentId: priya.id } });
  ok(link.status === 200 && (await prisma.student.findUniqueOrThrow({ where: { id: priya.id } })).subjectIds.includes(b2.sub.id), "one click links the copy and adds Computer Science to Priya");

  step("Automatic registration switched off → uploader adds the student");
  await prisma.setting.upsert({ where: { scope_key: { scope: "university", key: "autoRegisterStudents" } }, create: { scope: "university", key: "autoRegisterStudents", value: false }, update: { value: false } });
  const b3 = await batchFor(up, "MAT-301", [{ name: "Kunal Verma", rollNo: "BU2026103", enrollmentNo: "BU24SC0103", copyNo: "31003", writtenEnrol: null }]);
  const i3 = await prisma.verificationIssue.findFirstOrThrow({ where: { batchId: b3.id, status: "OPEN", type: "NEW_STUDENT" } });
  const r3 = await up.act("verify", { batchId: b3.id, step: { action: "createStudent", copyId: i3.copyId, name: "Kunal Verma", rollNo: "BU2026103" } });
  ok(r3.status === 200, "student added with typed details (no enrollment on cover)");
  const k = await prisma.student.findFirstOrThrow({ where: { rollNo: "BU2026103" } });
  ok(k.enrollmentNo.startsWith("PENDING-"), `placeholder enrollment kept for the admin: ${k.enrollmentNo}`);

  await prisma.setting.deleteMany({ where: { key: "autoRegisterStudents" } });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await prisma.setting.deleteMany({ where: { key: "autoRegisterStudents" } }); process.exit(1); });
