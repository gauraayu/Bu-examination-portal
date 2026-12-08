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
const mock = (path: string, body?: unknown) => fetch(`http://127.0.0.1:9913${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((r) => r.text());
async function main() {
  const up = await new Client().login("uploader2@bu.demo");
  const chem = await prisma.subject.findFirstOrThrow({ where: { code: "PHY-301" } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: chem.id } });
  const secB = await prisma.section.findFirstOrThrow({ where: { name: "B", classId: (await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } })).classId } });
  const studs = await prisma.student.findMany({ where: { sectionId: secB.id }, orderBy: { rollNo: "asc" }, take: 2 });
  const ctx = { university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: chem.name, subjectCode: "PHY-301", examDate: "10-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" };
  const before = await prisma.aiUsage.count();

  step("Gemini reads the question paper");
  await mock("/set", { mode: "ok" });
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: secB.id });
  const qp = await up.upload(require("fs").readFileSync("/tmp/qp-sample.pdf"), "paper.pdf", "application/pdf");
  const r = await up.act<{ paperId: string }>("uploadPaper", { examSubjectId: es.id, fileId: qp.id, batchId: nb.data.id });
  await wait(async () => ["VERIFIED", "NEEDS_REVIEW"].includes((await prisma.questionPaper.findUniqueOrThrow({ where: { id: r.data.paperId } })).status), "paper read");
  const p = await prisma.questionPaper.findUniqueOrThrow({ where: { id: r.data.paperId } });
  const qs = await prisma.schemeQuestion.findMany({ where: { paperId: p.id }, orderBy: { orderIndex: "asc" } });
  const det = p.detected as { reader?: string; instructions?: string[] };
  ok(det.reader === "gemini", `paper read by Gemini (reader: ${det.reader})`);
  ok(qs.filter((q) => !q.parentId).map((q) => q.number).join(",") === "Q1,Q2,Q3", `questions: ${qs.map((q) => q.number).join(", ")}`);
  ok(!qs.some((q) => /answer all|figures in brackets/i.test(q.text ?? "")) && (det.instructions ?? []).length === 2, "instructions kept separate — never questions");
  ok(qs.filter((q) => q.parentId).map((q) => `${q.number}=${q.maxMarks}`).join(",") === "Q2(a)=12,Q2(b)=8", "sub-questions with their marks");
  ok(qs.filter((q) => q.choiceGroup).map((q) => q.number).join(",") === "Q2,Q3", "OR choice between Q2 and Q3");
  ok(p.status === "VERIFIED" && p.totalMarks === 30, `marks add up (10 + best of 20/20 = 30) → approved automatically (${p.status}, ${p.totalMarks})`);

  step("Gemini reads the handwritten cover (one PDF per student)");
  // OCR sees a cover whose roll number box is unreadable; Gemini reads it from the image.
  await mock("/set", { cover: { isCover: true, name: studs[0].name, rollNo: studs[0].rollNo, copyNo: "71001" } });
  const pdf = await bulkScanPdf(ctx, [{ name: studs[0].name, rollNo: studs[0].rollNo, enrollmentNo: studs[0].enrollmentNo, copyNo: "71001", writtenRoll: null, writtenEnrol: null }]);
  const f = await up.upload(pdf, `${studs[0].rollNo}.pdf`, "application/pdf");
  await up.act("addBatchFile", { batchId: nb.data.id, fileId: f.id, kind: "SCAN_SINGLE" });
  ok((await up.act("startProcessing", { batchId: nb.data.id })).status === 200, "OCR started");
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing");
  const c = await prisma.answerCopy.findFirstOrThrow({ where: { batchId: nb.data.id } });
  const d = c.detected as { fields: Record<string, { value: string }>; signals: string[] };
  ok(d.fields.rollNo?.value === studs[0].rollNo, `roll number read by Gemini: ${d.fields.rollNo?.value}`);
  ok(d.signals.some((x) => x.startsWith("read by Gemini")), "page marked as read by Gemini");
  ok(c.studentId === studs[0].id, "copy linked to the right student without any click");

  step("Cost is recorded");
  const rows = await prisma.aiUsage.findMany({ where: { failed: false }, orderBy: { createdAt: "desc" }, take: 5 });
  ok((await prisma.aiUsage.count()) - before >= 2, `${(await prisma.aiUsage.count()) - before} Gemini calls recorded`);
  ok(rows.every((x) => x.inputTokens > 0 && x.outputTokens > 0 && x.model.length > 0), `tokens recorded (e.g. ${rows[0].inputTokens} in / ${rows[0].outputTokens} out, ${rows[0].model})`);
  const calls = (JSON.parse(await (await fetch("http://127.0.0.1:9913/calls", { method: "POST" })).text()) as { key: boolean; keyInUrl: boolean; json: string; url: string; list?: boolean }[]).filter((x) => !x.list);
  ok(calls.every((x) => x.key && !x.keyInUrl && x.json === "application/json" && /models\/[\w.-]+:generateContent$/.test(x.url)), `requests use the key (in a header, never in the URL), JSON output and ${calls[0]?.url}`);
  // The OCR cost pages are hidden unless NEXT_PUBLIC_SHOW_OCR_COST=1: then they show the Gemini section.
  const res = await fetch(`${BASE}/admin/ocr`, { headers: { cookie: (await new Client().login("admin@bu.demo")).cookie }, redirect: "manual" });
  if (process.env.NEXT_PUBLIC_SHOW_OCR_COST === "1") { const page = await res.text(); ok(page.includes("AI reading (Gemini)") && page.includes("Pages read by Gemini"), "admin's OCR Cost page shows the Gemini section"); }
  else ok(res.status >= 300 && res.status < 400 || !(await res.text()).includes("Pages read by Gemini"), "OCR cost page is hidden from the admin");

  step("If Gemini fails, OCR rules are used and nothing breaks");
  await mock("/set", { mode: "fail" });
  const nb2 = await up.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: secB.id });
  const qp2 = await up.upload(require("fs").readFileSync("/tmp/qp-sample.pdf"), "paper2.pdf", "application/pdf");
  const r2 = await up.act<{ paperId: string }>("uploadPaper", { examSubjectId: es.id, fileId: qp2.id, batchId: nb2.data.id });
  await wait(async () => ["VERIFIED", "NEEDS_REVIEW"].includes((await prisma.questionPaper.findUniqueOrThrow({ where: { id: r2.data.paperId } })).status), "paper read", 180_000);
  const p2 = await prisma.questionPaper.findUniqueOrThrow({ where: { id: r2.data.paperId } });
  ok((p2.detected as { reader?: string }).reader === "ocr-rules" && ((p2.detected as { warnings?: string[] }).warnings ?? []).some((w) => w.includes("Gemini could not read")), "paper falls back to the OCR rules, with a note");
  ok((await prisma.aiUsage.count({ where: { failed: true } })) >= 1, "failed call recorded (no cost)");
  await mock("/set", { mode: "ok" });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
