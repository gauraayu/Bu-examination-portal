import "server-only";
import { prisma, withTx } from "@/lib/db";
import { audit, notify } from "@/lib/audit";
import { conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { getSetting } from "@/lib/settings";
import { round2 } from "@/lib/utils";
import type { SessionUser } from "@/lib/auth/session";

export type SheetRow = {
  studentId: string; name: string; rollNo: string; enrollmentNo: string; section: string;
  status: "PENDING" | "ABSENT" | "SUBMITTED" | "VERIFIED" | "PUBLISHED";
  marks: number | null; maxMarks: number; isPass: boolean | null; revised: boolean; version: number;
  questionMarks: Record<string, number | "NA" | null>; resultId: string | null; evaluationId: string | null; anonymousId: string | null; remarks: string | null;
};

/** Subject-wise marks sheet. Students without an evaluated answer sheet are "Pending" (never zero). */
export async function marksSheet(examSubjectId: string, sectionId?: string | null) {
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: examSubjectId } });
  const exam = await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } });
  const subject = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
  const students = await prisma.student.findMany({ where: { classId: exam.classId, subjectIds: { has: es.subjectId }, ...(sectionId ? { sectionId } : {}) }, orderBy: { rollNo: "asc" } });
  const sections = new Map((await prisma.section.findMany({ where: { classId: exam.classId } })).map((s) => [s.id, s.name]));
  const results = await prisma.result.findMany({ where: { examSubjectId } });
  const byStudent = new Map(results.map((r) => [r.studentId, r]));
  const batches = await prisma.uploadBatch.findMany({ where: { examSubjectId }, select: { id: true } });
  const absent = new Map((await prisma.batchAbsentee.findMany({ where: { batchId: { in: batches.map((b) => b.id) } } })).map((a) => [a.studentId, a]));
  const evalIds = results.map((r) => r.evaluationId).filter(Boolean) as string[];
  const qmarks = await prisma.questionMark.findMany({ where: { evaluationId: { in: evalIds } } });
  const evals = new Map((await prisma.evaluation.findMany({ where: { id: { in: evalIds } } })).map((e) => [e.id, e]));
  const copies = new Map((await prisma.answerCopy.findMany({ where: { id: { in: results.map((r) => r.copyId).filter(Boolean) as string[] } } })).map((c) => [c.id, c]));
  const paper = es.questionPaperId ? await prisma.schemeQuestion.findMany({ where: { paperId: es.questionPaperId }, orderBy: { orderIndex: "asc" } }) : [];
  const leafQs = paper.filter((q) => !paper.some((k) => k.parentId === q.id));
  const rows: SheetRow[] = students.map((s) => {
    const r = byStudent.get(s.id);
    const isAbsent = r?.isAbsent || (!r && absent.has(s.id));
    const qm: SheetRow["questionMarks"] = {};
    if (r?.evaluationId) for (const m of qmarks.filter((x) => x.evaluationId === r.evaluationId)) { const q = paper.find((p) => p.id === m.questionId); if (q) qm[q.number] = m.notAttempted ? "NA" : m.marks; }
    return {
      studentId: s.id, name: s.name, rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, section: sections.get(s.sectionId) ?? "",
      status: isAbsent ? "ABSENT" : r && r.marks != null ? (r.status as SheetRow["status"]) : "PENDING",
      marks: isAbsent ? null : r?.marks ?? null, maxMarks: es.maxMarks, isPass: isAbsent ? false : r?.marks != null ? r.marks >= es.passMarks : null,
      revised: !!r?.revised, version: r?.version ?? 0, questionMarks: qm, resultId: r?.id ?? null, evaluationId: r?.evaluationId ?? null,
      anonymousId: r?.copyId ? copies.get(r.copyId)?.anonymousId ?? null : null, remarks: r?.evaluationId ? evals.get(r.evaluationId)?.overallRemarks ?? null : null,
    };
  });
  const done = rows.filter((r) => r.marks != null);
  return {
    exam, subject, examSubject: es, questions: leafQs.map((q) => q.number), rows,
    stats: { students: rows.length, evaluated: done.length, pending: rows.filter((r) => r.status === "PENDING").length, absent: rows.filter((r) => r.status === "ABSENT").length, passed: done.filter((r) => r.isPass).length, failed: done.filter((r) => !r.isPass).length + rows.filter((r) => r.status === "ABSENT").length, average: done.length ? round2(done.reduce((s, r) => s + (r.marks ?? 0), 0) / done.length) : 0, highest: done.length ? Math.max(...done.map((r) => r.marks!)) : 0 },
  };
}

/** Consolidated marksheet across all subjects of an examination. Pending subjects keep the overall result pending. */
export async function consolidated(examinationId: string, sectionId?: string | null, publishedOnly = false) {
  const exam = await prisma.examination.findUniqueOrThrow({ where: { id: examinationId } });
  const ess = await prisma.examSubject.findMany({ where: { examinationId } });
  const subjects = new Map((await prisma.subject.findMany({ where: { id: { in: ess.map((e) => e.subjectId) } } })).map((s) => [s.id, s]));
  const passPct = await getSetting("passPercentOverall", exam.collegeId);
  const sheets = await Promise.all(ess.map((e) => marksSheet(e.id, sectionId)));
  const cols = ess.map((e) => ({ examSubjectId: e.id, code: subjects.get(e.subjectId)!.code, name: subjects.get(e.subjectId)!.name, maxMarks: e.maxMarks, passMarks: e.passMarks }));
  const studentIds = [...new Set(sheets.flatMap((s) => s.rows.map((r) => r.studentId)))];
  const rows = studentIds.map((sid) => {
    const base = sheets.flatMap((s) => s.rows).find((r) => r.studentId === sid)!;
    const subs = sheets.map((sh) => {
      const r = sh.rows.find((x) => x.studentId === sid);
      if (!r) return { status: "NOT_REGISTERED" as const, marks: null, isPass: null, max: sh.examSubject.maxMarks, revised: false };
      const hidden = publishedOnly && r.status !== "PUBLISHED" && r.status !== "ABSENT";
      return { status: hidden ? ("PENDING" as const) : r.status, marks: hidden ? null : r.marks, isPass: hidden ? null : r.isPass, max: sh.examSubject.maxMarks, revised: r.revised };
    });
    const reg = subs.filter((s) => s.status !== "NOT_REGISTERED");
    const pending = reg.some((s) => s.status === "PENDING");
    const total = reg.reduce((a, s) => a + (s.marks ?? 0), 0);
    const max = reg.reduce((a, s) => a + s.max, 0);
    const percentage = max ? round2((total / max) * 100) : 0;
    const allPass = reg.every((s) => s.isPass);
    return { studentId: sid, name: base.name, rollNo: base.rollNo, enrollmentNo: base.enrollmentNo, section: base.section, subjects: subs, total: pending ? null : total, max, percentage: pending ? null : percentage, result: pending ? "PENDING" : allPass && percentage >= passPct ? "PASS" : "FAIL" };
  }).sort((a, b) => a.rollNo.localeCompare(b.rollNo));
  return { exam, cols, rows, passPct };
}

type Scope = { examinationId: string; examSubjectId?: string | null; sectionId?: string | null };
async function scopeResults(user: SessionUser, s: Scope) {
  const exam = await prisma.examination.findUnique({ where: { id: s.examinationId } });
  if (!exam) throw notFound();
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== exam.collegeId) throw forbidden();
  const rs = await prisma.result.findMany({ where: { examinationId: exam.id, ...(s.examSubjectId ? { examSubjectId: s.examSubjectId } : {}), ...(s.sectionId ? { sectionId: s.sectionId } : {}) } });
  return { exam, rs };
}

/** Adds absent results so they are published with the rest. */
async function materialiseAbsent(s: Scope) {
  const ess = await prisma.examSubject.findMany({ where: { examinationId: s.examinationId, ...(s.examSubjectId ? { id: s.examSubjectId } : {}) } });
  for (const es of ess) {
    const sheet = await marksSheet(es.id, s.sectionId);
    for (const r of sheet.rows.filter((x) => x.status === "ABSENT" && !x.resultId)) {
      const st = await prisma.student.findUniqueOrThrow({ where: { id: r.studentId } });
      await prisma.result.create({ data: { collegeId: es.collegeId, examinationId: es.examinationId, examSubjectId: es.id, studentId: st.id, sectionId: st.sectionId, maxMarks: es.maxMarks, isAbsent: true, isPass: false, status: "SUBMITTED" } }).catch(() => undefined);
    }
  }
}

export async function verifyResults(user: SessionUser, s: Scope) {
  await materialiseAbsent(s);
  const { exam, rs } = await scopeResults(user, s);
  const todo = rs.filter((r) => r.status === "SUBMITTED");
  if (!todo.length) throw unprocessable("There are no submitted results to verify in this selection");
  await prisma.result.updateMany({ where: { id: { in: todo.map((r) => r.id) } }, data: { status: "VERIFIED" } });
  await audit(prisma, { user, collegeId: exam.collegeId, action: "RESULTS_VERIFIED", entityType: "Examination", entityId: exam.id, summary: `${todo.length} results verified`, metadata: s });
  return { count: todo.length };
}

/** Publishes verified results for a subject, a class section or the whole exam. Published versions are locked. */
export async function publishResults(user: SessionUser, s: Scope) {
  const { exam, rs } = await scopeResults(user, s);
  const sheetPending = s.examSubjectId ? (await marksSheet(s.examSubjectId, s.sectionId)).stats.pending : 0;
  const todo = rs.filter((r) => r.status === "VERIFIED");
  if (!todo.length) throw unprocessable("Verify the results before publishing");
  if (rs.some((r) => r.status === "SUBMITTED")) throw unprocessable("Some results in this selection are not verified yet");
  const now = new Date();
  await withTx(async (tx) => {
    await tx.result.updateMany({ where: { id: { in: todo.map((r) => r.id) } }, data: { status: "PUBLISHED", publishedAt: now, publishedById: user.id } });
    for (const r of todo) await tx.resultVersion.create({ data: { resultId: r.id, version: r.version, marks: r.marks, reason: "Published", byUserId: user.id } });
    await tx.publication.create({ data: { collegeId: exam.collegeId, examinationId: exam.id, scope: s.examSubjectId ? (s.sectionId ? "SUBJECT_SECTION" : "SUBJECT") : s.sectionId ? "SECTION" : "EXAM", examSubjectId: s.examSubjectId ?? null, sectionId: s.sectionId ?? null, count: todo.length, byUserId: user.id } });
    await audit(tx, { user, collegeId: exam.collegeId, action: "RESULTS_PUBLISHED", entityType: "Examination", entityId: exam.id, summary: `${todo.length} results published${sheetPending ? ` (${sheetPending} still pending)` : ""}`, metadata: s });
  });
  const users = await prisma.user.findMany({ where: { collegeId: exam.collegeId, role: { in: ["FACULTY", "REEVAL_MANAGER"] }, isActive: true } });
  await notify(prisma, users.map((u) => u.id), { title: `Results published: ${exam.name}`, body: `${todo.length} results were published.`, link: "/faculty/results" });
  return { count: todo.length };
}

export async function unpublishGuard() { throw conflict("Published results are locked. Changes are made only through re-evaluation."); }
