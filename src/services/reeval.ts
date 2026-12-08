import "server-only";
import { z } from "zod";
import { prisma, withTx, nextNumber, lockDoc } from "@/lib/db";
import { audit, notify } from "@/lib/audit";
import { conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { getSetting } from "@/lib/settings";
import { round2 } from "@/lib/utils";
import type { SessionUser } from "@/lib/auth/session";
import { equivalentSubjects, facultyLoad } from "./assignment";

/** Only the College Admin (and Super Admin) raise, assign, decide or reject re-evaluation. The Re-Evaluation Manager can view and report. */
const CAN_RAISE = ["SUPER_ADMIN", "COLLEGE_ADMIN"];
const CAN_MANAGE = ["SUPER_ADMIN", "COLLEGE_ADMIN"];

export async function searchStudents(user: SessionUser, q: { text?: string; examinationId?: string; classId?: string; subjectId?: string; collegeId?: string }) {
  const collegeId = user.role === "SUPER_ADMIN" ? q.collegeId : user.collegeId!;
  const t = q.text?.trim();
  // only students who have at least one published result can be re-evaluated
  const published = await prisma.result.findMany({ where: { status: "PUBLISHED", isAbsent: false, ...(collegeId ? { collegeId } : {}) }, select: { studentId: true } });
  const ids = [...new Set(published.map((r) => r.studentId))];
  return prisma.student.findMany({
    where: { id: { in: ids }, ...(collegeId ? { collegeId } : {}), ...(q.classId ? { classId: q.classId } : {}), ...(q.subjectId ? { subjectIds: { has: q.subjectId } } : {}), ...(t ? { OR: [{ name: { contains: t, mode: "insensitive" } }, { rollNo: { contains: t, mode: "insensitive" } }, { enrollmentNo: { contains: t, mode: "insensitive" } }] } : {}) },
    take: 500, orderBy: [{ sectionId: "asc" }, { rollNo: "asc" }],
  });
}

/** The student's evaluated subjects, with whether re-evaluation can be requested. */
export async function studentSubjects(studentId: string) {
  const results = await prisma.result.findMany({ where: { studentId, status: "PUBLISHED" } });
  const ess = new Map((await prisma.examSubject.findMany({ where: { id: { in: results.map((r) => r.examSubjectId) } } })).map((e) => [e.id, e]));
  const subs = new Map((await prisma.subject.findMany({ where: { id: { in: [...ess.values()].map((e) => e.subjectId) } } })).map((s) => [s.id, s]));
  const exams = new Map((await prisma.examination.findMany({ where: { id: { in: results.map((r) => r.examinationId) } } })).map((e) => [e.id, e]));
  const reqs = await prisma.reevalRequest.findMany({ where: { studentId } });
  return results.map((r) => {
    const es = ess.get(r.examSubjectId)!;
    const open = reqs.find((q) => q.resultId === r.id && !["DECIDED", "REJECTED"].includes(q.status));
    return { resultId: r.id, exam: exams.get(r.examinationId)?.name ?? "", subject: subs.get(es.subjectId)?.name ?? "", code: subs.get(es.subjectId)?.code ?? "", marks: r.marks, maxMarks: r.maxMarks, status: r.status, isAbsent: r.isAbsent, revised: r.revised, openRequest: open ? { id: open.id, code: open.code, status: open.status } : null, canRequest: !r.isAbsent && r.marks != null && !!r.copyId && !open && ["SUBMITTED", "VERIFIED", "PUBLISHED"].includes(r.status), why: r.isAbsent ? "Student was absent" : !r.copyId ? "No answer sheet uploaded" : r.marks == null || r.status === "PENDING" ? "Answer sheet not checked yet" : "" };
  });
}

export const raiseInput = z.object({ resultId: z.string(), reason: z.string().trim().min(5).max(1000), supportingFileId: z.string().optional().nullable(), deadline: z.coerce.date().optional(), assignTo: z.string().optional().nullable() });
export async function raiseRequest(user: SessionUser, i: z.infer<typeof raiseInput>) {
  if (!CAN_RAISE.includes(user.role)) throw forbidden();
  const r = await prisma.result.findUnique({ where: { id: i.resultId } });
  if (!r) throw notFound();
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== r.collegeId) throw forbidden();
  if (!r.copyId || r.marks == null || !["SUBMITTED", "VERIFIED", "PUBLISHED"].includes(r.status)) throw unprocessable("Re-evaluation is possible only after the answer sheet has been checked and submitted");
  if (await prisma.reevalRequest.findFirst({ where: { resultId: r.id, status: { notIn: ["DECIDED", "REJECTED"] } } })) throw conflict("A re-evaluation request for this subject is already open");
  if (i.supportingFileId) {
    const f = await prisma.storedFile.findUnique({ where: { id: i.supportingFileId } });
    if (!f || f.createdById !== user.id) throw notFound("Supporting document not found");
    await prisma.storedFile.update({ where: { id: f.id }, data: { kind: "SUPPORTING_DOC", collegeId: r.collegeId } });
  }
  // "AUTO" (or empty) = least-busy eligible teacher, "LATER" = assign from the request page, anything else = that teacher
  const assignTo = i.assignTo == null ? "LATER" : i.assignTo.trim() || "AUTO"; // not sent (API/seed) = assign later
  if (assignTo !== "AUTO" && assignTo !== "LATER") {
    const c = (await reevalCandidatesForResult(r.id)).find((x) => x.facultyId === assignTo);
    if (!c) throw unprocessable("Teacher not found");
    if (!c.eligible) throw unprocessable(`${c.name} cannot re-evaluate this sheet: ${c.reasons.join(", ")}.`);
  }
  const days = await getSetting("reevalDeadlineDays", r.collegeId);
  const n = await nextNumber(prisma, "REEVAL");
  const q = await prisma.reevalRequest.create({ data: { code: `RE-${new Date().getFullYear()}-${String(n).padStart(4, "0")}`, collegeId: r.collegeId, copyId: r.copyId, studentId: r.studentId, examSubjectId: r.examSubjectId, resultId: r.id, originalMarks: r.marks, reason: i.reason, supportingFileId: i.supportingFileId ?? null, deadline: i.deadline ?? new Date(Date.now() + days * 86400_000), raisedById: user.id } });
  await audit(prisma, { user, collegeId: r.collegeId, action: "REEVAL_REQUESTED", entityType: "ReevalRequest", entityId: q.id, summary: `${q.code}: ${i.reason}` });
  if (assignTo !== "LATER") {
    try { await assignReeval(user, q.id, assignTo === "AUTO" ? null : assignTo); }
    catch { /* no eligible teacher right now — the request stays "pending assignment" and can be assigned from its page */ }
  }
  return q;
}

/**
 * Teachers who may re-evaluate a sheet. Excluded on the server: the original evaluator, the batch owner,
 * the uploader (if a teacher), and anyone who already re-evaluated this sheet. Same college and subject only.
 */
export async function reevalCandidates(requestId: string) {
  const q = await prisma.reevalRequest.findUniqueOrThrow({ where: { id: requestId } });
  return candidatesFor(q);
}

/** Same list before a request exists — used by the Re-Evaluate form to offer a teacher. */
export async function reevalCandidatesForResult(resultId: string) {
  const r = await prisma.result.findUniqueOrThrow({ where: { id: resultId } });
  if (!r.copyId) return [];
  return candidatesFor({ copyId: r.copyId, examSubjectId: r.examSubjectId, collegeId: r.collegeId });
}

async function candidatesFor(q: { copyId: string; examSubjectId: string; collegeId: string }) {
  const copy = await prisma.answerCopy.findUniqueOrThrow({ where: { id: q.copyId } });
  const batch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: copy.batchId } });
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: q.examSubjectId } });
  const subs = await equivalentSubjects(es.subjectId);
  const priorEvaluators = new Set((await prisma.evaluation.findMany({ where: { copyId: copy.id } })).map((e) => e.facultyId));
  const fac = await prisma.faculty.findMany({ where: { collegeId: q.collegeId } });
  const users = new Map((await prisma.user.findMany({ where: { id: { in: fac.map((f) => f.userId) } } })).map((u) => [u.id, u]));
  const teach = await prisma.facultySubject.findMany({ where: { subjectId: { in: subs } } });
  const out = [];
  for (const f of fac) {
    const u = users.get(f.userId)!;
    const r: string[] = [];
    const orig = await prisma.evaluation.findFirst({ where: { copyId: copy.id, facultyId: f.id, kind: "ORIGINAL" } });
    if (orig) r.push("original evaluator");
    else if (priorEvaluators.has(f.id)) r.push("already re-evaluated this sheet");
    if (f.id === batch.responsibleFacultyId) r.push("batch owner");
    if (u.id === batch.uploaderUserId) r.push("uploaded this sheet");
    if (!teach.some((t) => t.facultyId === f.id)) r.push("does not teach this subject");
    if (!u.isActive) r.push("inactive");
    if (!f.isAvailable) r.push("unavailable");
    const load = await facultyLoad(f.id);
    if (load + 1 > f.maxCopies) r.push("at workload limit");
    out.push({ facultyId: f.id, name: u.name, employeeId: f.employeeId, load, eligible: !r.length, reasons: r });
  }
  return out.sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.load - b.load);
}

export async function assignReeval(user: SessionUser, requestId: string, facultyId: string | null) {
  if (!CAN_MANAGE.includes(user.role)) throw forbidden();
  return withTx(async (tx) => {
    await lockDoc(tx, "reeval_requests", requestId);
    const q = await tx.reevalRequest.findUnique({ where: { id: requestId } });
    if (!q) throw notFound();
    if (user.role !== "SUPER_ADMIN" && user.collegeId !== q.collegeId) throw forbidden();
    if (q.status !== "PENDING_ASSIGNMENT") throw conflict("This request is already assigned");
    const cands = (await reevalCandidates(requestId)).filter((c) => c.eligible);
    let pick = facultyId ? cands.find((c) => c.facultyId === facultyId) : undefined;
    if (facultyId && !pick) {
      const all = await reevalCandidates(requestId);
      const c = all.find((x) => x.facultyId === facultyId);
      throw unprocessable(c ? `${c.name} cannot re-evaluate this sheet: ${c.reasons.join(", ")}.` : "Teacher not found");
    }
    if (!pick) { if (!cands.length) throw unprocessable("No eligible teacher is available to re-evaluate this sheet"); const min = cands[0].load; const pool = cands.filter((c) => c.load === min); pick = pool[Math.floor(Math.random() * pool.length)]; }
    const a = await tx.reevalAssignment.create({ data: { requestId, facultyId: pick.facultyId, mode: facultyId ? "MANUAL" : "AUTO", assignedById: user.id } });
    await tx.evaluation.create({ data: { copyId: q.copyId, facultyId: pick.facultyId, kind: "REEVAL", reevalAssignmentId: a.id, status: "NOT_STARTED" } });
    await tx.reevalRequest.update({ where: { id: requestId }, data: { status: "ASSIGNED" } });
    const f = await tx.faculty.findUniqueOrThrow({ where: { id: pick.facultyId } });
    await notify(tx, [f.userId], { title: "Answer sheet assigned for re-evaluation", body: "An anonymous answer sheet is waiting in your Re-Evaluation list.", link: "/faculty/reeval" });
    await audit(tx, { user, collegeId: q.collegeId, action: "REEVAL_ASSIGNED", entityType: "ReevalRequest", entityId: q.id, summary: `${q.code} → ${pick.name}` });
    return a;
  });
}

export async function comparison(requestId: string) {
  const q = await prisma.reevalRequest.findUniqueOrThrow({ where: { id: requestId } });
  const evals = await prisma.evaluation.findMany({ where: { copyId: q.copyId, status: "SUBMITTED" }, orderBy: { submittedAt: "asc" } });
  const original = evals.find((e) => e.kind === "ORIGINAL");
  const ra = await prisma.reevalAssignment.findFirst({ where: { requestId, isActive: true } });
  const re = ra ? evals.find((e) => e.reevalAssignmentId === ra.id) : undefined;
  const copy = await prisma.answerCopy.findUniqueOrThrow({ where: { id: q.copyId } });
  const batch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: copy.batchId } });
  const qs = batch.questionPaperId ? await prisma.schemeQuestion.findMany({ where: { paperId: batch.questionPaperId }, orderBy: { orderIndex: "asc" } }) : [];
  const leaves = qs.filter((x) => !qs.some((k) => k.parentId === x.id));
  const m1 = original ? await prisma.questionMark.findMany({ where: { evaluationId: original.id } }) : [];
  const m2 = re ? await prisma.questionMark.findMany({ where: { evaluationId: re.id } }) : [];
  const v = (ms: typeof m1, id: string) => { const m = ms.find((x) => x.questionId === id); return m ? (m.notAttempted ? "NA" : m.marks) : null; };
  const rows = leaves.map((x) => { const a = v(m1, x.id), b = v(m2, x.id); return { number: x.number, max: x.maxMarks, original: a, revised: b, change: typeof a === "number" && typeof b === "number" ? round2(b - a) : null }; });
  return { request: q, copy, original, reeval: re, rows };
}

export async function decide(user: SessionUser, requestId: string, policyOverride?: "REVISED" | "HIGHER" | "AVERAGE") {
  if (!CAN_MANAGE.includes(user.role)) throw forbidden();
  const c = await comparison(requestId);
  const q = c.request;
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== q.collegeId) throw forbidden();
  if (q.status !== "EVALUATED" || !c.reeval) throw conflict("The re-evaluation has not been submitted yet");
  const policy = policyOverride ?? (await getSetting("reevalPolicy", q.collegeId));
  const revised = c.reeval.totalMarks ?? 0;
  const final = policy === "HIGHER" ? Math.max(q.originalMarks, revised) : policy === "AVERAGE" ? round2((q.originalMarks + revised) / 2) : revised;
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: q.examSubjectId } });
  await withTx(async (tx) => {
    const r = await tx.result.findUniqueOrThrow({ where: { id: q.resultId } });
    await tx.resultVersion.create({ data: { resultId: r.id, version: r.version + 1, marks: final, reason: `Re-evaluation ${q.code} (${policy.toLowerCase()} policy): ${q.originalMarks} → ${final}`, byUserId: user.id } });
    await tx.result.update({ where: { id: r.id }, data: { marks: final, isPass: final >= es.passMarks, version: r.version + 1, revised: true, ...(r.status === "PUBLISHED" ? { publishedAt: new Date(), publishedById: user.id } : {}) } });
    await tx.reevalRequest.update({ where: { id: q.id }, data: { status: "DECIDED", finalMarks: final, policy, decidedById: user.id, decidedAt: new Date() } });
    await audit(tx, { user, collegeId: q.collegeId, action: "REEVAL_DECIDED", entityType: "ReevalRequest", entityId: q.id, summary: `${q.code}: original ${q.originalMarks}, re-evaluated ${revised}, final ${final} (${policy})` });
  });
  await notify(prisma, [q.raisedById], { title: `Re-evaluation ${q.code} decided`, body: `Final marks: ${final} (original ${q.originalMarks}).`, link: `/reeval/requests/${q.id}` });
  return { final, policy };
}

export async function rejectRequest(user: SessionUser, requestId: string, reason: string) {
  if (!CAN_MANAGE.includes(user.role)) throw forbidden();
  const q = await prisma.reevalRequest.findUnique({ where: { id: requestId } });
  if (!q) throw notFound();
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== q.collegeId) throw forbidden();
  if (q.status !== "PENDING_ASSIGNMENT") throw conflict("Only an unassigned request can be rejected");
  await prisma.reevalRequest.update({ where: { id: q.id }, data: { status: "REJECTED", decidedById: user.id, decidedAt: new Date(), policy: reason } });
  await audit(prisma, { user, collegeId: q.collegeId, action: "REEVAL_REJECTED", entityType: "ReevalRequest", entityId: q.id, summary: reason });
}