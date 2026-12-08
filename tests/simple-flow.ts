import { prisma } from "../src/lib/db";
import { bulkScanPdf, registerXlsx } from "../prisma/demo-pdfs";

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


/** The simple upload flow: upload → Process Documents → (automatic) → Mark all absent → Submit Batch for Evaluation. */
async function main() {
  const up = await new Client().login("uploader1@bu.demo");
  const step = (s: string) => console.log(`\n▶ ${s}`);
  step("Create a batch for a subject/section without one");
  const ess = await prisma.examSubject.findMany();
  let nb: { id: string } | null = null; let sectionId = ""; let esId = "";
  for (const es of ess) {
    const exam = await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } });
    for (const sec of await prisma.section.findMany({ where: { classId: exam.classId } })) {
      if (await prisma.uploadBatch.findFirst({ where: { examSubjectId: es.id, sectionId: sec.id } })) continue;
      const r = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: sec.id });
      if (r.status === 200) { nb = r.data; sectionId = sec.id; esId = es.id; break; }
    }
    if (nb) break;
  }
  ok(!!nb, "batch created");
  if (!nb) process.exit(1);
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: esId } });
  const subj = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
  const studs = await prisma.student.findMany({ where: { sectionId, subjectIds: { has: es.subjectId } }, orderBy: { rollNo: "asc" } });
  const present = studs.slice(0, 3);
  ok(studs.length > 3, `${studs.length} registered students, 3 answer sheets scanned`);
  const scan = await bulkScanPdf({ university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: subj.name, subjectCode: subj.code, examDate: "14-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" }, present.map((s, i) => ({ name: s.name, rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, copyNo: String(15100 + i) })));
  const f = await up.upload(scan, "simple.pdf", "application/pdf");
  ok((await up.act("addBatchFile", { batchId: nb.id, fileId: f.id, kind: "SCAN" })).status === 200, "answer sheets uploaded");
  const b0 = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.id } });
  if (!b0.questionPaperId) {
    const paper = await prisma.questionPaper.findFirst({ where: { examSubjectId: esId, status: "VERIFIED" } });
    if (paper) await up.act("selectPaper", { batchId: nb.id, paperId: paper.id });
  }

  step("One button: Process Documents");
  const t0 = Date.now();
  const r = await up.act("startProcessing", { batchId: nb.id });
  ok(r.status === 200, `processing started ${r.data.error?.message ?? ""}`);
  const msgs = new Set<string>();
  await wait(async () => { const j = await prisma.job.findFirst({ where: { batchId: nb!.id }, orderBy: { createdAt: "desc" } }); if (j?.message) msgs.add(j.message); return (await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb!.id } })).status === "READY"; }, "automatic processing and masking", 300);
  ok(true, `processed and names hidden automatically in ${((Date.now() - t0) / 1000).toFixed(0)} s — no other button pressed`);
  const pj = await prisma.job.findFirstOrThrow({ where: { batchId: nb.id, type: "PROCESS_BATCH" } });
  ok([...msgs].some((m) => /answer sheet page \d+ of \d+|Identifying|Matching/.test(m)) || /Matching student records/.test(pj.message ?? ""), `progress shows plain step messages (${[...msgs, pj.message].join(" | ")})`);
  ok(![...msgs].some((m) => /OCR/.test(m)), "progress messages use plain words (no 'OCR')");
  const copies = await prisma.answerCopy.findMany({ where: { batchId: nb.id } });
  ok(copies.length === 3 && copies.every((c) => c.studentId && c.maskStatus === "DONE"), "3 answer sheets separated, matched and masked");
  const missing = await prisma.verificationIssue.findMany({ where: { batchId: nb.id, status: "OPEN", type: "NO_ANSWER_SHEET" } });
  ok(missing.length === studs.length - 3, `${missing.length} students listed as missing (not marked absent automatically)`);
  ok((await prisma.verificationIssue.count({ where: { batchId: nb.id, status: "OPEN", type: { not: "NO_ANSWER_SHEET" } } })) === 0, "Needs Attention is empty");

  step("Submit is blocked until missing students are handled");
  const early = await up.act("completeAndSubmit", { batchId: nb.id });
  ok(early.status === 422, `submit refused with a clear reason: ${early.data.error?.message}`);

  step("Mark selected / all as absent");
  const one = await up.act<{ message: string }>("markAbsentMany", { batchId: nb.id, studentIds: [missing[0].studentId!], reason: "Absent in the examination" });
  ok(one.status === 200, `mark one absent: ${one.data.message}`);
  ok((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.id } })).status === "READY", "marking absent does not undo the hidden names");
  const rest = missing.slice(1).map((m) => m.studentId!);
  if (rest.length) { const all = await up.act<{ message: string }>("markAbsentMany", { batchId: nb.id, studentIds: rest, reason: "Absent in the examination" }); ok(all.status === 200, `mark all absent: ${all.data.message}`); }
  ok((await prisma.batchAbsentee.count({ where: { batchId: nb.id } })) === studs.length - 3, "all missing students recorded as absent");
  const linkedTry = await up.act<{ message: string }>("markAbsentMany", { batchId: nb.id, studentIds: [present[0].id], reason: "Absent in the examination" });
  ok(linkedTry.status === 200 && /skipped/.test(linkedTry.data.message), "a student with an answer sheet is not marked absent");

  step("One button: Submit Batch for Evaluation");
  const sub = await up.act<{ message: string }>("completeAndSubmit", { batchId: nb.id });
  ok(sub.status === 200, `submitted: ${sub.data.message ?? sub.data.error?.message}`);
  ok((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.id } })).status === "SUBMITTED", "batch status is SUBMITTED");
  ok((await up.raw(`/upload/${nb.id}`)).status === 200, "simple page opens");
  ok((await up.raw(`/upload/${nb.id}?advanced=1`)).status === 200, "advanced view still opens");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
