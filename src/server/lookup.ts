import "server-only";
import { prisma } from "@/lib/db";

/** Names for ids, loaded in bulk for list pages. */
export async function names(collegeId?: string | null) {
  const w = collegeId ? { collegeId } : {};
  const [subjects, exams, sections, classes, faculty, users, colleges, ess] = await Promise.all([
    prisma.subject.findMany({ where: w }), prisma.examination.findMany({ where: w }), prisma.section.findMany({ where: w }), prisma.classGroup.findMany({ where: w }),
    prisma.faculty.findMany({ where: w }), prisma.user.findMany({ where: w, select: { id: true, name: true, email: true, role: true, isActive: true } }), prisma.college.findMany(), prisma.examSubject.findMany({ where: w }),
  ]);
  const userById = new Map(users.map((u) => [u.id, u]));
  return {
    subject: new Map(subjects.map((s) => [s.id, s])), exam: new Map(exams.map((e) => [e.id, e])), section: new Map(sections.map((s) => [s.id, s])), cls: new Map(classes.map((c) => [c.id, c])),
    faculty: new Map(faculty.map((f) => [f.id, { ...f, name: userById.get(f.userId)?.name ?? "", email: userById.get(f.userId)?.email ?? "" }])), user: userById, college: new Map(colleges.map((c) => [c.id, c])),
    examSubject: new Map(ess.map((e) => [e.id, e])),
  };
}
export type Names = Awaited<ReturnType<typeof names>>;
