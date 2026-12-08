import "server-only";
import { z, type ZodType } from "zod";
import type { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { forbidden, notFound, unprocessable, conflict } from "@/lib/errors";
import { storage } from "@/lib/files/storage";
import { setSetting, DEFAULTS, type SettingKey } from "@/lib/settings";
import { audit } from "@/lib/audit";
import type { SessionUser } from "@/lib/auth/session";
import * as org from "@/services/org";
import * as batch from "@/services/batch";
import * as asg from "@/services/assignment";
import * as evaluation from "@/services/evaluation";
import * as results from "@/services/results";
import * as reeval from "@/services/reeval";
import "@/services/pipeline";
import { detectUploadTarget, addSubjectFromPaper, createExamFromPaper } from "@/server/new-batch";

type Action<T> = { roles?: Role[]; schema: ZodType<T>; run: (u: SessionUser, i: T) => Promise<unknown> };
const a = <T,>(x: Action<T>) => x as Action<unknown>;
const ADMIN: Role[] = ["SUPER_ADMIN", "COLLEGE_ADMIN"];
const UPLOAD: Role[] = ["UPLOADER", "FACULTY", "COLLEGE_ADMIN", "SUPER_ADMIN"];
const id = z.string().min(1);
const readUpload = async (u: SessionUser, fileId: string) => {
  const f = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.createdById !== u.id) throw notFound("Uploaded file not found");
  return { data: await (await storage()).get(f.storageKey), name: f.fileName };
};

export const ACTIONS: Record<string, Action<unknown>> = {
  // ── people & structure
  createCollege: a({ roles: ["SUPER_ADMIN"], schema: org.collegeInput, run: (u, i) => org.createCollege(u, i) }),
  setCollegeActive: a({ roles: ["SUPER_ADMIN"], schema: z.object({ id, isActive: z.boolean() }), run: (u, i) => org.setCollegeActive(u, i.id, i.isActive) }),
  createUser: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN", "FACULTY"], schema: org.userInput, run: (u, i) => org.createUser(u, i) }),
  setUserActive: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN", "FACULTY"], schema: z.object({ id, isActive: z.boolean() }), run: (u, i) => org.setUserActive(u, i.id, i.isActive) }),
  resetPassword: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN", "FACULTY"], schema: z.object({ id }), run: (u, i) => org.resetUserPassword(u, i.id) }),
  setUploaderOwner: a({ roles: ADMIN, schema: z.object({ uploaderId: id, facultyId: id }), run: (u, i) => org.setUploaderOwner(u, i.uploaderId, i.facultyId) }),
  changePassword: a({ schema: z.object({ current: z.string(), next: z.string() }), run: (u, i) => org.changeOwnPassword(u, i.current, i.next) }),
  createAcademic: a({ roles: ADMIN, schema: org.academicInput, run: (u, i) => org.createAcademic(u, i) }),
  updateFaculty: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN", "FACULTY"], schema: org.facultyProfileInput.extend({ facultyId: id }), run: (u, { facultyId, ...i }) => org.updateFaculty(u, facultyId, i) }),
  importStudents: a({ roles: ADMIN, schema: z.object({ fileId: id, collegeId: z.string().optional() }), run: async (u, i) => { const f = await readUpload(u, i.fileId); return org.importStudents(u, i.collegeId, f.data, f.name); } }),
  importFaculty: a({ roles: ADMIN, schema: z.object({ fileId: id, collegeId: z.string().optional() }), run: async (u, i) => { const f = await readUpload(u, i.fileId); return org.importFaculty(u, i.collegeId, f.data, f.name); } }),
  createExam: a({ roles: ADMIN, schema: org.examInput, run: (u, i) => org.createExam(u, i) }),
  setExamStatus: a({ roles: ADMIN, schema: z.object({ id, status: z.enum(["ACTIVE", "CLOSED", "DRAFT"]) }), run: (u, i) => org.setExamStatus(u, i.id, i.status) }),
  setSetting: a({ roles: ADMIN, schema: z.object({ key: z.string(), value: z.unknown(), collegeId: z.string().optional() }), run: async (u, i) => {
    if (!(i.key in DEFAULTS)) throw unprocessable("Unknown setting");
    const def = DEFAULTS[i.key as SettingKey];
    const v = typeof def === "number" ? Number(i.value) : i.value;
    if (typeof def === "number" && (!Number.isFinite(v) || (v as number) < 0)) throw unprocessable("Enter a valid number");
    if (i.key === "reevalPolicy" && !["REVISED", "HIGHER", "AVERAGE"].includes(String(v))) throw unprocessable("Unknown policy");
    const scope = u.role === "SUPER_ADMIN" ? i.collegeId ?? "university" : u.collegeId!;
    if (u.role === "COLLEGE_ADMIN" && i.key.startsWith("ocr")) throw forbidden("OCR limits are set by the Super Admin");
    await setSetting(i.key as SettingKey, v, scope, u.id);
    await audit(prisma, { user: u, collegeId: scope === "university" ? null : scope, action: "SETTING_CHANGED", entityType: "Setting", summary: `${i.key} = ${JSON.stringify(v)} (${scope})` });
  } }),

  // ── upload batches
  createBatch: a({ roles: UPLOAD, schema: batch.createBatchInput, run: (u, i) => batch.createBatch(u, i) }),
  detectUploadTarget: a({ roles: UPLOAD, schema: z.object({ fileId: id, kind: z.enum(["PAPER", "SCAN"]) }), run: (u, i) => detectUploadTarget(u, i.fileId, i.kind) }),
  addSubjectFromPaper: a({ roles: UPLOAD, schema: z.object({ examinationId: id, code: z.string().max(20).optional().nullable(), name: z.string().max(80).optional().nullable() }), run: (u, i) => addSubjectFromPaper(u, i) }),
  createExamFromPaper: a({ roles: UPLOAD, schema: z.object({ fileId: id }), run: (u, i) => createExamFromPaper(u, i.fileId) }),
  addBatchFile: a({ roles: UPLOAD, schema: z.object({ batchId: id, fileId: id, kind: z.enum(["SCAN", "SCAN_SINGLE", "MAPPING"]) }), run: (u, i) => batch.addBatchFile(u, i.batchId, i.fileId, i.kind) }),
  removeBatchFile: a({ roles: UPLOAD, schema: z.object({ batchId: id, batchFileId: id }), run: (u, i) => batch.removeBatchFile(u, i.batchId, i.batchFileId) }),
  uploadPaper: a({ roles: UPLOAD, schema: z.object({ examSubjectId: id, fileId: id, batchId: z.string().optional() }), run: async (u, i) => { const p = await batch.uploadPaper(u, i.examSubjectId, i.fileId); if (i.batchId) await batch.selectPaper(u, i.batchId, p.id, { justUploaded: true }); return { paperId: p.id, message: "Question paper uploaded. It is being read with OCR." }; } }),
  setSubjectPaper: a({ roles: ["COLLEGE_ADMIN"], schema: z.object({ paperId: id }), run: (u, i) => batch.setSubjectPaper(u, i.paperId) }),
  rereadPaper: a({ roles: UPLOAD, schema: z.object({ paperId: id }), run: (u, i) => batch.rereadPaper(u, i.paperId) }),
  selectPaper: a({ roles: UPLOAD, schema: z.object({ batchId: id, paperId: id }), run: (u, i) => batch.selectPaper(u, i.batchId, i.paperId) }),
  saveScheme: a({ roles: UPLOAD, schema: batch.schemeInput.extend({ paperId: id, verify: z.boolean(), force: z.boolean().optional() }), run: (u, { paperId, verify, force, ...i }) => batch.saveScheme(u, paperId, i, verify, !!force) }),
  startProcessing: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.startProcessing(u, i.batchId) }),
  recheckSeparation: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.recheckSeparation(u, i.batchId) }),
  verify: a({ roles: UPLOAD, schema: z.object({ batchId: id, step: batch.actionInput }), run: (u, i) => batch.verifyAction(u, i.batchId, i.step) }),
  startMasking: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.startMasking(u, i.batchId) }),
  adjustMask: a({ roles: UPLOAD, schema: batch.maskAdjustInput.extend({ batchId: id }), run: (u, { batchId, ...i }) => batch.adjustMask(u, batchId, i) }),
  markCompleted: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.markCompleted(u, i.batchId) }),
  markAbsentMany: a({ roles: UPLOAD, schema: z.object({ batchId: id, studentIds: z.array(id).min(1).max(500), reason: z.string().trim().min(3).max(200).default("Absent in the examination") }), run: (u, i) => batch.markAbsentMany(u, i.batchId, i.studentIds, i.reason) }),
  completeAndSubmit: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.completeAndSubmit(u, i.batchId) }),
  submitBatch: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.submitToAdmin(u, i.batchId) }),
  reopenBatch: a({ roles: UPLOAD, schema: z.object({ batchId: id }), run: (u, i) => batch.reopenBatch(u, i.batchId) }),
  retryJob: a({ roles: UPLOAD, schema: z.object({ jobId: id }), run: async (u, i) => {
    const j = await prisma.job.findUnique({ where: { id: i.jobId } });
    if (!j || j.status !== "FAILED") throw conflict("Only a failed job can be retried");
    if (j.type === "PROCESS_PAPER") { const qp = await prisma.questionPaper.findUnique({ where: { id: (j.payload as { paperId?: string }).paperId ?? "" } }); if (!qp) throw conflict("Question paper not found"); await batch.assertSubjectAccess(u, qp.collegeId, qp.examSubjectId); }
    if (j.batchId) { await batch.batchAccess(u, j.batchId, "edit"); if (j.type === "PROCESS_BATCH") await prisma.uploadBatch.update({ where: { id: j.batchId }, data: { status: "PROCESSING" } }); if (j.type === "MASK_BATCH") await prisma.uploadBatch.update({ where: { id: j.batchId }, data: { status: "MASKING" } }); }
    await prisma.job.update({ where: { id: j.id }, data: { status: "QUEUED", attempts: 0, runAfter: new Date(), error: null, message: "Retry requested" } });
  } }),

  // ── assignment
  autoPlan: a({ roles: ADMIN, schema: z.object({ collegeId: z.string().optional(), examinationId: z.string().optional() }), run: async (u, i) => ({ plan: await asg.autoPlan(u, u.role === "SUPER_ADMIN" ? i.collegeId! : u.collegeId!, i.examinationId) }) }),
  applyPlan: a({ roles: ADMIN, schema: z.object({ rows: z.array(z.object({ batchId: id, facultyId: id })).min(1) }), run: (u, i) => asg.applyPlan(u, i.rows) }),
  assignBatch: a({ roles: ADMIN, schema: z.object({ batchId: id, facultyId: id }), run: (u, i) => asg.assignBatch(u, i.batchId, i.facultyId, "MANUAL") }),
  candidates: a({ roles: ADMIN, schema: z.object({ batchId: id }), run: async (u, i) => ({ candidates: await asg.batchCandidates(i.batchId) }) }),
  revokeAssignment: a({ roles: ADMIN, schema: z.object({ assignmentId: id, reason: z.string().trim().min(3) }), run: (u, i) => asg.revokeAssignment(u, i.assignmentId, i.reason) }),

  // ── evaluation
  saveEvaluation: a({ roles: ["FACULTY"], schema: evaluation.saveInput.extend({ evaluationId: id }), run: (u, { evaluationId, ...i }) => evaluation.saveEvaluation(u, evaluationId, i) }),

  // ── results
  verifyResults: a({ roles: ADMIN, schema: z.object({ examinationId: id, examSubjectId: z.string().optional().nullable(), sectionId: z.string().optional().nullable() }), run: (u, i) => results.verifyResults(u, i) }),
  publishResults: a({ roles: ADMIN, schema: z.object({ examinationId: id, examSubjectId: z.string().optional().nullable(), sectionId: z.string().optional().nullable() }), run: (u, i) => results.publishResults(u, i) }),

  // ── re-evaluation
  raiseReeval: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN"], schema: reeval.raiseInput, run: (u, i) => reeval.raiseRequest(u, i) }),
  reevalCandidates: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN"], schema: z.object({ requestId: id }), run: async (u, i) => ({ candidates: await reeval.reevalCandidates(i.requestId) }) }),
  assignReeval: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN"], schema: z.object({ requestId: id, facultyId: z.string().optional().nullable() }), run: (u, i) => reeval.assignReeval(u, i.requestId, i.facultyId ?? null) }),
  decideReeval: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN"], schema: z.object({ requestId: id, policy: z.enum(["REVISED", "HIGHER", "AVERAGE"]).optional() }), run: (u, i) => reeval.decide(u, i.requestId, i.policy) }),
  rejectReeval: a({ roles: ["SUPER_ADMIN", "COLLEGE_ADMIN"], schema: z.object({ requestId: id, reason: z.string().trim().min(3) }), run: (u, i) => reeval.rejectRequest(u, i.requestId, i.reason) }),

  // ── notifications
  readNotifications: a({ schema: z.object({ id: z.string().optional() }), run: async (u, i) => { await prisma.notification.updateMany({ where: { userId: u.id, readAt: null, ...(i.id ? { id: i.id } : {}) }, data: { readAt: new Date() } }); } }),
};
