import "server-only";
import { z } from "zod";
import { prisma, withTx, nextNumber } from "@/lib/db";
import { audit, notify } from "@/lib/audit";
import { conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { storage, sha256 } from "@/lib/files/storage";
import { pdfPageCount, renderPdfPages, imagePages } from "@/lib/pdf/render";
import { ocrPages } from "@/lib/ocr";
import { analysePage } from "@/lib/cover";
import { getSetting } from "@/lib/settings";
import { enqueue } from "@/lib/jobs";
import { schemeProblems } from "@/lib/scheme";
import { attainableTotal } from "@/lib/qp-parse";
import type { SessionUser } from "@/lib/auth/session";
import type { UploadBatch } from "@prisma/client";
import { validateBatch, queueBatchProcessing, maskCopy, reanalyseBatch, alignExamMax, adoptAsSubjectPaper, autoMaskIfClear } from "./pipeline";

// ───────── Access ─────────

/** Who may see/work on an upload batch. */
export async function batchAccess(user: SessionUser, batchId: string, need: "view" | "edit" = "view"): Promise<UploadBatch> {
  const b = await prisma.uploadBatch.findUnique({ where: { id: batchId } });
  if (!b) throw notFound("Batch not found");
  const admin = user.role === "SUPER_ADMIN" || (user.role === "COLLEGE_ADMIN" && user.collegeId === b.collegeId);
  const owner = (user.role === "FACULTY" || user.role === "UPLOADER") && user.facultyId === b.responsibleFacultyId;
  const uploader = b.uploaderUserId === user.id;
  if (need === "view" && (admin || owner || uploader)) return b;
  if (need === "edit" && (uploader || owner || user.role === "COLLEGE_ADMIN" && admin)) return b;
  throw forbidden("You do not have access to this batch");
}
/** Question papers / marking schemes: admins of the college, or the faculty teaching the subject (and that faculty's uploaders). */
export async function assertSubjectAccess(user: SessionUser, collegeId: string, examSubjectId: string) {
  if (user.role === "SUPER_ADMIN") return;
  if (user.collegeId !== collegeId) throw forbidden();
  if (user.role === "COLLEGE_ADMIN") return;
  const es = await prisma.examSubject.findUnique({ where: { id: examSubjectId } });
  const teaches = user.facultyId && es ? await prisma.facultySubject.findFirst({ where: { facultyId: user.facultyId, subjectId: es.subjectId } }) : null;
  if (!teaches) throw forbidden("Only the teachers of this subject (or their uploaders) can change its question paper");
}
const assertEditable = (b: UploadBatch) => {
  if (!["DRAFT", "VERIFICATION", "READY", "MASKING"].includes(b.status)) throw conflict(`This batch is ${b.status.toLowerCase().replace("_", " ")} and can no longer be changed`);
};

// ───────── Step 1: create batch ─────────

export const createBatchInput = z.object({ examSubjectId: z.string(), sectionId: z.string(), responsibleFacultyId: z.string().optional() });
export async function createBatch(user: SessionUser, i: z.infer<typeof createBatchInput>) {
  const es = await prisma.examSubject.findUnique({ where: { id: i.examSubjectId } });
  if (!es) throw notFound("Exam subject not found");
  const exam = await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } });
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== es.collegeId) throw forbidden();
  if (exam.status !== "ACTIVE") throw unprocessable("This examination is not open for uploads");
  const sec = await prisma.section.findUnique({ where: { id: i.sectionId } });
  if (!sec || sec.classId !== exam.classId) throw unprocessable("This section does not belong to the examination's class");
  let facultyId = user.role === "FACULTY" || user.role === "UPLOADER" ? user.facultyId : i.responsibleFacultyId;
  if (!facultyId) throw unprocessable(user.role === "UPLOADER" ? "Your account is not linked to a faculty member yet. Ask the college admin." : "Select the responsible faculty member");
  const fac = await prisma.faculty.findUnique({ where: { id: facultyId } });
  if (!fac || fac.collegeId !== es.collegeId) throw unprocessable("Responsible faculty not found in this college");
  const n = await nextNumber(prisma, "BATCH");
  const b = await prisma.uploadBatch.create({ data: { code: `BU-B${String(n).padStart(5, "0")}`, collegeId: es.collegeId, examinationId: exam.id, examSubjectId: es.id, sectionId: sec.id, responsibleFacultyId: fac.id, uploaderUserId: user.id, questionPaperId: es.questionPaperId, status: "DRAFT" } });
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_CREATED", entityType: "UploadBatch", entityId: b.id, summary: b.code, metadata: { responsibleFacultyId: fac.id, uploaderUserId: user.id } });
  return b;
}

// ───────── Step 2/3: files ─────────

export async function addBatchFile(user: SessionUser, batchId: string, fileId: string, kind: "SCAN" | "SCAN_SINGLE" | "MAPPING") {
  const isScan = kind !== "MAPPING";
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "DRAFT" && b.status !== "VERIFICATION") throw conflict("Files can only be added before the batch is completed");
  const f = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.createdById !== user.id) throw notFound("Uploaded file not found");
  const same = await prisma.storedFile.findMany({ where: { sha256: f.sha256, id: { not: f.id } } });
  const sameInBatch = same.length ? await prisma.batchFile.findFirst({ where: { batchId, fileId: { in: same.map((s) => s.id) } } }) : null;
  if (sameInBatch) throw conflict(`"${f.fileName}" is a duplicate of a file already in this batch`);
  const elsewhere = same.length ? await prisma.batchFile.findFirst({ where: { batchId: { not: batchId }, fileId: { in: same.map((s) => s.id) }, kind: { in: ["SCAN", "SCAN_SINGLE"] } } }) : null;
  const maxPages = await getSetting("ocrMaxBatchPages", b.collegeId);
  const existingPages = (await prisma.batchFile.findMany({ where: { batchId, kind: { in: ["SCAN", "SCAN_SINGLE"] } } })).reduce((s, x) => s + x.pageCount, 0);
  if (isScan && existingPages + (f.pageCount ?? 0) > maxPages) throw unprocessable(`A batch can hold at most ${maxPages} pages. Split the scans into another batch.`);
  const bf = await prisma.batchFile.create({ data: { batchId, fileId, kind, pageCount: f.pageCount ?? 0 } });
  await prisma.storedFile.update({ where: { id: f.id }, data: { kind: isScan ? "SCAN" : "MAPPING", refId: batchId, collegeId: b.collegeId } });
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_FILE_ADDED", entityType: "UploadBatch", entityId: b.id, summary: `${kind === "SCAN_SINGLE" ? "Student copy" : kind} ${f.fileName} (${f.pageCount ?? "?"} pages)` });
  return { file: bf, warning: elsewhere ? "The same file was already uploaded in another batch. Make sure this is not a duplicate upload." : null };
}
export async function removeBatchFile(user: SessionUser, batchId: string, batchFileId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "DRAFT") throw conflict("Files can only be removed before processing");
  await prisma.batchFile.deleteMany({ where: { id: batchFileId, batchId } });
}

// ───────── Step 4: question paper ─────────

export async function uploadPaper(user: SessionUser, examSubjectId: string, fileId: string, modelAnswerId?: string | null) {
  const es = await prisma.examSubject.findUnique({ where: { id: examSubjectId } });
  if (!es) throw notFound();
  await assertSubjectAccess(user, es.collegeId, es.id);
  const f = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.createdById !== user.id) throw notFound("Uploaded file not found");
  await prisma.storedFile.update({ where: { id: f.id }, data: { kind: "QUESTION_PAPER", collegeId: es.collegeId } });
  const p = await prisma.questionPaper.create({ data: { collegeId: es.collegeId, examSubjectId, fileId, modelAnswerId: modelAnswerId ?? null, uploadedById: user.id, status: "UPLOADED" } });
  await enqueue(prisma, "PROCESS_PAPER", { paperId: p.id });
  await audit(prisma, { user, collegeId: es.collegeId, action: "PAPER_UPLOADED", entityType: "QuestionPaper", entityId: p.id, summary: f.fileName });
  return p;
}

/** College admin: make an approved paper the one new batches of its subject use. */
export async function setSubjectPaper(user: SessionUser, paperId: string) {
  const p = await prisma.questionPaper.findUnique({ where: { id: paperId } });
  if (!p || p.collegeId !== user.collegeId) throw notFound();
  if (p.status !== "VERIFIED") throw conflict("Only an approved marking scheme can be made the subject's paper. Review and approve it first.");
  await prisma.examSubject.update({ where: { id: p.examSubjectId }, data: { questionPaperId: p.id } });
  await prisma.uploadBatch.updateMany({ where: { examSubjectId: p.examSubjectId, questionPaperId: null, status: "DRAFT" }, data: { questionPaperId: p.id } });
  await audit(prisma, { user, collegeId: p.collegeId, action: "SUBJECT_PAPER_SET", entityType: "QuestionPaper", entityId: p.id, summary: "Made the subject's question paper (used by new batches)" });
  return { message: "This is now the subject's question paper. New batches will use it." };
}
void adoptAsSubjectPaper;

/** Reads a question paper again (e.g. it was stuck in "Processing" after a server restart or an update). */
export async function rereadPaper(user: SessionUser, paperId: string) {
  const p = await prisma.questionPaper.findUnique({ where: { id: paperId } });
  if (!p) throw notFound();
  await assertSubjectAccess(user, p.collegeId, p.examSubjectId);
  if (p.status === "VERIFIED") throw conflict("This paper is already approved");
  const pending = (await prisma.job.findMany({ where: { type: "PROCESS_PAPER", status: { in: ["QUEUED", "RUNNING"] } } })).some((j) => (j.payload as { paperId?: string } | null)?.paperId === p.id);
  if (!pending) await enqueue(prisma, "PROCESS_PAPER", { paperId: p.id });
  await prisma.questionPaper.update({ where: { id: p.id }, data: { status: "PROCESSING" } });
  await audit(prisma, { user, collegeId: p.collegeId, action: "PAPER_REREAD", entityType: "QuestionPaper", entityId: p.id });
  return { message: "Reading the paper again…" };
}

export async function selectPaper(user: SessionUser, batchId: string, paperId: string, opts: { justUploaded?: boolean } = {}) {
  const b = await batchAccess(user, batchId, "edit");
  assertEditable(b);
  const p = await prisma.questionPaper.findUnique({ where: { id: paperId } });
  if (!p || p.examSubjectId !== b.examSubjectId) throw unprocessable("This question paper is for a different exam subject");
  if (opts.justUploaded) {
    // A paper just uploaded for this batch is chosen straight away; it is approved (or not) when reading finishes.
    await prisma.uploadBatch.update({ where: { id: b.id }, data: { questionPaperId: p.id } });
    await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_PAPER_SELECTED", entityType: "UploadBatch", entityId: b.id, metadata: { paperId } });
    return { message: "Question paper uploaded. It is being read." };
  }
  if (p.status === "UPLOADED" || p.status === "PROCESSING") throw conflict("This paper is still being read. Wait for it to finish, or press Retry if reading failed.");
  // A paper can be chosen straight from the list. If its questions and marks are complete and add up, it is
  // approved at the same time — no separate review needed. Otherwise it is chosen, and only the exact
  // problems are shown (evaluation cannot start on a scheme with missing marks).
  let problems: string[] = [];
  if (p.status !== "VERIFIED") {
    const rows = await prisma.schemeQuestion.findMany({ where: { paperId: p.id }, orderBy: { orderIndex: "asc" } });
    const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
    const qs = rows.map((r) => ({ key: r.id, parentKey: r.parentId, number: r.number, text: r.text, maxMarks: r.maxMarks, section: r.section, choiceGroup: r.choiceGroup, choiceCount: r.choiceCount }));
    problems = rows.length ? schemeProblems(qs, p.totalMarks ?? es.maxMarks, es.maxMarks) : ["No questions were read from this paper."];
    if (!problems.length) {
      const al = await alignExamMax(es.id, p.totalMarks);
      if (al?.blocked) problems = [`The paper's maximum marks (${al.to}) differ from the examination's (${al.from}), and marks have already been given for this subject.`];
    }
    if (!problems.length) {
      await prisma.questionPaper.update({ where: { id: p.id }, data: { status: "VERIFIED", totalMarks: p.totalMarks ?? es.maxMarks, verifiedById: user.id, verifiedAt: new Date() } });
      await prisma.examSubject.update({ where: { id: es.id }, data: { questionPaperId: p.id } });
      await audit(prisma, { user, collegeId: b.collegeId, action: "SCHEME_VERIFIED", entityType: "QuestionPaper", entityId: p.id, summary: "Approved when chosen for the batch (questions and marks complete)" });
    }
  }
  await prisma.uploadBatch.update({ where: { id: b.id }, data: { questionPaperId: p.id } });
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_PAPER_SELECTED", entityType: "UploadBatch", entityId: b.id, metadata: { paperId } });
  return problems.length
    ? { message: `Paper chosen. Before evaluation, fix: ${problems.slice(0, 3).join(" ")}${problems.length > 3 ? ` (+${problems.length - 3} more)` : ""}`, problems }
    : { message: "Paper chosen and approved." };
}

export const schemeInput = z.object({
  questions: z.array(z.object({ key: z.string(), parentKey: z.string().nullable().optional(), number: z.string().trim().min(1).max(20), text: z.string().max(1000).optional().nullable(), maxMarks: z.coerce.number().min(0), section: z.string().max(40).nullable().optional(), choiceGroup: z.string().max(20).nullable().optional(), choiceCount: z.coerce.number().int().min(1).nullable().optional() })).min(1),
  maxMarks: z.coerce.number().positive(),
});

export async function saveScheme(user: SessionUser, paperId: string, i: z.infer<typeof schemeInput>, verify: boolean, force = false) {
  const p = await prisma.questionPaper.findUnique({ where: { id: paperId } });
  if (!p) throw notFound();
  await assertSubjectAccess(user, p.collegeId, p.examSubjectId);
  if (p.status === "VERIFIED") {
    const used = await prisma.evaluation.count({ where: { copyId: { in: (await prisma.answerCopy.findMany({ where: { batchId: { in: (await prisma.uploadBatch.findMany({ where: { questionPaperId: p.id }, select: { id: true } })).map((b) => b.id) } }, select: { id: true } })).map((c) => c.id) }, status: { not: "NOT_STARTED" } } });
    if (used) throw conflict("This marking scheme is already being used for evaluation and cannot be changed");
  }
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: p.examSubjectId } });
  const problems = schemeProblems(i.questions, i.maxMarks, es.maxMarks);
  // "Verify anyway" is allowed (the reviewer has seen the problems), but never a scheme in which no marks can be given.
  const attainable = attainableTotal(i.questions.filter((q) => !q.parentKey).map((q) => ({ id: q.key, maxMarks: q.maxMarks, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })));
  if (verify && problems.length && !force) throw unprocessable("The marking scheme has problems: " + problems.join(" "), { problems });
  if (verify && attainable <= 0) throw unprocessable("No question has marks yet. Enter the marks of at least one question before verifying.");
  let examNote = "";
  if (verify) {
    const al = await alignExamMax(es.id, i.maxMarks);
    if (al?.blocked) throw conflict(`The paper's maximum marks (${al.to}) differ from the examination's (${al.from}), and marks have already been given for this subject. Ask the college admin to check the examination setting.`);
    if (al) examNote = ` The examination's maximum marks were changed from ${al.from} to ${al.to} (pass marks ${al.pass}).`;
    if (force && problems.length) await audit(prisma, { user, collegeId: p.collegeId, action: "SCHEME_VERIFIED_WITH_WARNINGS", entityType: "QuestionPaper", entityId: paperId, summary: problems.join(" ").slice(0, 900) });
  }
  await withTx(async (tx) => {
    await tx.schemeQuestion.deleteMany({ where: { paperId } });
    const ids = new Map<string, string>();
    let order = 0;
    const ordered = [...i.questions.filter((q) => !q.parentKey), ...i.questions.filter((q) => q.parentKey)];
    for (const q of ordered) {
      const row = await tx.schemeQuestion.create({ data: { paperId, parentId: q.parentKey ? ids.get(q.parentKey) ?? null : null, number: q.number, text: q.text ?? null, maxMarks: q.maxMarks, section: q.section ?? null, choiceGroup: q.choiceGroup ?? null, choiceCount: q.choiceGroup ? q.choiceCount ?? 1 : null, orderIndex: i.questions.indexOf(q) + order * 0 } });
      ids.set(q.key, row.id);
      order++;
    }
    await tx.questionPaper.update({ where: { id: paperId }, data: { totalMarks: i.maxMarks, status: verify ? "VERIFIED" : "NEEDS_REVIEW", verifiedById: verify ? user.id : null, verifiedAt: verify ? new Date() : null } });
    if (verify) await tx.examSubject.update({ where: { id: es.id }, data: { questionPaperId: paperId } });
    if (verify) await tx.uploadBatch.updateMany({ where: { examSubjectId: es.id, questionPaperId: null, status: "DRAFT" }, data: { questionPaperId: paperId } });
    await audit(tx, { user, collegeId: p.collegeId, action: verify ? "SCHEME_VERIFIED" : "SCHEME_SAVED", entityType: "QuestionPaper", entityId: paperId, summary: `${i.questions.length} questions, ${i.maxMarks} marks` });
  });
  return { problems, message: verify ? `Marking scheme verified.${examNote}` : "Draft saved." };
}

// ───────── Step 5: processing ─────────

export async function startProcessing(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "DRAFT") throw conflict("This batch has already been processed");
  const files = await prisma.batchFile.findMany({ where: { batchId } });
  if (!files.some((f) => f.kind === "SCAN" || f.kind === "SCAN_SINGLE")) throw unprocessable("Upload the scanned answer sheets first (step 2)");
  if (!b.questionPaperId) throw unprocessable("Upload or select the question paper first (step 4)");
  await queueBatchProcessing(batchId, user);
}

/** Separate again with the current rules, from the OCR text already stored (no new OCR cost). */
export async function recheckSeparation(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "VERIFICATION") throw conflict("Separation can be re-checked only while the batch is in verification");
  await reanalyseBatch(batchId);
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_RECHECKED", entityType: "UploadBatch", entityId: batchId, summary: `Separation re-checked for ${b.code} from the stored OCR text (corrections reset)` });
}

// ───────── Step 6: verification actions ─────────

export const actionInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("confirm"), issueId: z.string(), note: z.string().max(300).optional() }),
  z.object({ action: z.literal("setStudent"), copyId: z.string(), studentId: z.string() }),
  z.object({ action: z.literal("setCopyNo"), copyId: z.string(), copyNo: z.string().trim().min(1).max(30) }),
  z.object({ action: z.literal("split"), copyId: z.string(), atPageNo: z.number().int() }),
  z.object({ action: z.literal("merge"), copyId: z.string(), intoCopyId: z.string() }),
  z.object({ action: z.literal("movePage"), pageId: z.string(), toCopyId: z.string() }),
  z.object({ action: z.literal("reorder"), copyId: z.string(), pageIds: z.array(z.string()).min(1) }),
  z.object({ action: z.literal("excludePage"), pageId: z.string(), reason: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal("restorePage"), pageId: z.string(), toCopyId: z.string() }),
  z.object({ action: z.literal("excludeCopy"), copyId: z.string(), reason: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal("markAbsent"), studentId: z.string(), reason: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal("unmarkAbsent"), studentId: z.string() }),
  z.object({ action: z.literal("replacePages"), copyId: z.string(), fileId: z.string(), replacePageIds: z.array(z.string()).optional() }),
  z.object({ action: z.literal("uploadStudentCopy"), studentId: z.string(), fileId: z.string() }),
  z.object({ action: z.literal("createStudent"), copyId: z.string(), name: z.string().trim().min(2).max(120), rollNo: z.string().trim().min(1).max(40), enrollmentNo: z.string().trim().max(40).optional() }),
  z.object({ action: z.literal("createAllStudents") }),
]);
export type VerifyAction = z.infer<typeof actionInput>;

const stamp = (user: SessionUser) => ({ by: user.name, at: new Date().toISOString() });

async function resequence(batchId: string) {
  const copies = await prisma.answerCopy.findMany({ where: { batchId } });
  const firsts = await Promise.all(copies.map(async (c) => ({ c, first: (await prisma.scanPage.findFirst({ where: { copyId: c.id }, orderBy: { orderInCopy: "asc" } }))?.pageNo ?? 1e9, n: await prisma.scanPage.count({ where: { copyId: c.id, excludedReason: null } }) })));
  firsts.sort((a, b) => a.first - b.first);
  for (const [i, x] of firsts.entries()) {
    if (x.n === 0 && !(await prisma.scanPage.count({ where: { copyId: x.c.id } }))) { await prisma.answerCopy.delete({ where: { id: x.c.id } }); continue; }
    await prisma.answerCopy.update({ where: { id: x.c.id }, data: { seq: i + 1, pageCount: x.n, ...(x.c.maskStatus === "DONE" ? { maskStatus: "STALE" } : {}) } });
  }
}
async function renumber(copyId: string, ids?: string[]) {
  const pages = await prisma.scanPage.findMany({ where: { copyId }, orderBy: [{ orderInCopy: "asc" }, { pageNo: "asc" }] });
  const order = ids ?? pages.map((p) => p.id);
  for (const [i, id] of order.entries()) await prisma.scanPage.update({ where: { id }, data: { orderInCopy: i + 1 } });
}
async function copyOf(batchId: string, copyId: string) {
  const c = await prisma.answerCopy.findUnique({ where: { id: copyId } });
  if (!c || c.batchId !== batchId) throw notFound("Answer sheet not found in this batch");
  return c;
}

/** Reads an extra uploaded file (PDF or images) with OCR and adds its pages to one answer sheet. Nothing is discarded. */
async function ingestPages(user: SessionUser, b: UploadBatch, fileId: string, copyId: string) {
  const f = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.createdById !== user.id) throw notFound("Uploaded file not found");
  const data = await (await storage()).get(f.storageKey);
  const pages = f.mimeType === "application/pdf" ? await renderPdfPages(data, 1, await pdfPageCount(data), 120) : await imagePages(data, f.mimeType);
  const ocr = await ocrPages(pages.map((p) => ({ png: p.png, textLayer: "text" in p ? (p as unknown as { text: never }).text : undefined })), { collegeId: b.collegeId, examId: b.examinationId, batchId: b.id, kind: "ANSWER_SHEET" });
  const bf = await prisma.batchFile.create({ data: { batchId: b.id, fileId: f.id, kind: "REPLACEMENT", pageCount: pages.length, status: "READ" } });
  await prisma.storedFile.update({ where: { id: f.id }, data: { kind: "SCAN", refId: b.id, collegeId: b.collegeId } });
  let pageNo = (await prisma.scanPage.findFirst({ where: { batchId: b.id }, orderBy: { pageNo: "desc" } }))?.pageNo ?? 0;
  const st = await storage();
  for (const [i, pg] of pages.entries()) {
    const key = `page-images/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.png`;
    await st.put(key, pg.png, "image/png");
    const img = await prisma.storedFile.create({ data: { collegeId: b.collegeId, storageKey: key, fileName: "page.png", mimeType: "image/png", sizeBytes: pg.png.length, sha256: sha256(pg.png), kind: "PAGE_IMAGE", refId: b.id, createdById: user.id } });
    const an = analysePage(ocr.pages[i]);
    await prisma.scanPage.create({ data: { batchId: b.id, batchFileId: bf.id, pageInFile: i + 1, pageNo: ++pageNo, imageFileId: img.id, width: pg.width, height: pg.height, ocrText: ocr.pages[i].text.slice(0, 4000), ocr: { lines: ocr.pages[i].lines, confidence: ocr.pages[i].confidence, analysis: an, simulated: ocr.simulated } as never, coverScore: an.score, copyId, orderInCopy: 9000 + i } });
  }
  return { count: pages.length, fileName: f.fileName };
}

/**
 * Creates a student from the details read on an answer-sheet cover (checked by the uploader), in this
 * batch's section and registered for this subject. If the roll number already belongs to a student of
 * the same section, that student is reused and only the subject is added — one student, one marksheet.
 */
async function studentFromCover(b: UploadBatch, d: { name: string; rollNo: string; enrollmentNo?: string }) {
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
  const sec = await prisma.section.findUniqueOrThrow({ where: { id: b.sectionId } });
  const cls = await prisma.classGroup.findUniqueOrThrow({ where: { id: sec.classId } });
  const rollNo = d.rollNo.trim().toUpperCase().replace(/\s+/g, "");
  const enrollmentNo = d.enrollmentNo?.trim().toUpperCase().replace(/\s+/g, "") || "";
  const existing = await prisma.student.findFirst({ where: { collegeId: b.collegeId, rollNo } });
  if (existing) {
    if (existing.sectionId !== b.sectionId) throw conflict(`Roll Number ${rollNo} already belongs to ${existing.name} of another section`);
    if (!existing.subjectIds.includes(es.subjectId)) await prisma.student.update({ where: { id: existing.id }, data: { subjectIds: { push: es.subjectId } } });
    return { student: existing, created: false };
  }
  if (enrollmentNo && (await prisma.student.findUnique({ where: { enrollmentNo } }))) throw conflict(`Enrollment Number ${enrollmentNo} already belongs to another student`);
  const student = await prisma.student.create({
    data: {
      collegeId: b.collegeId, name: d.name.trim().replace(/\s+/g, " "), rollNo,
      // Enrollment number is required and unique; when the cover did not show it, a placeholder is kept until the admin fills it in.
      enrollmentNo: enrollmentNo || `PENDING-${b.collegeId.slice(-6).toUpperCase()}-${rollNo}`,
      courseId: cls.courseId, branchId: cls.branchId, classId: cls.id, sectionId: sec.id, year: cls.year, semester: cls.semester, subjectIds: [es.subjectId],
    },
  });
  await audit(prisma, { collegeId: b.collegeId, action: "STUDENT_CREATED_FROM_COVER", entityType: "Student", entityId: student.id, summary: `${student.name} (Roll Number ${student.rollNo}) added from an answer-sheet cover in batch ${b.code}` });
  return { student, created: true };
}

/**
 * Applies one correction from the Verification Required screen, records it in the audit history
 * (original OCR reading stays in AnswerCopy.detected), then re-checks the batch automatically.
 */
export async function verifyAction(user: SessionUser, batchId: string, a: VerifyAction) {
  const b = await batchAccess(user, batchId, "edit");
  const absentOnly0 = a.action === "markAbsent" || a.action === "unmarkAbsent";
  if (b.status === "MASKING" && !absentOnly0) throw conflict("Student details are being hidden right now. Please try again in a few seconds.");
  if (b.status !== "VERIFICATION" && b.status !== "READY" && !(b.status === "MASKING" && absentOnly0)) throw conflict("Corrections can be made only while the batch is under verification");
  let summary = "";
  let before: unknown = null, after: unknown = null;
  switch (a.action) {
    case "confirm": {
      const is = await prisma.verificationIssue.findUnique({ where: { id: a.issueId } });
      if (!is || is.batchId !== batchId || is.status !== "OPEN") throw notFound("Verification request not found");
      const key = (is.suggestion as { _key?: string } | null)?._key;
      if (is.type === "NO_ANSWER_SHEET") throw unprocessable("A student without an answer sheet must be marked absent, or the missing sheet uploaded.");
      if (is.copyId && ["NAME_MISMATCH", "LOW_CONFIDENCE", "SUBJECT_MISMATCH", "MARKED_ABSENT_BUT_FOUND", "NOT_IN_REGISTER", "DUPLICATE_STUDENT"].includes(is.type)) {
        const c = await copyOf(batchId, is.copyId);
        if (!c.studentId) throw unprocessable("Select the student for this answer sheet first");
        await prisma.answerCopy.update({ where: { id: c.id }, data: { confirmations: { ...((c.confirmations as object) ?? {}), identity: stamp(user) } } });
      } else if (is.copyId && ["POSSIBLE_NEW_SHEET", "MISSING_PAGES", "DUPLICATE_PAGES"].includes(is.type)) {
        const c = await copyOf(batchId, is.copyId);
        await prisma.answerCopy.update({ where: { id: c.id }, data: { confirmations: { ...((c.confirmations as object) ?? {}), separation: stamp(user) } } });
      } else if (is.copyId && ["COPY_NO_MISMATCH", "COPY_NO_NOT_DETECTED"].includes(is.type)) {
        const c = await copyOf(batchId, is.copyId);
        if (!c.copyNo) throw unprocessable("Enter the copy number first");
        await prisma.answerCopy.update({ where: { id: c.id }, data: { confirmations: { ...((c.confirmations as object) ?? {}), copyNo: stamp(user) } } });
      } else if (["ROLL_NOT_DETECTED", "UNKNOWN_STUDENT", "NO_COVER_PAGE"].includes(is.type)) {
        throw unprocessable("Select the correct student (or merge these pages into the right answer sheet) to resolve this request.");
      } else if (key) {
        await prisma.uploadBatch.update({ where: { id: batchId }, data: { acknowledged: { push: key } } });
      }
      summary = `Confirmed: ${is.message}${a.note ? ` — ${a.note}` : ""}`;
      before = { detected: is.detected, expected: is.expected };
      break;
    }
    case "setStudent": {
      const c = await copyOf(batchId, a.copyId);
      const s = await prisma.student.findUnique({ where: { id: a.studentId } });
      const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
      if (!s || s.sectionId !== b.sectionId) throw unprocessable("Select a student of this section");
      if (!s.subjectIds.includes(es.subjectId)) await prisma.student.update({ where: { id: s.id }, data: { subjectIds: { push: es.subjectId } } });
      await prisma.batchAbsentee.deleteMany({ where: { batchId, studentId: s.id } });
      before = { studentId: c.studentId, detected: c.detected };
      await prisma.answerCopy.update({ where: { id: c.id }, data: { studentId: s.id, confirmations: { ...((c.confirmations as object) ?? {}), identity: stamp(user) } } });
      after = { studentId: s.id, rollNo: s.rollNo, name: s.name };
      summary = `Answer sheet ${c.seq} linked to ${s.name} (Roll Number ${s.rollNo})`;
      break;
    }
    case "createStudent": {
      const c = await copyOf(batchId, a.copyId);
      const st = await studentFromCover(b, { name: a.name, rollNo: a.rollNo, enrollmentNo: a.enrollmentNo });
      before = { studentId: c.studentId, detected: c.detected };
      await prisma.answerCopy.update({ where: { id: c.id }, data: { studentId: st.student.id, confirmations: { ...((c.confirmations as object) ?? {}), identity: stamp(user) } } });
      after = { studentId: st.student.id, rollNo: st.student.rollNo, name: st.student.name, created: st.created };
      summary = st.created ? `New student ${st.student.name} (Roll Number ${st.student.rollNo}) added from answer sheet ${c.seq} and linked to it` : `Answer sheet ${c.seq} linked to ${st.student.name} (Roll Number ${st.student.rollNo})`;
      break;
    }
    case "createAllStudents": {
      const open = await prisma.verificationIssue.findMany({ where: { batchId, status: "OPEN", type: "NEW_STUDENT" } });
      const done: string[] = [];
      const skipped: string[] = [];
      for (const is of open) {
        const ns = ((is.suggestion ?? {}) as { newStudent?: { name?: string; rollNo?: string; enrollmentNo?: string } }).newStudent;
        if (!is.copyId || !ns?.name || ns.name.trim().length < 2 || !ns.rollNo) { skipped.push(ns?.rollNo || "?"); continue; }
        try {
          const c = await copyOf(batchId, is.copyId);
          const st = await studentFromCover(b, { name: ns.name, rollNo: ns.rollNo, enrollmentNo: ns.enrollmentNo || undefined });
          await prisma.answerCopy.update({ where: { id: c.id }, data: { studentId: st.student.id, confirmations: { ...((c.confirmations as object) ?? {}), identity: stamp(user) } } });
          done.push(`${st.student.name} (${st.student.rollNo})`);
        } catch { skipped.push(ns.rollNo); }
      }
      if (!done.length) throw unprocessable("No student could be added automatically — open each card and fill in the missing name or roll number.");
      after = { added: done, skipped };
      summary = `${done.length} new student${done.length > 1 ? "s" : ""} added from answer-sheet covers${skipped.length ? `; ${skipped.length} need details filled in by hand` : ""}`;
      break;
    }
    case "setCopyNo": {
      const c = await copyOf(batchId, a.copyId);
      before = { copyNo: c.copyNo };
      await prisma.answerCopy.update({ where: { id: c.id }, data: { copyNo: a.copyNo, confirmations: { ...((c.confirmations as object) ?? {}), copyNo: stamp(user) } } });
      after = { copyNo: a.copyNo };
      summary = `Answer sheet ${c.seq}: copy number corrected from ${c.copyNo ?? "(unread)"} to ${a.copyNo}`;
      break;
    }
    case "split": {
      const c = await copyOf(batchId, a.copyId);
      const pages = await prisma.scanPage.findMany({ where: { copyId: c.id }, orderBy: { orderInCopy: "asc" } });
      const idx = pages.findIndex((p) => p.pageNo === a.atPageNo);
      if (idx <= 0) throw unprocessable("Choose a page after the first page of this answer sheet");
      const startPage = pages[idx];
      const an = (startPage.ocr as { analysis?: ReturnType<typeof analysePage> } | null)?.analysis;
      const n = await prisma.answerCopy.create({ data: { batchId, collegeId: b.collegeId, examSubjectId: b.examSubjectId, seq: 0, status: "NEEDS_VERIFICATION", copyNo: an?.fields.copyNo?.value ?? null, detected: { fields: an?.fields ?? {}, signals: an?.signals ?? [], coverPage: startPage.pageNo, splitBy: user.name, ...(an?.isCover || an?.possibleCover ? {} : { noCover: true }) } as never } });
      await prisma.scanPage.updateMany({ where: { id: { in: pages.slice(idx).map((p) => p.id) } }, data: { copyId: n.id } });
      await prisma.answerCopy.update({ where: { id: c.id }, data: { confirmations: { ...((c.confirmations as object) ?? {}), separation: stamp(user) } } });
      await renumber(c.id); await renumber(n.id); await resequence(batchId);
      summary = `Answer sheet ${c.seq} split: a new answer sheet now starts at scanned page ${a.atPageNo}`;
      break;
    }
    case "merge": {
      const c = await copyOf(batchId, a.copyId), into = await copyOf(batchId, a.intoCopyId);
      if (c.id === into.id) throw unprocessable("Choose a different answer sheet");
      const max = (await prisma.scanPage.findFirst({ where: { copyId: into.id }, orderBy: { orderInCopy: "desc" } }))?.orderInCopy ?? 0;
      const pages = await prisma.scanPage.findMany({ where: { copyId: c.id }, orderBy: { orderInCopy: "asc" } });
      for (const [i, p] of pages.entries()) await prisma.scanPage.update({ where: { id: p.id }, data: { copyId: into.id, orderInCopy: max + i + 1 } });
      await prisma.answerCopy.delete({ where: { id: c.id } });
      await prisma.answerCopy.update({ where: { id: into.id }, data: { confirmations: { ...((into.confirmations as object) ?? {}), separation: stamp(user) } } });
      await renumber(into.id); await resequence(batchId);
      summary = `Answer sheet ${c.seq} (${pages.length} pages) merged into answer sheet ${into.seq}`;
      break;
    }
    case "movePage": {
      const p = await prisma.scanPage.findUnique({ where: { id: a.pageId } });
      if (!p || p.batchId !== batchId) throw notFound();
      const to = await copyOf(batchId, a.toCopyId);
      const from = p.copyId;
      await prisma.scanPage.update({ where: { id: p.id }, data: { copyId: to.id, orderInCopy: 9999 } });
      await renumber(to.id); if (from) await renumber(from);
      await resequence(batchId);
      summary = `Scanned page ${p.pageNo} moved to answer sheet ${to.seq}`;
      break;
    }
    case "reorder": {
      const c = await copyOf(batchId, a.copyId);
      const pages = await prisma.scanPage.findMany({ where: { copyId: c.id } });
      if (pages.length !== a.pageIds.length || !pages.every((p) => a.pageIds.includes(p.id))) throw unprocessable("The page list does not match this answer sheet");
      await renumber(c.id, a.pageIds);
      await prisma.answerCopy.update({ where: { id: c.id }, data: c.maskStatus === "DONE" ? { maskStatus: "STALE" } : {} });
      summary = `Pages of answer sheet ${c.seq} reordered`;
      break;
    }
    case "excludePage": {
      const p = await prisma.scanPage.findUnique({ where: { id: a.pageId } });
      if (!p || p.batchId !== batchId) throw notFound();
      await prisma.scanPage.update({ where: { id: p.id }, data: { excludedReason: a.reason } });
      if (p.copyId) await resequence(batchId);
      summary = `Scanned page ${p.pageNo} set aside (kept, not evaluated): ${a.reason}`;
      break;
    }
    case "restorePage": {
      const p = await prisma.scanPage.findUnique({ where: { id: a.pageId } });
      if (!p || p.batchId !== batchId) throw notFound();
      const to = await copyOf(batchId, a.toCopyId);
      await prisma.scanPage.update({ where: { id: p.id }, data: { excludedReason: null, copyId: to.id, orderInCopy: 9999 } });
      await renumber(to.id); await resequence(batchId);
      summary = `Scanned page ${p.pageNo} restored to answer sheet ${to.seq}`;
      break;
    }
    case "excludeCopy": {
      const c = await copyOf(batchId, a.copyId);
      await prisma.answerCopy.update({ where: { id: c.id }, data: { studentId: null, confirmations: { ...((c.confirmations as object) ?? {}), excluded: { ...stamp(user), reason: a.reason } } } });
      summary = `Pages of answer sheet ${c.seq} marked as not part of any student's answer sheet (kept): ${a.reason}`;
      break;
    }
    case "markAbsent": {
      const s = await prisma.student.findUnique({ where: { id: a.studentId } });
      if (!s || s.sectionId !== b.sectionId) throw notFound("Student not found in this section");
      const linked = await prisma.answerCopy.findFirst({ where: { batchId, studentId: s.id } });
      if (linked) throw conflict(`Answer sheet ${linked.seq} is linked to this student. Re-link it before marking the student absent.`);
      await prisma.batchAbsentee.upsert({ where: { batchId_studentId: { batchId, studentId: s.id } }, create: { batchId, studentId: s.id, reason: a.reason, markedBy: user.name }, update: { reason: a.reason, markedBy: user.name } });
      summary = `${s.name} (Roll Number ${s.rollNo}) marked absent: ${a.reason}`;
      break;
    }
    case "unmarkAbsent": {
      await prisma.batchAbsentee.deleteMany({ where: { batchId, studentId: a.studentId } });
      summary = "Absent mark removed";
      break;
    }
    case "replacePages": {
      const c = await copyOf(batchId, a.copyId);
      const { count, fileName } = await ingestPages(user, b, a.fileId, c.id);
      for (const id of a.replacePageIds ?? []) await prisma.scanPage.updateMany({ where: { id, copyId: c.id }, data: { excludedReason: `Replaced by re-uploaded pages (${fileName})` } });
      await renumber(c.id); await resequence(batchId);
      summary = `${count} re-uploaded page(s) added to answer sheet ${c.seq}${a.replacePageIds?.length ? `, replacing ${a.replacePageIds.length} page(s)` : ""}`;
      break;
    }
    case "uploadStudentCopy": {
      const s = await prisma.student.findUnique({ where: { id: a.studentId } });
      const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
      if (!s || s.sectionId !== b.sectionId || !s.subjectIds.includes(es.subjectId)) throw unprocessable("This student is not registered for this subject in this section");
      const linked = await prisma.answerCopy.findFirst({ where: { batchId, studentId: s.id } });
      if (linked) throw conflict(`Answer sheet ${linked.seq} is already linked to ${s.name}`);
      await prisma.batchAbsentee.deleteMany({ where: { batchId, studentId: s.id } });
      const reg = await prisma.mappingEntry.findFirst({ where: { batchId, studentId: s.id } });
      const c = await prisma.answerCopy.create({ data: { batchId, collegeId: b.collegeId, examSubjectId: b.examSubjectId, seq: 0, studentId: s.id, copyNo: reg?.copyNo ?? null, status: "VERIFIED", detected: { fields: {}, signals: [], uploadedFor: s.rollNo } as never, confirmations: { identity: stamp(user), separation: stamp(user), ...(reg?.copyNo ? { copyNo: stamp(user) } : {}) } } });
      const { count, fileName } = await ingestPages(user, b, a.fileId, c.id);
      await renumber(c.id); await resequence(batchId);
      summary = `Answer sheet of ${s.name} (Roll Number ${s.rollNo}) uploaded separately: ${count} page(s) from ${fileName}`;
      after = { studentId: s.id, pages: count };
      break;
    }
  }
  await validateBatch(batchId, { by: user.name, text: summary });
  await audit(prisma, { user, collegeId: b.collegeId, action: `VERIFY_${a.action.toUpperCase()}`, entityType: "UploadBatch", entityId: batchId, summary, metadata: { input: a, before, after } });
  const absentOnly = a.action === "markAbsent" || a.action === "unmarkAbsent";
  if (b.status === "READY" && !absentOnly) await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "VERIFICATION" } });
  // The last open request resolved → masking starts by itself.
  const masking = await autoMaskIfClear(batchId, user.id);
  return { summary, message: masking ? `${summary}. Everything is verified — hiding student details now.` : summary };
}

// ───────── Step 7: masking ─────────

export async function startMasking(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status === "MASKING") return { message: "Masking is already running." };
  if (b.status !== "VERIFICATION" && b.status !== "READY") throw conflict("Masking starts after verification");
  const open = await prisma.verificationIssue.count({ where: { batchId, status: "OPEN" } });
  if (open) throw unprocessable(`${open} verification request(s) are still open. Resolve them before masking.`);
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "MASKING" } });
  await enqueue(prisma, "MASK_BATCH", { userId: user.id }, batchId);
  await audit(prisma, { user, collegeId: b.collegeId, action: "MASKING_STARTED", entityType: "UploadBatch", entityId: batchId });
}

export const maskAdjustInput = z.object({ copyId: z.string(), page: z.number().int().min(1), regions: z.array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), w: z.number().min(0).max(1), h: z.number().min(0).max(1) })) });
export async function adjustMask(user: SessionUser, batchId: string, i: z.infer<typeof maskAdjustInput>) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "READY") throw conflict("Masking can be adjusted after masking finishes and before completion");
  const c = await copyOf(batchId, i.copyId);
  const regions = { ...((c.maskRegions as Record<number, unknown>) ?? {}), [i.page]: i.regions } as Record<number, { x: number; y: number; w: number; h: number }[]>;
  await maskCopy(c.id, user.id, regions);
  await audit(prisma, { user, collegeId: b.collegeId, action: "MASK_ADJUSTED", entityType: "AnswerCopy", entityId: c.id, summary: `${c.anonymousId} page ${i.page}: ${i.regions.length} masked area(s)` });
}

// ───────── Steps 8–10: summary, complete, submit ─────────

export async function batchSummary(batchId: string) {
  const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: batchId } });
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
  const [pages, copies, students, issues, absentees, paper, usage, excludedPages] = await Promise.all([
    prisma.scanPage.count({ where: { batchId } }),
    prisma.answerCopy.findMany({ where: { batchId } }),
    prisma.student.count({ where: { sectionId: b.sectionId, subjectIds: { has: es.subjectId } } }),
    prisma.verificationIssue.findMany({ where: { batchId }, select: { type: true, status: true } }),
    prisma.batchAbsentee.count({ where: { batchId } }),
    b.questionPaperId ? prisma.questionPaper.findUnique({ where: { id: b.questionPaperId } }) : null,
    prisma.ocrUsage.aggregate({ where: { batchId }, _sum: { failed: true } }),
    prisma.scanPage.count({ where: { batchId, excludedReason: { not: null } } }),
  ]);
  const live = copies.filter((c) => !(c.confirmations as { excluded?: unknown } | null)?.excluded);
  const matched = live.filter((c) => c.studentId).length;
  const ids = live.map((c) => c.studentId).filter(Boolean);
  return {
    totalPages: pages, excludedPages, detectedCopies: live.length, registeredStudents: students, matched,
    unmatched: live.filter((c) => !c.studentId).length,
    duplicates: ids.length - new Set(ids).size + issues.filter((i) => i.status === "OPEN" && /DUPLICATE/.test(i.type)).length,
    absent: absentees, ocrErrors: (usage._sum.failed ?? 0),
    openIssues: issues.filter((i) => i.status === "OPEN").length, resolvedIssues: issues.filter((i) => i.status === "RESOLVED").length,
    masked: live.filter((c) => c.maskStatus === "DONE").length, maskingStatus: live.length && live.every((c) => c.maskStatus === "DONE") ? "Complete" : live.some((c) => c.maskStatus === "STALE") ? "Needs re-masking" : "Pending",
    paperStatus: paper ? paper.status : "Not selected",
    accounted: matched + absentees >= students,
  };
}

export async function markCompleted(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "READY") throw conflict("Finish verification and masking first");
  const s = await batchSummary(batchId);
  const problems: string[] = [];
  if (s.openIssues) problems.push(`${s.openIssues} verification request(s) are open`);
  if (s.maskingStatus !== "Complete") problems.push("some answer sheets are not masked");
  if (s.paperStatus !== "VERIFIED") problems.push("the question paper and marking scheme are not verified");
  if (s.unmatched) problems.push(`${s.unmatched} answer sheet(s) are not linked to a student`);
  if (!s.accounted) problems.push("some registered students have neither an answer sheet nor an absent mark");
  if (problems.length) throw unprocessable(`The batch cannot be completed yet: ${problems.join("; ")}.`);
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "COMPLETED", completedAt: new Date() } });
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_COMPLETED", entityType: "UploadBatch", entityId: batchId, metadata: s });
}

/** Absent / Missing tab: mark one, the selected, or all missing students absent in one action. */
export async function markAbsentMany(user: SessionUser, batchId: string, studentIds: string[], reason: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (!["VERIFICATION", "READY", "MASKING"].includes(b.status)) throw conflict("Students can be marked absent after the documents are processed.");
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } });
  const students = await prisma.student.findMany({ where: { id: { in: studentIds }, sectionId: b.sectionId, subjectIds: { has: es.subjectId } } });
  const linked = new Set((await prisma.answerCopy.findMany({ where: { batchId, studentId: { in: studentIds } }, select: { studentId: true } })).map((c) => c.studentId));
  const ok = students.filter((s) => !linked.has(s.id));
  for (const s of ok) await prisma.batchAbsentee.upsert({ where: { batchId_studentId: { batchId, studentId: s.id } }, create: { batchId, studentId: s.id, reason, markedBy: user.name }, update: { reason, markedBy: user.name } });
  const summary = `${ok.length} student(s) marked absent: ${ok.map((s) => s.rollNo).join(", ")}`;
  await validateBatch(batchId, { by: user.name, text: summary });
  await audit(prisma, { user, collegeId: b.collegeId, action: "VERIFY_MARKABSENT_BULK", entityType: "UploadBatch", entityId: batchId, summary, metadata: { studentIds: ok.map((s) => s.id), reason } });
  if (b.status === "VERIFICATION") await autoMaskIfClear(batchId, user.id);
  const skipped = studentIds.length - ok.length;
  return { message: `${ok.length} student(s) marked absent.${skipped ? ` ${skipped} skipped (an answer sheet is linked to them).` : ""}` };
}

/** One click at the end: mark the batch completed and submit it to the college admin. */
export async function completeAndSubmit(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status === "DRAFT" || b.status === "PROCESSING") throw conflict("Process the documents first.");
  if (b.status === "SUBMITTED" || ORDER_AFTER_SUBMIT.includes(b.status)) return { message: "This batch is already submitted." };
  if (b.status === "VERIFICATION" || b.status === "MASKING") {
    const s = await batchSummary(batchId);
    const blockers = submitBlockers(s, true);
    if (blockers.length) throw unprocessable(`Please finish first: ${blockers.join("; ")}.`);
    if (b.status === "MASKING") {
      const job = await prisma.job.findFirst({ where: { batchId, type: "MASK_BATCH", status: { in: ["QUEUED", "RUNNING"] } }, orderBy: { createdAt: "desc" } });
      if (job) await prisma.job.update({ where: { id: job.id }, data: { payload: { ...(job.payload as object), userId: user.id, submit: true } } });
    } else {
      const { autoMaskIfClear } = await import("./pipeline");
      await autoMaskIfClear(batchId, user.id, true);
    }
    return { message: "Almost done — student details are being hidden. The batch will be submitted automatically in a moment." };
  }
  if (b.status === "READY") {
    const blockers = submitBlockers(await batchSummary(batchId));
    if (blockers.length) throw unprocessable(`Please finish first: ${blockers.join("; ")}.`);
    await markCompleted(user, batchId);
  }
  await submitToAdmin(user, batchId);
  return { message: "Batch submitted for evaluation." };
}
const ORDER_AFTER_SUBMIT = ["ASSIGNED", "IN_EVALUATION", "EVALUATED"];

/** Plain-language list of what still stops submission. `beforeMasking` skips the masking check. */
export function submitBlockers(s: Awaited<ReturnType<typeof batchSummary>>, beforeMasking = false) {
  const p: string[] = [];
  const missing = s.registeredStudents - s.matched - s.absent;
  const otherOpen = s.openIssues - Math.max(0, missing);
  if (otherOpen > 0) p.push(`${otherOpen} item(s) in Needs Attention`);
  if (missing > 0) p.push(`${missing} student(s) without an answer sheet — mark them absent or upload their sheets`);
  if (s.unmatched) p.push(`${s.unmatched} answer sheet(s) not linked to a student`);
  if (s.paperStatus !== "VERIFIED") p.push("the question paper marks are not confirmed");
  if (!beforeMasking && s.maskingStatus !== "Complete") p.push("student details are still being hidden");
  return p;
}

export async function submitToAdmin(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "COMPLETED") throw conflict("Mark the batch completed before submitting");
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "SUBMITTED", submittedAt: new Date() } });
  const admins = await prisma.user.findMany({ where: { collegeId: b.collegeId, role: "COLLEGE_ADMIN", isActive: true } });
  await notify(prisma, admins.map((a) => a.id), { title: `Batch ${b.code} submitted`, body: "A completed batch is ready for assignment to evaluators.", link: "/admin/evaluation" });
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_SUBMITTED", entityType: "UploadBatch", entityId: batchId });
}

export async function reopenBatch(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "edit");
  if (b.status !== "COMPLETED") throw conflict("Only a completed (not yet submitted) batch can be reopened");
  await prisma.uploadBatch.update({ where: { id: batchId }, data: { status: "READY", completedAt: null } });
  await audit(prisma, { user, collegeId: b.collegeId, action: "BATCH_REOPENED", entityType: "UploadBatch", entityId: batchId });
}
