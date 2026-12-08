import "server-only";
import { prisma } from "@/lib/db";

/**
 * Question papers of a college whose marking scheme is still "Needs review", split into the ones that matter
 * (a batch uses it, or its subject has no approved scheme yet) and old uploads already replaced by an
 * approved paper (nothing to do — they are not counted on the dashboard).
 */
export async function schemesToReview(collegeId: string) {
  const papers = await prisma.questionPaper.findMany({ where: { collegeId, status: "NEEDS_REVIEW" }, orderBy: { createdAt: "desc" } });
  if (!papers.length) return { pending: [], replaced: [] };
  const esIds = [...new Set(papers.map((p) => p.examSubjectId))];
  const [ess, batches, verified, qs] = await Promise.all([
    prisma.examSubject.findMany({ where: { id: { in: esIds } } }),
    prisma.uploadBatch.findMany({ where: { questionPaperId: { in: papers.map((p) => p.id) } }, select: { id: true, code: true, questionPaperId: true } }),
    prisma.questionPaper.findMany({ where: { examSubjectId: { in: esIds }, status: "VERIFIED" }, select: { examSubjectId: true } }),
    prisma.schemeQuestion.findMany({ where: { paperId: { in: papers.map((p) => p.id) } }, select: { paperId: true, maxMarks: true } }),
  ]);
  const [subjects, exams, users] = await Promise.all([
    prisma.subject.findMany({ where: { id: { in: ess.map((e) => e.subjectId) } } }),
    prisma.examination.findMany({ where: { id: { in: ess.map((e) => e.examinationId) } } }),
    prisma.user.findMany({ where: { id: { in: papers.map((p) => p.uploadedById) } }, select: { id: true, name: true } }),
  ]);
  const rows = papers.map((p) => {
    const es = ess.find((e) => e.id === p.examSubjectId)!;
    const sub = subjects.find((s) => s.id === es.subjectId);
    const usedBy = batches.filter((b) => b.questionPaperId === p.id);
    const mine = qs.filter((q) => q.paperId === p.id);
    const detected = (p.detected ?? {}) as { warnings?: string[] };
    return {
      id: p.id, subject: sub ? `${sub.name} (${sub.code})` : "—", exam: exams.find((e) => e.id === es.examinationId)?.name ?? "—",
      uploadedBy: users.find((u) => u.id === p.uploadedById)?.name ?? "—", uploadedAt: p.createdAt,
      questions: mine.length, missingMarks: mine.filter((q) => !q.maxMarks).length,
      notes: (detected.warnings ?? []).filter((w) => !/^Filled automatically/.test(w)).length,
      batches: usedBy.map((b) => ({ id: b.id, code: b.code })),
      replaced: !usedBy.length && verified.some((v) => v.examSubjectId === p.examSubjectId),
    };
  });
  return { pending: rows.filter((r) => !r.replaced), replaced: rows.filter((r) => r.replaced) };
}
