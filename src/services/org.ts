import "server-only";
import { z } from "zod";
import type { Role } from "@prisma/client";
import { prisma, withTx } from "@/lib/db";
import { audit, notify } from "@/lib/audit";
import { conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { hashPassword, tempPassword, passwordPolicyError } from "@/lib/auth/password";
import type { SessionUser } from "@/lib/auth/session";

/** College the user may act on (Super Admin passes one explicitly). */
export function collegeOf(user: SessionUser, requested?: string | null) {
  if (user.role === "SUPER_ADMIN") { if (!requested) throw unprocessable("Select a college"); return requested; }
  if (!user.collegeId) throw forbidden("This account is not linked to a college");
  if (requested && requested !== user.collegeId) throw forbidden("You can only work on your own college");
  return user.collegeId;
}
const isAdmin = (u: SessionUser) => u.role === "SUPER_ADMIN" || u.role === "COLLEGE_ADMIN";

// ───────── Colleges (Super Admin) ─────────

export const collegeInput = z.object({ code: z.string().trim().min(2).max(12).transform((s) => s.toUpperCase()), name: z.string().trim().min(3).max(160), address: z.string().trim().max(300).optional() });
export async function createCollege(user: SessionUser, input: z.infer<typeof collegeInput>) {
  if (user.role !== "SUPER_ADMIN") throw forbidden();
  if (await prisma.college.findUnique({ where: { code: input.code } })) throw conflict(`College code ${input.code} is already used`);
  const c = await prisma.college.create({ data: input });
  await audit(prisma, { user, collegeId: c.id, action: "COLLEGE_CREATED", entityType: "College", entityId: c.id, summary: `${c.name} (${c.code})` });
  return c;
}
export async function setCollegeActive(user: SessionUser, id: string, isActive: boolean) {
  if (user.role !== "SUPER_ADMIN") throw forbidden();
  await prisma.college.update({ where: { id }, data: { isActive } });
  await audit(prisma, { user, collegeId: id, action: isActive ? "COLLEGE_ACTIVATED" : "COLLEGE_DEACTIVATED", entityType: "College", entityId: id });
}

// ───────── Users ─────────

export const userInput = z.object({
  name: z.string().trim().min(3).max(120),
  email: z.string().trim().toLowerCase().email(),
  mobile: z.string().trim().max(20).optional(),
  role: z.enum(["COLLEGE_ADMIN", "FACULTY", "UPLOADER", "REEVAL_MANAGER"]),
  collegeId: z.string().optional(),
  // faculty fields
  employeeId: z.string().trim().max(30).optional(),
  departmentId: z.string().optional(),
  branchId: z.string().optional(),
  designation: z.string().trim().max(80).optional(),
  subjects: z.array(z.string()).optional(),
  /** Classes / sections the faculty member teaches (with the subjects above). */
  sectionIds: z.array(z.string()).optional(),
  maxCopies: z.coerce.number().int().min(0).max(5000).optional(),
  /** Set by the admin; when empty a secure password is generated. Never stored in plain text. */
  password: z.string().max(100).optional(),
  passwordMode: z.enum(["generate", "manual"]).optional(),
});

/**
 * Who may create whom: Super Admin → College Admins (and any role); College Admin → faculty,
 * uploaders and re-evaluation managers of their college; Faculty → uploaders working for them.
 */
export async function createUser(user: SessionUser, input: z.infer<typeof userInput>) {
  const allowed: Record<Role, Role[]> = { SUPER_ADMIN: ["COLLEGE_ADMIN", "FACULTY", "UPLOADER", "REEVAL_MANAGER"], COLLEGE_ADMIN: ["FACULTY", "UPLOADER", "REEVAL_MANAGER"], FACULTY: ["UPLOADER"], UPLOADER: [], REEVAL_MANAGER: [] };
  if (!allowed[user.role].includes(input.role)) throw forbidden(`You cannot create ${input.role.replace("_", " ").toLowerCase()} accounts`);
  const collegeId = user.role === "FACULTY" ? user.collegeId! : collegeOf(user, input.collegeId);
  if (await prisma.user.findUnique({ where: { email: input.email } })) throw conflict("An account with this email already exists");
  if (input.role === "FACULTY") {
    if (!input.employeeId) throw unprocessable("Employee ID is required for faculty");
    if (await prisma.faculty.findFirst({ where: { collegeId, employeeId: input.employeeId } })) throw conflict(`Employee ID ${input.employeeId} is already used in this college`);
    if (input.subjects?.length) {
      const ok = await prisma.subject.count({ where: { id: { in: input.subjects }, collegeId } });
      if (ok !== new Set(input.subjects).size) throw unprocessable("One or more selected subjects do not belong to this college");
    }
  }
  // Password: typed by the admin (checked against the password policy) or generated securely.
  const manual = input.passwordMode === "manual" || (!!input.password && input.passwordMode !== "generate");
  const password = manual ? (input.password ?? "") : tempPassword();
  if (manual) { const pe = passwordPolicyError(password); if (pe) throw unprocessable(pe); }
  const sections = input.role === "FACULTY" && input.sectionIds?.length ? await prisma.section.findMany({ where: { id: { in: input.sectionIds }, collegeId } }) : [];
  if (input.sectionIds?.length && sections.length !== new Set(input.sectionIds).size) throw unprocessable("One or more selected classes / sections do not belong to this college");
  const created = await withTx(async (tx) => {
    // A generated password must be changed at first sign-in; a password the admin chose need not be.
    const u = await tx.user.create({ data: { name: input.name, email: input.email, mobile: input.mobile, role: input.role, collegeId, passwordHash: await hashPassword(password), mustChangePassword: !manual, createdById: user.id, ownerFacultyId: input.role === "UPLOADER" ? (user.role === "FACULTY" ? user.facultyId : null) : null } });
    if (input.role === "FACULTY") {
      const fac = await tx.faculty.create({ data: { userId: u.id, collegeId, employeeId: input.employeeId!, departmentId: input.departmentId, branchId: input.branchId, designation: input.designation, ...(input.maxCopies !== undefined ? { maxCopies: input.maxCopies } : {}) } });
      const subs = [...new Set(input.subjects ?? [])];
      // One row per subject, and per subject × section when classes / sections were chosen.
      const rows = subs.flatMap((subjectId) => sections.length ? sections.map((sec) => ({ facultyId: fac.id, subjectId, classId: sec.classId, sectionId: sec.id })) : [{ facultyId: fac.id, subjectId }]);
      if (rows.length) await tx.facultySubject.createMany({ data: rows });
    }
    await audit(tx, { user, collegeId, action: "USER_CREATED", entityType: "User", entityId: u.id, summary: `${input.role} ${u.email}` });
    return u;
  });
  const [subjectRows, classRows] = await Promise.all([
    input.subjects?.length ? prisma.subject.findMany({ where: { id: { in: input.subjects } } }) : [],
    sections.length ? prisma.classGroup.findMany({ where: { id: { in: sections.map((x) => x.classId) } } }) : [],
  ]);
  return {
    user: { id: created.id, email: created.email, name: created.name, role: created.role },
    temporaryPassword: password, passwordMode: manual ? "manual" : "generated", mustChangePassword: !manual,
    subjects: subjectRows.map((x) => `${x.code} — ${x.name}`),
    classes: sections.map((sec) => `${classRows.find((c) => c.id === sec.classId)?.name ?? ""} — Section ${sec.name}`),
    message: "Account created",
  };
}

/** College Admin links an uploader to the faculty member they work for. */
export async function setUploaderOwner(user: SessionUser, uploaderId: string, facultyId: string) {
  const u = await prisma.user.findUnique({ where: { id: uploaderId } });
  const f = await prisma.faculty.findUnique({ where: { id: facultyId } });
  if (!u || u.role !== "UPLOADER" || !f || f.collegeId !== u.collegeId) throw notFound();
  collegeOf(user, u.collegeId);
  await prisma.user.update({ where: { id: uploaderId }, data: { ownerFacultyId: facultyId } });
  await audit(prisma, { user, collegeId: u.collegeId, action: "UPLOADER_OWNER_SET", entityType: "User", entityId: uploaderId, metadata: { facultyId } });
}

async function assertCanManageUser(actor: SessionUser, targetId: string) {
  const t = await prisma.user.findUnique({ where: { id: targetId } });
  if (!t) throw notFound();
  if (t.id === actor.id) throw forbidden("You cannot change your own account here");
  if (actor.role === "SUPER_ADMIN") return t;
  if (actor.role === "COLLEGE_ADMIN" && t.collegeId === actor.collegeId && t.role !== "COLLEGE_ADMIN" && t.role !== "SUPER_ADMIN") return t;
  if (actor.role === "FACULTY" && t.role === "UPLOADER" && t.ownerFacultyId === actor.facultyId) return t;
  throw forbidden();
}
export async function setUserActive(actor: SessionUser, id: string, isActive: boolean) {
  const t = await assertCanManageUser(actor, id);
  await prisma.user.update({ where: { id }, data: { isActive } });
  if (!isActive) await prisma.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  await audit(prisma, { user: actor, collegeId: t.collegeId, action: isActive ? "USER_ACTIVATED" : "USER_DEACTIVATED", entityType: "User", entityId: id, summary: t.email });
}
export async function resetUserPassword(actor: SessionUser, id: string) {
  const t = await assertCanManageUser(actor, id);
  const password = tempPassword();
  await prisma.user.update({ where: { id }, data: { passwordHash: await hashPassword(password), mustChangePassword: true } });
  await prisma.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  await audit(prisma, { user: actor, collegeId: t.collegeId, action: "USER_PASSWORD_RESET", entityType: "User", entityId: id, summary: t.email });
  return { temporaryPassword: password, user: { email: t.email }, mustChangePassword: true, message: "New password created" };
}

export async function changeOwnPassword(user: SessionUser, current: string, next: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  const { verifyPassword } = await import("@/lib/auth/password");
  if (!(await verifyPassword(current, u.passwordHash))) throw unprocessable("The current password is incorrect");
  const pe = passwordPolicyError(next);
  if (pe) throw unprocessable(pe);
  await prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(next), mustChangePassword: false } });
  await audit(prisma, { user, action: "PASSWORD_CHANGED", entityType: "User", entityId: u.id });
}

// ───────── Academic structure ─────────

const KINDS = ["department", "course", "branch", "class", "section", "subject"] as const;
export type AcademicKind = (typeof KINDS)[number];
export const academicInput = z.object({
  kind: z.enum(KINDS), collegeId: z.string().optional(),
  code: z.string().trim().max(20).optional(), name: z.string().trim().min(1).max(160),
  years: z.coerce.number().int().min(1).max(6).optional(),
  courseId: z.string().optional(), departmentId: z.string().optional(), branchId: z.string().optional(), classId: z.string().optional(),
  year: z.coerce.number().int().min(1).max(6).optional(), semester: z.coerce.number().int().min(1).max(12).optional(),
  equivalents: z.array(z.string()).optional(),
});

export async function createAcademic(user: SessionUser, i: z.infer<typeof academicInput>) {
  if (!isAdmin(user)) throw forbidden();
  const collegeId = collegeOf(user, i.collegeId);
  const need = (v: unknown, label: string) => { if (!v) throw unprocessable(`${label} is required`); return v as string; };
  let row: { id: string };
  switch (i.kind) {
    case "department": row = await prisma.department.create({ data: { collegeId, code: need(i.code, "Code").toUpperCase(), name: i.name } }); break;
    case "course": row = await prisma.course.create({ data: { collegeId, code: need(i.code, "Code").toUpperCase(), name: i.name, years: i.years ?? 3 } }); break;
    case "branch": row = await prisma.branch.create({ data: { collegeId, code: need(i.code, "Code").toUpperCase(), name: i.name, courseId: need(i.courseId, "Course"), departmentId: need(i.departmentId, "Department") } }); break;
    case "class": {
      const b = await prisma.branch.findUniqueOrThrow({ where: { id: need(i.branchId, "Branch") } });
      row = await prisma.classGroup.create({ data: { collegeId, courseId: b.courseId, branchId: b.id, year: i.year ?? 1, semester: i.semester ?? 1, name: i.name } });
      break;
    }
    case "section": row = await prisma.section.create({ data: { collegeId, classId: need(i.classId, "Class"), name: i.name.toUpperCase() } }); break;
    case "subject": row = await prisma.subject.create({ data: { collegeId, code: need(i.code, "Subject code").toUpperCase(), name: i.name, departmentId: i.departmentId, equivalents: i.equivalents ?? [] } }); break;
  }
  await audit(prisma, { user, collegeId, action: `${i.kind.toUpperCase()}_CREATED`, entityType: i.kind, entityId: row.id, summary: i.name });
  return row;
}

export async function academicTree(collegeId: string) {
  const [departments, courses, branches, classes, sections, subjects] = await Promise.all([
    prisma.department.findMany({ where: { collegeId }, orderBy: { code: "asc" } }),
    prisma.course.findMany({ where: { collegeId }, orderBy: { code: "asc" } }),
    prisma.branch.findMany({ where: { collegeId }, orderBy: { code: "asc" } }),
    prisma.classGroup.findMany({ where: { collegeId }, orderBy: [{ year: "asc" }, { semester: "asc" }] }),
    prisma.section.findMany({ where: { collegeId }, orderBy: { name: "asc" } }),
    prisma.subject.findMany({ where: { collegeId }, orderBy: { code: "asc" } }),
  ]);
  return { departments, courses, branches, classes, sections, subjects };
}

// ───────── Faculty profile & subjects ─────────

export const facultyProfileInput = z.object({
  designation: z.string().trim().max(80).optional(), departmentId: z.string().optional(), branchId: z.string().optional(),
  isAvailable: z.boolean().optional(), maxCopies: z.coerce.number().int().min(0).max(5000).optional(),
  subjects: z.array(z.union([z.string().transform((subjectId) => ({ subjectId, classId: null, sectionId: null })), z.object({ subjectId: z.string(), classId: z.string().optional().nullable(), sectionId: z.string().optional().nullable() })])).optional(),
});
export async function updateFaculty(user: SessionUser, facultyId: string, i: z.infer<typeof facultyProfileInput>) {
  const f = await prisma.faculty.findUnique({ where: { id: facultyId } });
  if (!f) throw notFound();
  const self = user.role === "FACULTY" && user.facultyId === f.id;
  if (!self) { if (!isAdmin(user)) throw forbidden("You can only change your own teaching profile"); collegeOf(user, f.collegeId); }
  if (self && i.maxCopies !== undefined) delete i.maxCopies; // capacity is set by the admin
  await withTx(async (tx) => {
    await tx.faculty.update({ where: { id: f.id }, data: { designation: i.designation, departmentId: i.departmentId, branchId: i.branchId, isAvailable: i.isAvailable, maxCopies: i.maxCopies, profileDone: self ? true : undefined } });
    if (i.subjects) {
      await tx.facultySubject.deleteMany({ where: { facultyId: f.id } });
      if (i.subjects.length) await tx.facultySubject.createMany({ data: i.subjects.map((s) => ({ facultyId: f.id, subjectId: s.subjectId, classId: s.classId ?? null, sectionId: s.sectionId ?? null })) });
    }
    await audit(tx, { user, collegeId: f.collegeId, action: "FACULTY_UPDATED", entityType: "Faculty", entityId: f.id, metadata: i });
  });
}

// ───────── Bulk imports (Excel / CSV) ─────────

async function readTable(data: Buffer, fileName: string): Promise<Record<string, string>[]> {
  let rows: string[][] = [];
  if (/\.csv$/i.test(fileName)) {
    const Papa = (await import("papaparse")).default;
    rows = Papa.parse<string[]>(data.toString("utf8").replace(/^﻿/, ""), { skipEmptyLines: true }).data.map((r) => r.map((c) => String(c).trim()));
  } else {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(data as never);
    wb.worksheets[0].eachRow({ includeEmpty: false }, (r) => rows.push((r.values as unknown[]).slice(1).map((v) => (v && typeof v === "object" && "text" in (v as object) ? String((v as { text: string }).text) : v == null ? "" : String(v)).trim())));
  }
  const [head, ...body] = rows;
  const keys = (head ?? []).map((h) => h.toLowerCase().replace(/[^a-z]/g, ""));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ""])));
}

export type ImportReport = { created: number; skipped: number; errors: { row: number; message: string }[]; passwords?: { email: string; temporaryPassword: string }[] };

/** Students: columns name, enrollmentno, rollno, class, section, subjects (codes separated by ; or ,). */
export async function importStudents(user: SessionUser, collegeIdReq: string | undefined, data: Buffer, fileName: string): Promise<ImportReport> {
  if (!isAdmin(user)) throw forbidden();
  const collegeId = collegeOf(user, collegeIdReq);
  const rows = await readTable(data, fileName);
  const tree = await academicTree(collegeId);
  const rep: ImportReport = { created: 0, skipped: 0, errors: [] };
  for (const [i, r] of rows.entries()) {
    const rowNo = i + 2;
    try {
      const cls = tree.classes.find((c) => c.name.toLowerCase() === (r.class ?? "").toLowerCase());
      if (!cls) throw new Error(`class "${r.class}" not found`);
      const sec = tree.sections.find((s) => s.classId === cls.id && s.name.toLowerCase() === (r.section ?? "").toLowerCase());
      if (!sec) throw new Error(`section "${r.section}" not found in ${cls.name}`);
      if (!r.name || !r.enrollmentno || !r.rollno) throw new Error("name, enrollment no and roll no are required");
      const codes = (r.subjects ?? r.registeredsubjects ?? "").split(/[;,]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
      const subjectIds = codes.map((code) => { const s = tree.subjects.find((x) => x.code === code); if (!s) throw new Error(`subject code ${code} not found`); return s.id; });
      r.enrollmentno = String(r.enrollmentno).trim().toUpperCase(); r.rollno = String(r.rollno).trim().toUpperCase(); r.name = String(r.name).trim().replace(/\s+/g, " ");
      if (await prisma.student.findFirst({ where: { OR: [{ enrollmentNo: r.enrollmentno }, { collegeId, rollNo: r.rollno }] } })) { rep.skipped++; rep.errors.push({ row: rowNo, message: `${r.rollno} / ${r.enrollmentno} is already in the student list — row skipped` }); continue; }
      await prisma.student.create({ data: { collegeId, name: r.name, enrollmentNo: r.enrollmentno, rollNo: r.rollno, courseId: cls.courseId, branchId: cls.branchId, classId: cls.id, sectionId: sec.id, year: cls.year, semester: cls.semester, subjectIds } });
      rep.created++;
    } catch (e) { rep.errors.push({ row: rowNo, message: (e as Error).message }); }
  }
  await audit(prisma, { user, collegeId, action: "STUDENTS_IMPORTED", entityType: "Student", summary: `${rep.created} created, ${rep.skipped} skipped, ${rep.errors.length} errors`, metadata: { fileName } });
  return rep;
}

/** Faculty: columns name, email, employeeid, department (code), branch (code), designation, subjects (codes). */
export async function importFaculty(user: SessionUser, collegeIdReq: string | undefined, data: Buffer, fileName: string): Promise<ImportReport> {
  if (!isAdmin(user)) throw forbidden();
  const collegeId = collegeOf(user, collegeIdReq);
  const rows = await readTable(data, fileName);
  const tree = await academicTree(collegeId);
  const rep: ImportReport = { created: 0, skipped: 0, errors: [], passwords: [] };
  for (const [i, r] of rows.entries()) {
    try {
      const dept = tree.departments.find((d) => d.code === (r.department ?? "").toUpperCase());
      const branch = tree.branches.find((b) => b.code === (r.branch ?? "").toUpperCase());
      // Same checks as the "Add faculty" form — a spreadsheet row never bypasses them.
      const parsed = userInput.safeParse({ name: r.name ?? "", email: r.email ?? "", role: "FACULTY", collegeId, employeeId: r.employeeid || undefined, departmentId: dept?.id, branchId: branch?.id, designation: r.designation || undefined, mobile: r.mobile || undefined });
      if (!parsed.success) throw new Error(parsed.error.issues.map((x) => `${x.path.join(".") || "row"}: ${x.message}`).join("; "));
      if (!parsed.data.employeeId) throw new Error("employee ID is required");
      if (r.department && !dept) throw new Error(`department "${r.department}" not found`);
      const codes = (r.subjects ?? "").split(/[;,]/).map((s) => s.trim().toUpperCase()).filter(Boolean);
      const unknown = codes.filter((c) => !tree.subjects.some((s) => s.code === c));
      if (unknown.length) throw new Error(`subject code ${unknown.join(", ")} not found`);
      if (await prisma.user.findUnique({ where: { email: parsed.data.email } })) { rep.skipped++; rep.errors.push({ row: i + 2, message: `${parsed.data.email} already has an account — row skipped` }); continue; }
      const res = await createUser(user, parsed.data);
      const fac = await prisma.faculty.findUniqueOrThrow({ where: { userId: res.user.id } });
      const subs = codes.map((c) => tree.subjects.find((s) => s.code === c)).filter(Boolean) as { id: string }[];
      if (subs.length) await prisma.facultySubject.createMany({ data: subs.map((s) => ({ facultyId: fac.id, subjectId: s.id })) });
      rep.created++;
      rep.passwords!.push({ email: res.user.email, temporaryPassword: res.temporaryPassword });
    } catch (e) { rep.errors.push({ row: i + 2, message: (e as Error).message }); }
  }
  return rep;
}

// ───────── Examinations ─────────

export const examInput = z.object({
  collegeId: z.string().optional(), name: z.string().trim().min(3).max(160), type: z.string().trim().min(2).max(60), session: z.string().trim().min(4).max(20),
  classId: z.string(),
  subjects: z.array(z.object({ subjectId: z.string(), examDate: z.coerce.date(), maxMarks: z.coerce.number().positive(), passMarks: z.coerce.number().min(0), deadline: z.coerce.date() })).min(1),
});
export async function createExam(user: SessionUser, i: z.infer<typeof examInput>) {
  if (!isAdmin(user)) throw forbidden();
  const collegeId = collegeOf(user, i.collegeId);
  const cls = await prisma.classGroup.findUnique({ where: { id: i.classId } });
  if (!cls || cls.collegeId !== collegeId) throw notFound("Class not found");
  for (const s of i.subjects) if (s.passMarks > s.maxMarks) throw unprocessable("Passing marks cannot exceed maximum marks");
  return withTx(async (tx) => {
    const e = await tx.examination.create({ data: { collegeId, name: i.name, type: i.type, session: i.session, courseId: cls.courseId, branchId: cls.branchId, classId: cls.id, semester: cls.semester, status: "ACTIVE" } });
    await tx.examSubject.createMany({ data: i.subjects.map((s) => ({ examinationId: e.id, collegeId, ...s })) });
    await audit(tx, { user, collegeId, action: "EXAM_CREATED", entityType: "Examination", entityId: e.id, summary: e.name });
    return e;
  });
}
export async function setExamStatus(user: SessionUser, id: string, status: "ACTIVE" | "CLOSED" | "DRAFT") {
  const e = await prisma.examination.findUnique({ where: { id } });
  if (!e) throw notFound();
  collegeOf(user, e.collegeId);
  await prisma.examination.update({ where: { id }, data: { status } });
  await audit(prisma, { user, collegeId: e.collegeId, action: "EXAM_STATUS", entityType: "Examination", entityId: id, summary: status });
}

export { notify };
