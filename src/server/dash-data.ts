import "server-only";
import { prisma } from "@/lib/db";

/** Per exam subject: students evaluated, pass rate and average (results of the latest active exam). */
export async function subjectResults(collegeId: string) {
  const exam = await prisma.examination.findFirst({ where: { collegeId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } }) ?? await prisma.examination.findFirst({ where: { collegeId }, orderBy: { createdAt: "desc" } });
  if (!exam) return { exam: null, rows: [] };
  const ess = await prisma.examSubject.findMany({ where: { examinationId: exam.id }, orderBy: { examDate: "asc" } });
  const subs = new Map((await prisma.subject.findMany({ where: { id: { in: ess.map((e) => e.subjectId) } } })).map((s) => [s.id, s]));
  const results = await prisma.result.findMany({ where: { examinationId: exam.id, isAbsent: false, marks: { not: null } } });
  const rows = ess.map((e) => {
    const rs = results.filter((r) => r.examSubjectId === e.id);
    const pass = rs.filter((r) => (r.marks ?? 0) >= e.passMarks).length;
    return { id: e.id, name: subs.get(e.subjectId)?.name ?? "", evaluated: rs.length, passPct: rs.length ? Math.round((pass / rs.length) * 100) : 0, avgPct: rs.length ? Math.round((rs.reduce((a, r) => a + (r.marks ?? 0), 0) / rs.length / e.maxMarks) * 100) : 0, deadline: e.deadline };
  });
  return { exam, rows };
}

export async function recentActivity(where: { collegeId?: string; actorId?: string } = {}, take = 8) {
  const rows = await prisma.auditLog.findMany({ where: { ...where, action: { notIn: ["LOGIN", "LOGIN_FAILED"] } }, orderBy: { createdAt: "desc" }, take });
  const act = (a: string) => a.replace(/_/g, " ").toLowerCase().replace(/^reeval /, "re-evaluation ").replace(/^reevaluation /, "re-evaluation ").replace(/^\w/, (c) => c.toUpperCase());
  return rows.map((r) => ({ id: r.id, summary: r.summary ? `${act(r.action)}: ${r.summary}` : act(r.action), action: r.action, actor: r.actorName, at: r.createdAt }));
}
