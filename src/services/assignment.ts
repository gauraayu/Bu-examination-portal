import "server-only";
import { prisma, withTx, lockDoc } from "@/lib/db";
import { audit, notify } from "@/lib/audit";
import { conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import type { SessionUser } from "@/lib/auth/session";

/** Subject ids treated as the same subject (declared equivalents, both directions). */
export async function equivalentSubjects(subjectId: string) {
  const s = await prisma.subject.findUniqueOrThrow({ where: { id: subjectId } });
  const others = await prisma.subject.findMany({ where: { collegeId: s.collegeId } });
  const ids = new Set([s.id]);
  for (const o of others) if (s.equivalents.includes(o.code) || o.equivalents.includes(s.code)) ids.add(o.id);
  return [...ids];
}

/** Copies a faculty member currently has to evaluate (assigned and not yet submitted). */
export async function facultyLoad(facultyId: string) {
  return prisma.evaluation.count({ where: { facultyId, status: { in: ["NOT_STARTED", "DRAFT"] } } });
}

export type Candidate = { facultyId: string; name: string; employeeId: string; load: number; capacity: number; eligible: boolean; reasons: string[] };

/**
 * Faculty who may evaluate a whole batch, with the reason each other teacher is excluded.
 * Rules: same college; teaches the same or an equivalent subject; account active; marked available;
 * not the batch owner; not the uploader (if the uploader is a teacher); within workload.
 */
export async function batchCandidates(batchId: string, extraLoad: Map<string, number> = new Map()): Promise<Candidate[]> {
  const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
  const subs = await equivalentSubjects(es.subjectId);
  const copies = await prisma.answerCopy.count({ where: { batchId, studentId: { not: null }, maskedFileId: { not: null } } });
  const fac = await prisma.faculty.findMany({ where: { collegeId: b.collegeId } });
  const users = new Map((await prisma.user.findMany({ where: { id: { in: fac.map((f) => f.userId) } } })).map((u) => [u.id, u]));
  const teach = await prisma.facultySubject.findMany({ where: { facultyId: { in: fac.map((f) => f.id) }, subjectId: { in: subs } } });
  const uploaderFaculty = fac.find((f) => f.userId === b.uploaderUserId);
  const out: Candidate[] = [];
  for (const f of fac) {
    const u = users.get(f.userId)!;
    const load = (await facultyLoad(f.id)) + (extraLoad.get(f.id) ?? 0);
    const r: string[] = [];
    if (f.id === b.responsibleFacultyId) r.push("owns this batch");
    if (uploaderFaculty?.id === f.id) r.push("uploaded this batch");
    if (!teach.some((t) => t.facultyId === f.id)) r.push("does not teach this subject");
    if (!u.isActive) r.push("account is inactive");
    if (!f.isAvailable) r.push("marked unavailable");
    if (load + copies > f.maxCopies) r.push(`workload limit (${load} of ${f.maxCopies} copies; batch has ${copies})`);
    out.push({ facultyId: f.id, name: u.name, employeeId: f.employeeId, load, capacity: f.maxCopies, eligible: r.length === 0, reasons: r });
  }
  return out.sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.load - b.load || a.name.localeCompare(b.name));
}

async function batchProblems(batchId: string) {
  const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  const p: string[] = [];
  if (b.status !== "SUBMITTED") p.push(b.status === "ASSIGNED" || b.status === "IN_EVALUATION" || b.status === "EVALUATED" ? "already assigned" : "not completed and submitted by the uploader");
  if (await prisma.batchAssignment.findFirst({ where: { batchId, isActive: true } })) p.push("already has an active assignment");
  if (!b.questionPaperId) p.push("has no verified marking scheme");
  else if ((await prisma.questionPaper.findUnique({ where: { id: b.questionPaperId } }))?.status !== "VERIFIED") p.push("marking scheme is not verified");
  if (await prisma.answerCopy.count({ where: { batchId, studentId: { not: null }, maskedFileId: null } })) p.push("has unmasked answer sheets");
  return { b, p };
}

export type PlanRow = { batchId: string; code: string; subject: string; copies: number; facultyId: string | null; facultyName: string | null; reason: string | null };

/** Automatic shuffle preview: every submitted batch goes, whole, to the least-loaded eligible teacher (random tie-break). */
export async function autoPlan(user: SessionUser, collegeId: string, examinationId?: string): Promise<PlanRow[]> {
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== collegeId) throw forbidden();
  const batches = await prisma.uploadBatch.findMany({ where: { collegeId, status: "SUBMITTED", ...(examinationId ? { examinationId } : {}) }, orderBy: { submittedAt: "asc" } });
  const extra = new Map<string, number>();
  const rows: PlanRow[] = [];
  const shuffled = batches.map((b) => ({ b, r: Math.random() })).sort((x, y) => x.r - y.r).map((x) => x.b);
  for (const b of shuffled) {
    const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
    const subj = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
    const copies = await prisma.answerCopy.count({ where: { batchId: b.id, studentId: { not: null } } });
    const { p } = await batchProblems(b.id);
    if (p.length) { rows.push({ batchId: b.id, code: b.code, subject: subj.name, copies, facultyId: null, facultyName: null, reason: `Batch ${p.join("; ")}` }); continue; }
    const cands = (await batchCandidates(b.id, extra)).filter((c) => c.eligible);
    if (!cands.length) { rows.push({ batchId: b.id, code: b.code, subject: subj.name, copies, facultyId: null, facultyName: null, reason: "No eligible evaluator: everyone who teaches this subject owns/uploaded it, is unavailable, or is at their workload limit" }); continue; }
    const minLoad = cands[0].load;
    const pool = cands.filter((c) => c.load === minLoad);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    extra.set(pick.facultyId, (extra.get(pick.facultyId) ?? 0) + copies);
    rows.push({ batchId: b.id, code: b.code, subject: subj.name, copies, facultyId: pick.facultyId, facultyName: pick.name, reason: null });
  }
  return rows;
}

/** Assigns one whole batch to one teacher after re-checking every rule on the server. */
export async function assignBatch(user: SessionUser, batchId: string, facultyId: string, mode: "AUTO" | "MANUAL") {
  return withTx(async (tx) => {
    await lockDoc(tx, "upload_batches", batchId);
    const { b, p } = await batchProblems(batchId);
    if (user.role !== "SUPER_ADMIN" && user.collegeId !== b.collegeId) throw forbidden();
    if (p.length) throw unprocessable(`Batch ${b.code} cannot be assigned: it ${p.join("; ")}.`);
    const c = (await batchCandidates(batchId)).find((x) => x.facultyId === facultyId);
    if (!c) throw notFound("Teacher not found in this college");
    if (!c.eligible) throw unprocessable(`${c.name} cannot evaluate batch ${b.code}: ${c.reasons.join(", ")}.`);
    const a = await tx.batchAssignment.create({ data: { batchId, facultyId, mode, assignedById: user.id } });
    const copies = await tx.answerCopy.findMany({ where: { batchId, studentId: { not: null } }, orderBy: { anonymousId: "asc" } });
    await tx.evaluation.createMany({ data: copies.map((cp) => ({ copyId: cp.id, facultyId, kind: "ORIGINAL", batchAssignmentId: a.id, status: "NOT_STARTED" as const })) });
    await tx.uploadBatch.update({ where: { id: batchId }, data: { status: "ASSIGNED" } });
    const f = await tx.faculty.findUniqueOrThrow({ where: { id: facultyId } });
    await notify(tx, [f.userId], { title: "New answer sheets to evaluate", body: `${copies.length} anonymous answer sheets have been assigned to you.`, link: "/faculty/assigned" });
    await audit(tx, { user, collegeId: b.collegeId, action: mode === "AUTO" ? "BATCH_AUTO_ASSIGNED" : "BATCH_ASSIGNED", entityType: "UploadBatch", entityId: batchId, summary: `${b.code} → ${c.name} (${copies.length} copies)` });
    return a;
  });
}

export async function applyPlan(user: SessionUser, rows: { batchId: string; facultyId: string }[]) {
  const done: string[] = [], failed: { batchId: string; reason: string }[] = [];
  for (const r of rows) {
    try { await assignBatch(user, r.batchId, r.facultyId, "AUTO"); done.push(r.batchId); }
    catch (e) { failed.push({ batchId: r.batchId, reason: (e as Error).message }); }
  }
  return { done, failed };
}

/** Removes an assignment only if no answer sheet has been opened for evaluation. Started work is never moved automatically. */
export async function revokeAssignment(user: SessionUser, assignmentId: string, reason: string) {
  const a = await prisma.batchAssignment.findUnique({ where: { id: assignmentId } });
  if (!a || !a.isActive) throw notFound();
  const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: a.batchId } });
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== b.collegeId) throw forbidden();
  const started = await prisma.evaluation.count({ where: { batchAssignmentId: a.id, status: { not: "NOT_STARTED" } } });
  if (started) throw conflict(`Evaluation has started on ${started} answer sheet(s), so this assignment cannot be changed.`);
  await withTx(async (tx) => {
    await tx.evaluation.deleteMany({ where: { batchAssignmentId: a.id } });
    await tx.batchAssignment.update({ where: { id: a.id }, data: { isActive: false, revokedAt: new Date(), revokeReason: reason } });
    await tx.uploadBatch.update({ where: { id: b.id }, data: { status: "SUBMITTED" } });
    await audit(tx, { user, collegeId: b.collegeId, action: "ASSIGNMENT_REVOKED", entityType: "UploadBatch", entityId: b.id, summary: reason });
  });
}
