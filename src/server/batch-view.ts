import "server-only";
import { prisma } from "@/lib/db";
import { signedFileUrl } from "@/lib/files/signed-url";
import type { SessionUser } from "@/lib/auth/session";
import { batchSummary, batchAccess } from "@/services/batch";
import type { CoverAnalysis, CoverFields } from "@/lib/cover";

export type WizardData = Awaited<ReturnType<typeof loadWizard>>;

/** Everything the 10-step upload screen needs, with signed (expiring) links for images. */
export async function loadWizard(user: SessionUser, batchId: string) {
  const b = await batchAccess(user, batchId, "view");
  let canEdit = true;
  try { await batchAccess(user, batchId, "edit"); } catch { canEdit = false; }
  const [es, exam, section, owner, uploader, files, job, copies, pages, issues, absentees, mapping, history] = await Promise.all([
    prisma.examSubject.findUniqueOrThrow({ where: { id: b.examSubjectId } }),
    prisma.examination.findUniqueOrThrow({ where: { id: b.examinationId } }),
    prisma.section.findUniqueOrThrow({ where: { id: b.sectionId } }),
    prisma.faculty.findUniqueOrThrow({ where: { id: b.responsibleFacultyId } }),
    prisma.user.findUniqueOrThrow({ where: { id: b.uploaderUserId } }),
    prisma.batchFile.findMany({ where: { batchId }, orderBy: { createdAt: "asc" } }),
    prisma.job.findFirst({ where: { batchId }, orderBy: { createdAt: "desc" } }),
    prisma.answerCopy.findMany({ where: { batchId }, orderBy: { seq: "asc" } }),
    prisma.scanPage.findMany({ where: { batchId }, orderBy: { pageNo: "asc" }, select: { id: true, pageNo: true, copyId: true, orderInCopy: true, imageFileId: true, excludedReason: true, coverScore: true, ocr: true } }),
    prisma.verificationIssue.findMany({ where: { batchId }, orderBy: [{ status: "asc" }, { createdAt: "asc" }] }),
    prisma.batchAbsentee.findMany({ where: { batchId } }),
    prisma.mappingEntry.findMany({ where: { batchId }, orderBy: { rowNo: "asc" } }),
    prisma.auditLog.findMany({ where: { entityId: batchId }, orderBy: { createdAt: "desc" }, take: 60 }),
  ]);
  const subject = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
  const ownerUser = await prisma.user.findUniqueOrThrow({ where: { id: owner.userId } });
  const students = await prisma.student.findMany({ where: { sectionId: b.sectionId, subjectIds: { has: es.subjectId } }, orderBy: { rollNo: "asc" }, select: { id: true, name: true, rollNo: true, enrollmentNo: true } });
  const storedFiles = await prisma.storedFile.findMany({ where: { id: { in: files.map((f) => f.fileId) } } });
  const paper = b.questionPaperId ? await prisma.questionPaper.findUnique({ where: { id: b.questionPaperId } }) : null;
  // The OCR job of the selected paper, so its error (e.g. Google refusing the key) can be shown on step 4.
  const paperJob = paper ? (await prisma.job.findMany({ where: { type: "PROCESS_PAPER" }, orderBy: { createdAt: "desc" }, take: 50 })).find((j) => (j.payload as { paperId?: string } | null)?.paperId === paper.id) ?? null : null;
  const papers = await prisma.questionPaper.findMany({ where: { examSubjectId: es.id }, orderBy: { createdAt: "desc" } });
  const paperJobs = await prisma.job.findMany({ where: { type: "PROCESS_PAPER" }, orderBy: { createdAt: "desc" }, take: 200 });
  const paperFiles = await prisma.storedFile.findMany({ where: { id: { in: papers.map((p) => p.fileId) } } });
  const sign = (id: string | null | undefined) => (id ? signedFileUrl(id, user.id, { ttl: 3600 }) : Promise.resolve(null));
  const pageViews = await Promise.all(pages.map(async (p) => {
    const o = p.ocr as unknown as { analysis?: CoverAnalysis; confidence?: number } | null;
    return { id: p.id, pageNo: p.pageNo, copyId: p.copyId, order: p.orderInCopy ?? 0, img: await sign(p.imageFileId), excluded: p.excludedReason, cover: !!o?.analysis?.isCover, possible: !!o?.analysis?.possibleCover, label: o?.analysis?.pageLabel ?? null, conf: o?.confidence ?? null,
      name: o?.analysis?.fields?.name?.value ?? null, roll: o?.analysis?.fields?.rollNo?.value ?? o?.analysis?.fields?.enrollmentNo?.value ?? null,
      read: !(o as { notRead?: boolean } | null)?.notRead };
  }));
  const copyViews = await Promise.all(copies.map(async (c) => {
    const d = (c.detected ?? {}) as { fields?: CoverFields; noCover?: boolean; signals?: string[]; autoRegistered?: boolean; fromRegister?: boolean; sectionNote?: string | null };
    const f = d.fields ?? {};
    const conf = (c.confirmations ?? {}) as Record<string, { by: string; at: string; reason?: string }>;
    const cps = pageViews.filter((p) => p.copyId === c.id && !p.excluded).sort((a, b) => a.order - b.order);
    const fieldConf = [f.rollNo?.conf, f.name?.conf, f.copyNo?.conf].filter((x): x is number => typeof x === "number");
    return {
      id: c.id, seq: c.seq, studentId: c.studentId, copyNo: c.copyNo, status: c.status, anonymousId: c.anonymousId, maskStatus: c.maskStatus,
      pages: cps.map((p) => p.pageNo), pageIds: cps.map((p) => p.id), first: cps[0]?.img ?? null, noCover: !!d.noCover, autoRegistered: !!d.autoRegistered, fromRegister: !!d.fromRegister, sectionNote: d.sectionNote ?? null, signals: d.signals ?? [],
      detected: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { value: v!.value, conf: v!.conf }])) as Record<string, { value: string; conf: number }>,
      confidence: fieldConf.length ? Math.min(...fieldConf) : null, confirmations: conf, maskRegions: (c.maskRegions ?? {}) as Record<string, { x: number; y: number; w: number; h: number }[]>,
      masked: c.maskedFileId ? await sign(c.maskedFileId) : null, original: c.originalFileId ? await sign(c.originalFileId) : null,
    };
  }));
  return {
    canEdit,
    batch: { id: b.id, code: b.code, status: b.status, totalPages: b.totalPages, ocrSimulated: b.ocrSimulated, createdAt: b.createdAt.toISOString(), completedAt: b.completedAt?.toISOString() ?? null, submittedAt: b.submittedAt?.toISOString() ?? null, questionPaperId: b.questionPaperId },
    exam: { id: exam.id, name: exam.name, session: exam.session }, subject: { id: subject.id, name: subject.name, code: subject.code }, examSubject: { id: es.id, maxMarks: es.maxMarks, passMarks: es.passMarks, examDate: es.examDate.toISOString() },
    section: section.name, owner: ownerUser.name, uploader: uploader.name, uploaderIsOwner: uploader.id === ownerUser.id,
    files: await Promise.all(files.map(async (f) => { const sf = storedFiles.find((x) => x.id === f.fileId); return { id: f.id, kind: f.kind, status: f.status, pageCount: f.pageCount, name: sf?.fileName ?? "", size: sf?.sizeBytes ?? 0, url: await sign(f.fileId) }; })),
    job: job ? { id: job.id, type: job.type, status: job.status, progress: job.progress, message: job.message, error: job.error } : null,
    paper: paper ? { id: paper.id, status: paper.status, simulated: paper.ocrSimulated, totalMarks: paper.totalMarks, auto: !!(paper.detected as { autoApproved?: boolean } | null)?.autoApproved } : null,
    paperJob: paperJob ? { id: paperJob.id, status: paperJob.status, error: paperJob.error, message: paperJob.message, progress: paperJob.progress } : null,
    papers: await Promise.all(papers.map(async (p) => {
      const job = p.status === "UPLOADED" || p.status === "PROCESSING" ? paperJobs.find((j) => (j.payload as { paperId?: string } | null)?.paperId === p.id) ?? null : null;
      return { id: p.id, status: p.status, fileName: paperFiles.find((f) => f.id === p.fileId)?.fileName ?? "", createdAt: p.createdAt.toISOString(), url: await sign(p.fileId), job: job ? { id: job.id, status: job.status, error: job.error } : null,
        // Stuck: still "Processing" but no reading is queued or running (e.g. the server was restarted mid-way).
        stuck: (p.status === "UPLOADED" || p.status === "PROCESSING") && (!job || job.status === "DONE") && Date.now() - p.createdAt.getTime() > 3 * 60_000 };
    })),
    copies: copyViews, pages: pageViews,
    issues: issues.map((i) => ({ id: i.id, type: i.type, message: i.message, status: i.status, copyId: i.copyId, studentId: i.studentId, pages: i.pages, detected: i.detected as Record<string, unknown> | null, expected: i.expected as Record<string, unknown> | null, suggestion: i.suggestion as Record<string, unknown> | null, resolution: i.resolution, resolvedBy: i.resolvedBy, resolvedAt: i.resolvedAt?.toISOString() ?? null, createdAt: i.createdAt.toISOString() })),
    students, absentees: absentees.map((a) => ({ studentId: a.studentId, reason: a.reason, markedBy: a.markedBy })),
    mapping: mapping.map((m) => ({ rowNo: m.rowNo, name: m.name, rollNo: m.rollNo, enrollmentNo: m.enrollmentNo, copyNo: m.copyNo, attendance: m.attendance, studentId: m.studentId })),
    summary: await batchSummary(batchId),
    history: history.map((h) => ({ id: h.id, action: h.action, summary: h.summary, actor: h.actorName, at: h.createdAt.toISOString(), metadata: h.metadata as Record<string, unknown> | null })),
  };
}
