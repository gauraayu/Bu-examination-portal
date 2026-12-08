/**
 * End-to-end workflow test against a running portal (npm run dev / start) seeded with `npm run db:seed`.
 *   APP_URL=http://localhost:3000 npm run test:e2e
 * Exercises the real HTTP API: chunked upload, background OCR/separation, verification corrections,
 * masking, completion, submission, manual assignment rules, evaluation limits, results, re-evaluation
 * exclusions and file-access checks.
 */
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

async function main() {
  const up = await new Client().login("uploader1@bu.demo");
  const admin = await new Client().login("admin@bu.demo");

  step("Access rules");
  ok((await up.act("assignBatch", { batchId: "x", facultyId: "y" })).status === 403, "uploader cannot assign batches");
  ok((await fetch(`${BASE}/api/act/createBatch`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status === 401, "anonymous request is rejected");
  ok((await up.raw("/api/act/createBatch", { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" })).status === 403, "cross-site write is blocked");

  step("Chemistry Section B: resolve every verification request");
  const chemB = await prisma.uploadBatch.findFirstOrThrow({ where: { code: "BU-B00006" } });
  const types = new Set((await prisma.verificationIssue.findMany({ where: { batchId: chemB.id, status: "OPEN" } })).map((i) => i.type));
  for (const t of ["NAME_MISMATCH", "COPY_NO_MISMATCH", "POSSIBLE_NEW_SHEET", "MISSING_PAGES", "NO_ANSWER_SHEET"]) ok(types.has(t), `flagged: ${t.toLowerCase().replace(/_/g, " ")}`);
  // The sheet without a roll number is now identified through the copy number register (no request needed).
  const fromReg = (await prisma.answerCopy.findMany({ where: { batchId: chemB.id } })).filter((c) => (c.detected as { fromRegister?: boolean } | null)?.fromRegister);
  ok(types.has("ROLL_NOT_DETECTED") || fromReg.length > 0, `sheet without a roll number: ${types.has("ROLL_NOT_DETECTED") ? "flagged" : `identified via the register (${fromReg.length})`}`);
  ok((await up.act("startMasking", { batchId: chemB.id })).status === 422, "masking is refused while requests are open");
  ok((await up.act("markCompleted", { batchId: chemB.id })).status === 409, "completion is refused before verification");
  for (let round = 0; round < 25; round++) {
    const open = await prisma.verificationIssue.findMany({ where: { batchId: chemB.id, status: "OPEN" }, orderBy: { createdAt: "asc" } });
    if (!open.length) break;
    const i = open[0]; const sug = (i.suggestion ?? {}) as Record<string, unknown>;
    let stepBody: Record<string, unknown>;
    if (sug.action === "SPLIT") stepBody = { action: "split", copyId: i.copyId, atPageNo: sug.atPage };
    else if (typeof sug.copyNo === "string" && i.copyId) stepBody = { action: "setCopyNo", copyId: i.copyId, copyNo: sug.copyNo };
    else if (typeof sug.studentId === "string" && i.copyId && i.type === "ROLL_NOT_DETECTED") stepBody = { action: "setStudent", copyId: i.copyId, studentId: sug.studentId };
    else if (i.type === "NO_ANSWER_SHEET") stepBody = { action: "markAbsent", studentId: i.studentId, reason: "Absent (verified with attendance sheet)" };
    else stepBody = { action: "confirm", issueId: i.id, note: "Checked against the physical answer book" };
    const r = await up.act("verify", { batchId: chemB.id, step: stepBody });
    if (r.status !== 200) { ok(false, `${i.type} → ${stepBody.action}: ${r.data.error?.message}`); break; }
  }
  const left = await prisma.verificationIssue.count({ where: { batchId: chemB.id, status: "OPEN" } });
  ok(left === 0, "all verification requests resolved (each correction re-validated the batch)");
  const resolved = await prisma.verificationIssue.findFirst({ where: { batchId: chemB.id, status: "RESOLVED", resolvedBy: { not: "SYSTEM" } } });
  ok(!!resolved?.resolvedBy && !!resolved.resolvedAt, "resolution records who and when");
  const pagesTotal = await prisma.scanPage.count({ where: { batchId: chemB.id } });
  const assigned = await prisma.scanPage.count({ where: { batchId: chemB.id, OR: [{ copyId: { not: null } }, { excludedReason: { not: null } }] } });
  ok(pagesTotal === assigned, `every page (${pagesTotal}) belongs to an answer sheet or is set aside — none discarded`);
  const split = await prisma.answerCopy.findMany({ where: { batchId: chemB.id } });
  ok(split.length === 6, `separation corrected: the joined sheets were split (6 answer sheets for 6 scanned students, found ${split.length})`);

  step("Masking, completion, submission");
  const stNow = (await prisma.uploadBatch.findUniqueOrThrow({ where: { id: chemB.id } })).status;
  ok(["MASKING", "READY"].includes(stNow), `masking started BY ITSELF when the last request was resolved (status ${stNow}) — no extra click`);
  await wait(async () => (await prisma.uploadBatch.findUniqueOrThrow({ where: { id: chemB.id } })).status === "READY", "masking");
  const masked = await prisma.answerCopy.findMany({ where: { batchId: chemB.id, studentId: { not: null } } });
  ok(masked.every((c) => c.anonymousId?.startsWith("BU-COPY-") && c.maskedFileId && c.originalFileId), "each sheet has an anonymous ID, a masked copy and the original");
  const r1 = await up.act("markCompleted", { batchId: chemB.id });
  ok(r1.status === 200, `batch marked completed ${r1.data.error?.message ?? ""}`);
  ok((await up.act("submitBatch", { batchId: chemB.id })).status === 200, "batch submitted to admin");
  ok((await up.act("verify", { batchId: chemB.id, step: { action: "confirm", issueId: "x" } })).status === 409, "no corrections after submission");

  step("Manual assignment rules (Physics Section B)");
  const phyB = await prisma.uploadBatch.findFirstOrThrow({ where: { code: "BU-B00007" } });
  const cands = (await admin.act<{ candidates: { facultyId: string; name: string; eligible: boolean; reasons: string[] }[] }>("candidates", { batchId: phyB.id })).data.candidates;
  const owner = await prisma.faculty.findUniqueOrThrow({ where: { id: phyB.responsibleFacultyId } });
  ok(cands.find((c) => c.facultyId === owner.id)?.reasons.includes("owns this batch"), "batch owner is not eligible");
  const uploaderUser = await prisma.user.findUniqueOrThrow({ where: { id: phyB.uploaderUserId } });
  ok(uploaderUser.role === "UPLOADER" && !cands.some((c) => c.eligible && c.facultyId === owner.id), "uploader's faculty (the owner) is excluded");
  ok((await admin.act("assignBatch", { batchId: phyB.id, facultyId: owner.id })).status === 422, "server refuses assigning the owner");
  const phyTeacher = await prisma.faculty.findUniqueOrThrow({ where: { id: cands.find((c) => c.eligible)!.facultyId } });
  const phyTeacherUser = await prisma.user.findUniqueOrThrow({ where: { id: phyTeacher.userId } });
  const otherFac = await prisma.faculty.findFirstOrThrow({ where: { collegeId: phyB.collegeId, id: { notIn: [phyTeacher.id] } } });
  const otherUser = await prisma.user.findUniqueOrThrow({ where: { id: otherFac.userId } });
  ok((await admin.act("assignBatch", { batchId: phyB.id, facultyId: phyTeacher.id })).status === 200, "whole batch assigned manually to an eligible teacher");
  ok((await admin.act("assignBatch", { batchId: phyB.id, facultyId: phyTeacher.id })).status === 422, "no duplicate active assignment");

  step("Evaluation");
  const ev = await new Client().login(phyTeacherUser.email);
  const evals = await prisma.evaluation.findMany({ where: { batchAssignmentId: (await prisma.batchAssignment.findFirstOrThrow({ where: { batchId: phyB.id, isActive: true } })).id } });
  const paper = await prisma.schemeQuestion.findMany({ where: { paperId: phyB.questionPaperId! }, orderBy: { orderIndex: "asc" } });
  const leaves = paper.filter((q) => !paper.some((k) => k.parentId === q.id));
  const over = await ev.act("saveEvaluation", { evaluationId: evals[0].id, marks: [{ questionId: leaves[0].id, marks: leaves[0].maxMarks + 1 }], annotations: [] });
  ok(over.status === 422, "marks above the maximum are rejected by the server");
  const half = await ev.act("saveEvaluation", { evaluationId: evals[0].id, marks: [{ questionId: leaves[0].id, marks: 0.3 }], annotations: [] });
  ok(half.status === 422, "marks outside the decimal step are rejected");
  const ticksOnly = await ev.act<{ total: number }>("saveEvaluation", { evaluationId: evals[0].id, marks: [], annotations: [{ clientId: "a1", page: 2, type: "tick", data: { x: 0.5, y: 0.5 } }, { clientId: "a2", page: 2, type: "tick", data: { x: 0.5, y: 0.6 } }] });
  ok(ticksOnly.status === 200 && ticksOnly.data.total === 0, "ticks never change marks (draft total 0)");
  const incomplete = await ev.act("saveEvaluation", { evaluationId: evals[0].id, marks: [], annotations: [], submit: true });
  ok(incomplete.status === 422, "cannot submit with unmarked questions");
  const other = await new Client().login(otherUser.email);
  ok((await other.act("saveEvaluation", { evaluationId: evals[0].id, marks: [], annotations: [] })).status === 403, "another teacher cannot open this evaluation");
  for (const e of evals) {
    const g = new Map<string, number>();
    const marks = leaves.flatMap((q) => { const top = q.parentId ? paper.find((x) => x.id === q.parentId)! : q; if (top.choiceGroup && !q.parentId) { const n = g.get(top.choiceGroup) ?? 0; if (n >= (top.choiceCount ?? 1)) return []; g.set(top.choiceGroup, n + 1); } return [{ questionId: q.id, marks: Math.floor(q.maxMarks * 0.6 * 2) / 2 }]; });
    const r = await ev.act("saveEvaluation", { evaluationId: e.id, marks, annotations: [{ clientId: "c", page: 1, type: "comment", data: { x: 0.3, y: 0.3, text: "Checked" } }], overallRemarks: "Satisfactory", submit: true });
    if (r.status !== 200) { ok(false, `submit ${r.data.error?.message}`); break; }
  }
  ok((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: phyB.id } })).status === "EVALUATED", `all ${evals.length} copies submitted → batch evaluated`);
  ok((await ev.act("saveEvaluation", { evaluationId: evals[0].id, marks: [], annotations: [] })).status === 409, "submitted marks cannot be edited");

  step("Results");
  const physicsES = phyB.examSubjectId;
  ok((await admin.act("publishResults", { examinationId: phyB.examinationId, examSubjectId: physicsES, sectionId: phyB.sectionId })).status === 422, "cannot publish before verifying");
  ok((await admin.act("verifyResults", { examinationId: phyB.examinationId, examSubjectId: physicsES, sectionId: phyB.sectionId })).status === 200, "results verified");
  const pub = await admin.act<{ count: number }>("publishResults", { examinationId: phyB.examinationId, examSubjectId: physicsES, sectionId: phyB.sectionId });
  ok(pub.status === 200 && pub.data.count > 0, `results published (${pub.data.count})`);
  for (const f of ["xlsx", "csv", "pdf"]) { const r = await admin.raw(`/api/export?type=consolidated&examinationId=${phyB.examinationId}&format=${f}`); ok(r.status === 200 && (await r.arrayBuffer()).byteLength > 200, `consolidated marksheet downloads as ${f}`); }
  const pending = await prisma.result.count({ where: { examSubjectId: (await prisma.uploadBatch.findUniqueOrThrow({ where: { id: chemB.id } })).examSubjectId, sectionId: chemB.sectionId } });
  ok(pending === 0, "Chemistry Section B has no result rows yet (pending, never zero)");

  step("Re-evaluation");
  const mgr = admin; // only the College Admin raises, assigns and decides re-evaluation
  const rvm = await new Client().login("reeval@bu.demo");
  const req = await prisma.reevalRequest.findFirstOrThrow({ where: { status: "PENDING_ASSIGNMENT" } });
  const origEval = await prisma.evaluation.findFirstOrThrow({ where: { copyId: req.copyId, kind: "ORIGINAL" } });
  ok((await mgr.act("assignReeval", { requestId: req.id, facultyId: origEval.facultyId })).status === 422, "original evaluator is excluded");
  const reqBatch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: (await prisma.answerCopy.findUniqueOrThrow({ where: { id: req.copyId } })).batchId } });
  ok((await mgr.act("assignReeval", { requestId: req.id, facultyId: reqBatch.responsibleFacultyId })).status === 422, "batch owner is excluded");
  ok((await rvm.act("assignReeval", { requestId: req.id })).status === 403, "re-evaluation manager cannot assign (admin only)");
  ok((await rvm.act("raiseReeval", { resultId: req.resultId, reason: "manager tries to raise" })).status === 403, "re-evaluation manager cannot raise a request (admin only)");
  ok((await mgr.act("assignReeval", { requestId: req.id })).status === 200, "assigned automatically to an eligible teacher");
  const ra = await prisma.reevalAssignment.findFirstOrThrow({ where: { requestId: req.id, isActive: true } });
  const reEval = await prisma.evaluation.findFirstOrThrow({ where: { reevalAssignmentId: ra.id } });
  ok((await prisma.questionMark.count({ where: { evaluationId: reEval.id } })) === 0 && (await prisma.annotation.count({ where: { evaluationId: reEval.id } })) === 0, "re-evaluator starts with a clean copy (no earlier marks or annotations)");
  const reUser = await prisma.user.findUniqueOrThrow({ where: { id: (await prisma.faculty.findUniqueOrThrow({ where: { id: ra.facultyId } })).userId } });
  const re = await new Client().login(reUser.email);
  const om = await prisma.questionMark.findMany({ where: { evaluationId: origEval.id } });
  const rs = await re.act("saveEvaluation", { evaluationId: reEval.id, marks: om.map((m) => ({ questionId: m.questionId, marks: m.notAttempted ? null : m.marks, notAttempted: m.notAttempted })), annotations: [], submit: true });
  ok(rs.status === 200, "re-evaluation submitted");
  const before = await prisma.result.findUniqueOrThrow({ where: { id: req.resultId } });
  ok((await mgr.act("decideReeval", { requestId: req.id, policy: "HIGHER" })).status === 200, "comparison approved with the 'higher' policy");
  const after = await prisma.result.findUniqueOrThrow({ where: { id: req.resultId } });
  ok(after.version === before.version + 1 && after.revised, "result updated as a new version (old versions kept)");

  step("Fresh upload through the API (chunked, resumable) and background OCR");
  const mathES = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: (await prisma.subject.findFirstOrThrow({ where: { code: "MAT-301" } })).id } });
  const secB = await prisma.section.findFirstOrThrow({ where: { name: "B", classId: (await prisma.examination.findUniqueOrThrow({ where: { id: mathES.examinationId } })).classId } });
  const studs = await prisma.student.findMany({ where: { sectionId: secB.id }, orderBy: { rollNo: "asc" }, take: 3 });
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: mathES.id, sectionId: secB.id });
  ok(nb.status === 200, `batch created (responsible faculty = uploader's faculty) ${nb.data.error?.message ?? ""}`);
  const scan = await bulkScanPdf({ university: "Barkatullah University, Bhopal", college: "BU Institute of Sciences", collegeCode: "BUIS", examination: "B.Sc. Semester III Examination, November 2026", subject: "Mathematics", subjectCode: "MAT-301", examDate: "14-11-2026", session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" }, studs.map((s, i) => ({ name: s.name, rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, copyNo: String(12100 + i) })));
  const f = await up.upload(scan, "math-b.pdf", "application/pdf");
  ok(f.pageCount === 9, `PDF uploaded in parts; page count ${f.pageCount}`);
  ok((await up.act("addBatchFile", { batchId: nb.data.id, fileId: f.id, kind: "SCAN" })).status === 200, "scan added");
  const f2 = await up.upload(scan, "math-b-copy.pdf", "application/pdf");
  ok((await up.act("addBatchFile", { batchId: nb.data.id, fileId: f2.id, kind: "SCAN" })).status === 409, "duplicate file is detected");
  const reg = await registerXlsx([...studs.map((s, i) => ({ rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, name: s.name, copyNo: String(12100 + i), attendance: "Present" as const })), ...(await prisma.student.findMany({ where: { sectionId: secB.id }, orderBy: { rollNo: "asc" }, skip: 3 })).map((s) => ({ rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, name: s.name, copyNo: null, attendance: "Absent" as const }))]);
  const rf = await up.upload(reg, "register.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  await up.act("addBatchFile", { batchId: nb.data.id, fileId: rf.id, kind: "MAPPING" });
  ok((await up.act("startProcessing", { batchId: nb.data.id })).status === 200, "OCR and separation queued");
  await wait(async () => ["VERIFICATION", "MASKING", "READY"].includes((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status), "processing");
  const copies = await prisma.answerCopy.findMany({ where: { batchId: nb.data.id } });
  ok(copies.length === 3 && copies.every((c) => c.studentId), "3 answer sheets separated and matched");
  ok((await prisma.batchAbsentee.count({ where: { batchId: nb.data.id } })) === 5, "students marked absent in the register are recorded as absent");
  ok((await prisma.verificationIssue.count({ where: { batchId: nb.data.id, status: "OPEN" } })) === 0, "clean batch needs no verification");

  step("One-click flow: hiding names starts by itself, then one Submit button");
  await wait(async () => (await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status === "READY", "automatic masking");
  ok(true, "clean batch: student details hidden automatically with no extra click");
  const nbCopies = await prisma.answerCopy.findMany({ where: { batchId: nb.data.id } });
  ok(nbCopies.every((c) => c.maskStatus === "DONE" && c.anonymousId), "every answer sheet has an anonymous ID");
  const sub = await up.act("completeAndSubmit", { batchId: nb.data.id });
  ok(sub.status === 200, `"Submit Batch for Evaluation" works in one click ${sub.data.error?.message ?? ""}`);
  ok((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: nb.data.id } })).status === "SUBMITTED", "batch is submitted to the admin");

  step("File access");
  const anyMasked = await prisma.answerCopy.findFirstOrThrow({ where: { batchId: chemB.id, maskedFileId: { not: null } } });
  const { signedFileUrl } = await import("../src/lib/files/signed-url");
  const adminUser = await prisma.user.findUniqueOrThrow({ where: { email: "admin@bu.demo" } });
  const url = await signedFileUrl(anyMasked.originalFileId!, adminUser.id);
  ok((await admin.raw(url)).status === 200, "admin opens an original copy through a signed link");
  ok((await ev.raw(url)).status === 403, "the same link does not work for another user");
  const evUser = phyTeacherUser;
  ok((await ev.raw(await signedFileUrl(anyMasked.originalFileId!, evUser.id))).status === 403, "a teacher cannot open an original (unmasked) copy");

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
