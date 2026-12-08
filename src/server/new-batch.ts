import "server-only";
import { prisma } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";
import type { NewBatchOptions } from "@/components/upload/new-batch";
import { notFound } from "@/lib/errors";
import { ocrPages } from "@/lib/ocr";
import { analysePage } from "@/lib/cover";
import { detectTarget, extractSubject } from "@/lib/detect-target";
import { readPaperMeta } from "@/lib/qp-sections";
import { forbidden, unprocessable } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { filePages } from "@/services/pipeline";

export async function newBatchOptions(user: SessionUser): Promise<NewBatchOptions> {
  const collegeId = user.collegeId!;
  const exams = await prisma.examination.findMany({ where: { collegeId, status: "ACTIVE" }, orderBy: { createdAt: "desc" } });
  const ess = await prisma.examSubject.findMany({ where: { examinationId: { in: exams.map((e) => e.id) } } });
  const subjects = new Map((await prisma.subject.findMany({ where: { collegeId } })).map((s) => [s.id, s]));
  const sections = await prisma.section.findMany({ where: { classId: { in: exams.map((e) => e.classId) } }, orderBy: { name: "asc" } });
  const classes = new Map((await prisma.classGroup.findMany({ where: { collegeId } })).map((c) => [c.id, c]));
  const courses = new Map((await prisma.course.findMany({ where: { collegeId } })).map((c) => [c.id, c]));
  let teach: Set<string> | null = null;
  if (user.facultyId && (user.role === "FACULTY" || user.role === "UPLOADER")) teach = new Set((await prisma.facultySubject.findMany({ where: { facultyId: user.facultyId } })).map((t) => t.subjectId));
  const owner = user.facultyId ? await prisma.faculty.findUnique({ where: { id: user.facultyId } }) : null;
  const ownerName = owner ? (await prisma.user.findUnique({ where: { id: owner.userId } }))?.name ?? null : null;
  const facs = user.role === "COLLEGE_ADMIN" || user.role === "SUPER_ADMIN" ? await prisma.faculty.findMany({ where: { collegeId } }) : [];
  const fusers = new Map((await prisma.user.findMany({ where: { id: { in: facs.map((f) => f.userId) } } })).map((u) => [u.id, u]));
  return {
    exams: exams.map((e) => ({
      id: e.id, name: e.name, course: courses.get(e.courseId)?.code, semester: e.semester,
      subjects: ess.filter((x) => x.examinationId === e.id).map((x) => { const s = subjects.get(x.subjectId)!; return { id: x.id, code: s.code, name: s.name, label: `${s.name} (${s.code})${teach && !teach.has(s.id) ? " — not in your subjects" : ""}` }; }),
      sections: sections.filter((s) => s.classId === e.classId).map((s) => ({ id: s.id, label: `${classes.get(s.classId)?.name ?? ""} — Section ${s.name}` })),
    })),
    faculty: facs.length ? facs.map((f) => ({ id: f.id, label: `${fusers.get(f.userId)?.name} (${f.employeeId})` })) : undefined,
    owner: ownerName,
  };
}

/**
 * Reads the first page of an uploaded question paper (or answer sheet) with OCR and suggests the examination,
 * subject and section. The user still sees and can change the choice before the batch is created.
 */
export async function detectUploadTarget(user: SessionUser, fileId: string, kind: "PAPER" | "SCAN") {
  const f = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.createdById !== user.id) throw notFound("Uploaded file not found");
  const src = await filePages(fileId);
  const pages = await src.render(1, Math.min(src.count, kind === "PAPER" ? 2 : 1));
  const o = await ocrPages(pages.map((p) => ({ png: p.png, textLayer: p.text })), { collegeId: user.collegeId, kind: kind === "PAPER" ? "QUESTION_PAPER" : "ANSWER_SHEET" });
  const text = o.pages.map((p) => p.text).join("\n");
  const cover = kind === "SCAN" && o.pages[0] ? analysePage(o.pages[0]).fields.subjectCode?.value ?? null : null;
  const pm = readPaperMeta(text);
  const target = detectTarget(text, await newBatchOptions(user), cover, pm.courseShort && pm.semesterNo ? { course: pm.courseShort, semester: pm.semesterNo } : null);
  // The subject is not part of this examination yet: offer to add it (like a new student is added).
  const ns = target?.examSubjectId ? null : extractSubject(text);
  const newSubject = ns && (ns.code || ns.name) ? { code: ns.code ?? (cover ? cover.toUpperCase() : null), name: ns.name } : null;
  // No examination of this college matches the paper: offer to create it from the details printed on the paper.
  const meta = kind === "PAPER" ? pm : null;
  const newExam = meta?.courseShort && meta.semesterNo ? { name: examNameFrom(meta), course: meta.course ?? meta.courseShort, semester: meta.semester ?? `Semester ${meta.semesterNo}`, year: meta.year ?? null, subject: meta.title ?? null, code: meta.paperCode ?? null, maxMarks: meta.maxMarks ?? null } : null;
  // newExam is always returned when the paper names a course and semester: the uploader may also choose to add the
  // paper as a new examination when the one picked automatically is not right.
  return { target, newSubject: target ? newSubject : newExam ? null : newSubject, newExam };
}

const examNameFrom = (m: ReturnType<typeof readPaperMeta>) => `${(m.courseShort ?? m.course ?? "").replace(/^MSC$/, "M.Sc.").replace(/^BSC$/, "B.Sc.").replace(/^MA$/, "M.A.").replace(/^BA$/, "B.A.").replace(/^MCOM$/, "M.Com.").replace(/^BCOM$/, "B.Com.")}${m.branch ? ` (${m.branch})` : ""} ${m.semester ?? `Semester ${m.semesterNo}`} ${m.examType ?? "Main"} Examination${m.year ? `, ${m.year}` : ""}`.replace(/\s+/g, " ");

/**
 * Creates the examination printed on a question paper (and the course / class / subject it needs) — or reuses the
 * one that already exists for the same course, semester, year and examination type, so a second subject of the same
 * examination never makes a duplicate. Unknown optional details stay empty; the College Admin can complete them.
 */
export async function createExamFromPaper(user: SessionUser, fileId: string) {
  const f = await prisma.storedFile.findUnique({ where: { id: fileId } });
  if (!f || f.createdById !== user.id) throw notFound("Uploaded file not found");
  const collegeId = user.collegeId;
  if (!collegeId) throw forbidden("Choose a college first");
  const src = await filePages(fileId);
  const pages = await src.render(1, Math.min(src.count, 2));
  const o = await ocrPages(pages.map((p) => ({ png: p.png, textLayer: p.text })), { collegeId, kind: "QUESTION_PAPER" });
  const meta = readPaperMeta(o.pages.map((p) => p.text).join("\n"));
  if (!meta.courseShort || !meta.semesterNo) throw unprocessable("The course and semester could not be read from this paper. Choose the examination yourself.");
  const sem = meta.semesterNo, year = Math.ceil(sem / 2);
  const courseCode = meta.courseShort;
  let course = await prisma.course.findFirst({ where: { collegeId, code: { equals: courseCode, mode: "insensitive" } } });
  if (!course) course = await prisma.course.create({ data: { collegeId, code: courseCode, name: (meta.course ?? courseCode).replace(/\s*\((?:NEP|REG|PVT)[^)]*\)/gi, "").slice(0, 80), years: Number(/\((\d)\s*year\)/i.exec(meta.course ?? "")?.[1] ?? 3) } });
  const branchName = meta.branch ?? "General";
  const branchCode = `${courseCode}-${branchName.replace(/[^A-Za-z]/g, "").slice(0, 8).toUpperCase() || "GEN"}`;
  let branch = await prisma.branch.findFirst({ where: { collegeId, courseId: course.id, OR: [{ code: branchCode }, { name: { equals: branchName, mode: "insensitive" } }] } });
  if (!branch) {
    const dept = (await prisma.department.findFirst({ where: { collegeId } })) ?? (await prisma.department.create({ data: { collegeId, code: "GEN", name: "General" } }));
    branch = await prisma.branch.create({ data: { collegeId, courseId: course.id, departmentId: dept.id, code: branchCode, name: branchName } });
  }
  let klass = await prisma.classGroup.findFirst({ where: { collegeId, courseId: course.id, branchId: branch.id, semester: sem } });
  if (!klass) klass = await prisma.classGroup.create({ data: { collegeId, courseId: course.id, branchId: branch.id, year, semester: sem, name: `${course.name} (${branch.name}) — Year ${year}, Sem ${sem}`.slice(0, 120) } });
  let section = await prisma.section.findFirst({ where: { classId: klass.id }, orderBy: { name: "asc" } });
  if (!section) section = await prisma.section.create({ data: { collegeId, classId: klass.id, name: "A" } });
  const type = meta.examType ?? "Main";
  const session = meta.year ?? String(new Date().getFullYear());
  // Same college, class, semester, examination type and year → the same examination (a subject code is never the key).
  let exam = await prisma.examination.findFirst({ where: { collegeId, classId: klass.id, semester: sem, type, session, status: { not: "CLOSED" } } });
  let created = false;
  if (!exam) {
    exam = await prisma.examination.create({ data: { collegeId, name: examNameFrom(meta).slice(0, 120), type, session, courseId: course.id, branchId: branch.id, classId: klass.id, semester: sem, status: "ACTIVE" } });
    created = true;
    await audit(prisma, { user, collegeId, action: "EXAM_CREATED", entityType: "Examination", entityId: exam.id, summary: `${exam.name} — created from a question paper` });
  } else if (exam.status !== "ACTIVE") exam = await prisma.examination.update({ where: { id: exam.id }, data: { status: "ACTIVE" } });
  const sub = await addSubjectFromPaper(user, { examinationId: exam.id, code: meta.paperCode ?? null, name: meta.title ? titleCase(meta.title) : null });
  if (meta.maxMarks) {
    const pass = meta.minMarks ?? Math.ceil(meta.maxMarks * 0.36);
    await prisma.examSubject.update({ where: { id: sub.examSubjectId }, data: { maxMarks: meta.maxMarks, passMarks: pass } });
  }
  return { examId: exam.id, examSubjectId: sub.examSubjectId, sectionId: section.id, created, message: `${created ? "Created" : "Using"} ${exam.name} · ${sub.label}` };
}

const titleCase = (t: string) => (t === t.toUpperCase() && t.length > 6 ? t.toLowerCase().replace(/\b([a-z])/g, (c) => c.toUpperCase()).replace(/\b(And|Of|The|In|For)\b/g, (w) => w.toLowerCase()) : t);

/**
 * Adds a subject read from a question paper to an examination (the subject is created in the college if it does not exist yet),
 * and lets the uploader's teacher work on it. Marks, dates and deadline are copied from the examination's other subjects
 * and can be changed by the College Admin.
 */
export async function addSubjectFromPaper(user: SessionUser, i: { examinationId: string; code?: string | null; name?: string | null }) {
  const exam = await prisma.examination.findUnique({ where: { id: i.examinationId } });
  if (!exam || exam.status !== "ACTIVE") throw notFound("Examination not found");
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== exam.collegeId) throw forbidden();
  const name = i.name?.trim().replace(/\s+/g, " ").slice(0, 80) || null;
  let code = i.code?.trim().toUpperCase().replace(/\s+/g, "").slice(0, 20) || null;
  if (!code && !name) throw unprocessable("Give the subject code or name");
  let subject = code ? await prisma.subject.findFirst({ where: { collegeId: exam.collegeId, code } }) : null;
  if (!subject && name) subject = await prisma.subject.findFirst({ where: { collegeId: exam.collegeId, name: { equals: name, mode: "insensitive" } } });
  if (!subject) {
    if (!code) { const base = name!.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() || "SUB"; let n = 100 * exam.semester + 1; while (await prisma.subject.findFirst({ where: { collegeId: exam.collegeId, code: `${base}-${n}` } })) n++; code = `${base}-${n}`; }
    subject = await prisma.subject.create({ data: { collegeId: exam.collegeId, code, name: name ?? code, equivalents: [] } });
    await audit(prisma, { user, collegeId: exam.collegeId, action: "SUBJECT_CREATED", entityType: "Subject", entityId: subject.id, summary: `${subject.name} (${subject.code}) — read from a question paper` });
  }
  let es = await prisma.examSubject.findFirst({ where: { examinationId: exam.id, subjectId: subject.id } });
  if (!es) {
    const like = await prisma.examSubject.findFirst({ where: { examinationId: exam.id }, orderBy: { examDate: "desc" } });
    es = await prisma.examSubject.create({ data: { examinationId: exam.id, collegeId: exam.collegeId, subjectId: subject.id, examDate: like?.examDate ?? new Date(), maxMarks: like?.maxMarks ?? 100, passMarks: like?.passMarks ?? 33, deadline: like?.deadline ?? new Date(Date.now() + 14 * 86400_000) } });
    await audit(prisma, { user, collegeId: exam.collegeId, action: "EXAM_SUBJECT_ADDED", entityType: "Examination", entityId: exam.id, summary: `${subject.name} (${subject.code}) added to ${exam.name} — read from a question paper` });
  }
  if (user.facultyId && !(await prisma.facultySubject.findFirst({ where: { facultyId: user.facultyId, subjectId: subject.id } }))) {
    await prisma.facultySubject.create({ data: { facultyId: user.facultyId, subjectId: subject.id, classId: exam.classId } });
  }
  return { examSubjectId: es.id, label: `${subject.name} (${subject.code})`, message: `${subject.name} (${subject.code}) added to ${exam.name}` };
}
