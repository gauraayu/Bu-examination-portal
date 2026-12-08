/**
 * Demonstration data for Barkatullah University, Bhopal — ALL SYNTHETIC (no real students or staff).
 * Run with `npm run db:seed` (or `npm run db:reset` to wipe and reseed).
 *
 * It runs the real pipeline (OCR → separation → verification → masking → assignment → evaluation →
 * results → re-evaluation) on generated scanned PDFs, so every screen has realistic data:
 *   • Section A, five subjects: evaluated and published → full 5-subject marksheet
 *     (Kabir absent in Physics, Vivaan absent in Mathematics and English, Arjun absent in English)
 *   • Chemistry, Section A: one answer sheet re-evaluated → revised result
 *   • Chemistry, Section B: uploaded with deliberate problems → "Verification Required"
 *   • Physics, Section B: completed and submitted → waiting for manual assignment
 *   • Mathematics, Section B: question paper uploaded → marking scheme waiting for review
 */
import { prisma, nextNumber } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";
import { storage, newKey, sha256 } from "../src/lib/files/storage";
import { pdfPageCount } from "../src/lib/pdf/render";
import { runPendingJobs } from "../src/lib/jobs";
import { processPaper, processBatch, maskBatch } from "../src/services/pipeline";
import { saveScheme, verifyAction, markCompleted, submitToAdmin, startMasking } from "../src/services/batch";
import { autoPlan, applyPlan } from "../src/services/assignment";
import { saveEvaluation } from "../src/services/evaluation";
import { verifyResults, publishResults } from "../src/services/results";
import { raiseRequest, assignReeval, decide } from "../src/services/reeval";
import type { SessionUser } from "../src/lib/auth/session";
import { bulkScanPdf, questionPaperPdf, registerPdf, registerXlsx, type SheetContext, type SheetStudent, type PaperQ, type RegisterRow } from "./demo-pdfs";
import "../src/services/evaluation";

const PASSWORD = process.env.DEMO_PASSWORD ?? "Demo@12345";
const log = (s: string) => console.log(`• ${s}`);

async function storeFile(buf: Buffer, fileName: string, mimeType: string, userId: string, collegeId: string, kind: string) {
  const key = newKey("uploads", fileName.split(".").pop());
  await (await storage()).put(key, buf, mimeType);
  return prisma.storedFile.create({ data: { collegeId, storageKey: key, fileName, mimeType, sizeBytes: buf.length, sha256: sha256(buf), pageCount: mimeType === "application/pdf" ? await pdfPageCount(buf) : null, kind, createdById: userId } });
}

const asUser = async (id: string): Promise<SessionUser> => {
  const u = await prisma.user.findUniqueOrThrow({ where: { id } });
  const f = u.role === "FACULTY" ? await prisma.faculty.findUnique({ where: { userId: u.id } }) : null;
  return { id: u.id, name: u.name, email: u.email, role: u.role, collegeId: u.collegeId, collegeName: null, facultyId: f?.id ?? u.ownerFacultyId ?? null, mustChangePassword: false };
};

// ───────── Synthetic people ─────────
const SECTION_A = ["Aarav Sharma", "Diya Patel", "Kabir Khan", "Ananya Verma", "Rohan Gupta", "Ishita Jain", "Vivaan Mishra", "Saanvi Tiwari", "Arjun Choudhary", "Meera Saxena"];
const SECTION_B = ["Aditya Rawat", "Pooja Yadav", "Nikhil Dubey", "Sneha Raghuwanshi", "Harsh Malviya", "Riya Shrivastava", "Yash Parmar", "Tanvi Agrawal"];

type SubjDef = { code: string; name: string; dept: string; paper: { title: string; note?: string; questions: PaperQ[] }[] };
const SUBJECTS: SubjDef[] = [
  { code: "CHE-301", name: "Chemistry", dept: "CHEM", paper: [
    { title: "Section A", questions: [{ n: 1, text: "Define molarity and molality.", marks: 2 }, { n: 2, text: "State Hess's law of constant heat summation.", marks: 2 }, { n: 3, text: "Explain sp3 hybridisation with an example.", marks: 4 }, { n: 4, text: "Describe the SN1 reaction mechanism.", marks: 6, orNext: true }, { n: 5, text: "Describe the SN2 reaction mechanism.", marks: 6 }] },
    { title: "Section B", questions: [{ n: 6, text: "Answer both parts.", marks: 8, parts: [{ l: "a", text: "Derive the integrated rate law for a first-order reaction.", marks: 5 }, { l: "b", text: "Calculate the half-life for k = 0.0693 per min.", marks: 3 }] }, { n: 7, text: "Explain the Born-Haber cycle for NaCl.", marks: 8 }] }] },
  { code: "PHY-301", name: "Physics", dept: "PHY", paper: [
    { title: "Section A", questions: [{ n: 1, text: "State Gauss's law.", marks: 2 }, { n: 2, text: "Define the coefficient of self-inductance.", marks: 2 }, { n: 3, text: "Explain Young's double-slit experiment.", marks: 6 }, { n: 4, text: "Derive the expression for the energy stored in a capacitor.", marks: 4 }] },
    { title: "Section B", note: "Attempt any two of Q5 to Q7", questions: [{ n: 5, text: "Explain Maxwell's equations.", marks: 8 }, { n: 6, text: "Describe the working of a transformer.", marks: 8 }, { n: 7, text: "Explain the photoelectric effect.", marks: 8 }] }] },
  { code: "MAT-301", name: "Mathematics", dept: "MATH", paper: [
    { title: "Section A", questions: [{ n: 1, text: "Define a group.", marks: 2 }, { n: 2, text: "State Rolle's theorem.", marks: 2 }, { n: 3, text: "Evaluate the integral of x e^x dx.", marks: 4 }, { n: 4, text: "Find the eigenvalues of a 2 x 2 matrix.", marks: 6 }] },
    { title: "Section B", questions: [{ n: 5, text: "Answer both parts.", marks: 8, parts: [{ l: "a", text: "Solve the differential equation dy/dx + y = x.", marks: 4 }, { l: "b", text: "Find the Laplace transform of sin at.", marks: 4 }] }, { n: 6, text: "Prove Lagrange's theorem for finite groups.", marks: 8 }] }] },
  { code: "ENG-301", name: "English", dept: "ENG", paper: [
    { title: "Section A", questions: [{ n: 1, text: "Write a short note on the sonnet form.", marks: 4 }, { n: 2, text: "Explain the theme of a prescribed essay.", marks: 6 }, { n: 3, text: "Correct the given sentences.", marks: 4 }] },
    { title: "Section B", questions: [{ n: 4, text: "Write a formal letter to the Principal.", marks: 8, orNext: true }, { n: 5, text: "Write an essay on digital India.", marks: 8 }, { n: 6, text: "Summarise the given passage.", marks: 8 }] }] },
  { code: "CSC-301", name: "Computer Science", dept: "CSE", paper: [
    { title: "Section A", questions: [{ n: 1, text: "Define a data structure.", marks: 2 }, { n: 2, text: "What is normalisation?", marks: 2 }, { n: 3, text: "Explain stack operations with an example.", marks: 6 }, { n: 4, text: "Compare TCP and UDP.", marks: 4 }] },
    { title: "Section B", questions: [{ n: 5, text: "Write an algorithm for binary search and find its complexity.", marks: 8 }, { n: 6, text: "Explain process scheduling algorithms.", marks: 8 }] }] },
];

// Faculty: [name, employee id, department, subject codes]. A small demo: three teachers who each
// teach all five subjects, so every rule (owner never evaluates, re-evaluator differs) can be shown.
const ALL = ["CHE-301", "PHY-301", "MAT-301", "ENG-301", "CSC-301"];
const FACULTY: [string, string, string, string[]][] = [
  ["Dr. Rekha Shrivastava", "BUF101", "CHEM", ALL],
  ["Dr. Sanjay Mehta", "BUF102", "PHY", ALL],
  ["Dr. Kavita Joshi", "BUF103", "MATH", ALL],
];

async function main() {
  if (await prisma.user.count()) { console.log("The database already has data. Use `npm run db:reset` to wipe it and seed again."); return; }
  const pw = await hashPassword(PASSWORD);
  const t0 = Date.now();

  // ───────── Colleges & accounts ─────────
  const c1 = await prisma.college.create({ data: { code: "BUIS", name: "BU Institute of Sciences (Demo)", address: "Hoshangabad Road, Bhopal (synthetic demo college)" } });
  const mk = (email: string, name: string, role: "SUPER_ADMIN" | "COLLEGE_ADMIN" | "FACULTY" | "UPLOADER" | "REEVAL_MANAGER", collegeId: string | null, extra: object = {}) =>
    prisma.user.create({ data: { email, name, role, collegeId, passwordHash: pw, ...extra } });
  const superAdmin = await mk("superadmin@bu.demo", "Prof. S. K. Verma (Controller of Examinations)", "SUPER_ADMIN", null);
  const admin1 = await mk("admin@bu.demo", "Dr. Anil Kumar Dixit", "COLLEGE_ADMIN", c1.id);
  const reevalMgr = await mk("reeval@bu.demo", "Dr. Ramesh Chandra Gaur", "REEVAL_MANAGER", c1.id);
  await mk("reeval2@bu.demo", "Dr. Seema Tripathi", "REEVAL_MANAGER", c1.id);
  log("College, Super Admin, College Admin and two Re-Evaluation Managers");

  // ───────── Academic structure ─────────
  const depts = new Map<string, string>();
  for (const [code, name] of [["CHEM", "Chemistry"], ["PHY", "Physics"], ["MATH", "Mathematics"], ["ENG", "English"], ["CSE", "Computer Science"]]) depts.set(code, (await prisma.department.create({ data: { collegeId: c1.id, code, name: `Department of ${name}` } })).id);
  const course = await prisma.course.create({ data: { collegeId: c1.id, code: "BSC", name: "Bachelor of Science", years: 3 } });
  const branch = await prisma.branch.create({ data: { collegeId: c1.id, courseId: course.id, departmentId: depts.get("PHY")!, code: "PCM-CS", name: "Physics, Chemistry, Mathematics with Computer Science" } });
  const cls = await prisma.classGroup.create({ data: { collegeId: c1.id, courseId: course.id, branchId: branch.id, year: 2, semester: 3, name: "B.Sc. II Year (Semester III)" } });
  const secA = await prisma.section.create({ data: { collegeId: c1.id, classId: cls.id, name: "A" } });
  const secB = await prisma.section.create({ data: { collegeId: c1.id, classId: cls.id, name: "B" } });
  const subj = new Map<string, { id: string; def: SubjDef }>();
  for (const s of SUBJECTS) subj.set(s.code, { id: (await prisma.subject.create({ data: { collegeId: c1.id, code: s.code, name: s.name, departmentId: depts.get(s.dept) } })).id, def: s });
  log("Academic structure: departments, course, branch, class, sections A and B, five subjects");

  // ───────── Faculty & uploaders ─────────
  const fac = new Map<string, { id: string; userId: string; name: string }>();
  for (const [i, [name, emp, dept, codes]] of FACULTY.entries()) {
    const u = await mk(`${emp.toLowerCase()}@bu.demo`, name, "FACULTY", c1.id);
    const f = await prisma.faculty.create({ data: { userId: u.id, collegeId: c1.id, employeeId: emp, departmentId: depts.get(dept), branchId: branch.id, designation: i % 3 === 0 ? "Professor" : i % 3 === 1 ? "Associate Professor" : "Assistant Professor", profileDone: true, maxCopies: 120 } });
    for (const code of codes) await prisma.facultySubject.create({ data: { facultyId: f.id, subjectId: subj.get(code)!.id, classId: cls.id } });
    fac.set(emp, { id: f.id, userId: u.id, name });
  }
  const up1 = await mk("uploader1@bu.demo", "Ravi Kumar (Scanning Assistant)", "UPLOADER", c1.id, { ownerFacultyId: fac.get("BUF101")!.id, createdById: fac.get("BUF101")!.userId });
  const up2 = await mk("uploader2@bu.demo", "Sunita Ahirwar (Scanning Assistant)", "UPLOADER", c1.id, { ownerFacultyId: fac.get("BUF102")!.id, createdById: fac.get("BUF102")!.userId });
  const up3 = await mk("uploader3@bu.demo", "Deepak Lodhi (Scanning Assistant)", "UPLOADER", c1.id, { ownerFacultyId: fac.get("BUF103")!.id, createdById: fac.get("BUF103")!.userId });
  log(`${FACULTY.length} faculty and 3 uploaders (each working for one faculty member)`);

  // ───────── Students ─────────
  const allSubjectIds = [...subj.values()].map((s) => s.id);
  const students: { id: string; name: string; rollNo: string; enrollmentNo: string; sectionId: string }[] = [];
  for (const [i, name] of [...SECTION_A, ...SECTION_B].entries()) {
    const n = String(i + 1).padStart(3, "0");
    const s = await prisma.student.create({ data: { collegeId: c1.id, name, rollNo: `BU2026${n}`, enrollmentNo: `BU24SC0${n}`, courseId: course.id, branchId: branch.id, classId: cls.id, sectionId: i < SECTION_A.length ? secA.id : secB.id, year: 2, semester: 3, subjectIds: allSubjectIds } });
    students.push(s);
  }
  log(`${students.length} students (Section A: ${SECTION_A.length}, Section B: ${SECTION_B.length})`);

  // ───────── Examination ─────────
  const exam = await prisma.examination.create({ data: { collegeId: c1.id, name: "B.Sc. Semester III Examination, November 2026", type: "End Semester (Main)", session: "2026-27", courseId: course.id, branchId: branch.id, classId: cls.id, semester: 3, status: "ACTIVE" } });
  const es = new Map<string, string>();
  for (const [i, s] of SUBJECTS.entries()) es.set(s.code, (await prisma.examSubject.create({ data: { examinationId: exam.id, collegeId: c1.id, subjectId: subj.get(s.code)!.id, examDate: new Date(Date.UTC(2026, 10, 10 + i * 2)), maxMarks: 30, passMarks: 12, deadline: new Date(Date.UTC(2026, 11, 20)) } })).id);
  log("Examinations created");

  const ctxFor = (code: string): SheetContext => ({ university: "Barkatullah University, Bhopal", college: c1.name.replace(" (Demo)", ""), collegeCode: c1.code, examination: exam.name, subject: subj.get(code)!.def.name, subjectCode: code, examDate: `${10 + SUBJECTS.findIndex((s) => s.code === code) * 2}-11-2026`, session: "2026-27", course: "B.Sc.", branch: "PCM-CS", semester: "III" });
  const adminU = await asUser(admin1.id);

  // ───────── Question papers ─────────
  const papers = new Map<string, string>();
  for (const s of SUBJECTS) {
    const pdf = await questionPaperPdf(ctxFor(s.code), 30, s.paper);
    const f = await storeFile(pdf, `${s.code}-question-paper.pdf`, "application/pdf", admin1.id, c1.id, "QUESTION_PAPER");
    const p = await prisma.questionPaper.create({ data: { collegeId: c1.id, examSubjectId: es.get(s.code)!, fileId: f.id, uploadedById: admin1.id } });
    await processPaper(p.id);
    if (s.code !== "MAT-301") {
      const qs = await prisma.schemeQuestion.findMany({ where: { paperId: p.id }, orderBy: { orderIndex: "asc" } });
      const r = await saveScheme(adminU, p.id, { maxMarks: 30, questions: qs.map((q) => ({ key: q.id, parentKey: q.parentId, number: q.number, text: q.text, maxMarks: q.maxMarks, section: q.section, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })) }, true);
      if (r.problems.length) throw new Error(`${s.code} scheme: ${r.problems.join(" ")}`);
    }
    papers.set(s.code, p.id);
  }
  // Mathematics also gets an approved paper so Section A can be evaluated; the reviewed copy above stays "needs review" for demonstration.
  {
    const s = SUBJECTS.find((x) => x.code === "MAT-301")!;
    const pdf = await questionPaperPdf(ctxFor(s.code), 30, s.paper);
    const f = await storeFile(pdf, "MAT-301-question-paper-final.pdf", "application/pdf", admin1.id, c1.id, "QUESTION_PAPER");
    const p = await prisma.questionPaper.create({ data: { collegeId: c1.id, examSubjectId: es.get(s.code)!, fileId: f.id, uploadedById: admin1.id } });
    await processPaper(p.id);
    const qs = await prisma.schemeQuestion.findMany({ where: { paperId: p.id }, orderBy: { orderIndex: "asc" } });
    await saveScheme(adminU, p.id, { maxMarks: 30, questions: qs.map((q) => ({ key: q.id, parentKey: q.parentId, number: q.number, text: q.text, maxMarks: q.maxMarks, section: q.section, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })) }, true);
    papers.set("MAT-301-final", p.id);
  }
  log("Question papers read with OCR and marking schemes approved (one left for review)");

  // ───────── Batches ─────────
  const copyNo = (code: string, i: number) => String(10000 + SUBJECTS.findIndex((s) => s.code === code) * 1000 + i + 1);
  const studentSheet = (s: (typeof students)[number], code: string, idx: number): SheetStudent => ({ name: s.name, rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, copyNo: copyNo(code, idx), answerPages: 2 + (idx % 2) });
  const regRows = (list: typeof students, code: string, absent: Set<string> = new Set()): RegisterRow[] => list.map((s) => ({ rollNo: s.rollNo, enrollmentNo: s.enrollmentNo, name: s.name, copyNo: absent.has(s.rollNo) ? null : copyNo(code, students.indexOf(s)), attendance: absent.has(s.rollNo) ? "Absent" : "Present" }));

  async function makeBatch(code: string, section: typeof secA, owner: string, uploaderId: string, sheets: SheetStudent[], register: RegisterRow[], registerAs: "xlsx" | "pdf") {
    const b = await prisma.uploadBatch.create({ data: { code: `BU-B${String(await nextCode()).padStart(5, "0")}`, collegeId: c1.id, examinationId: exam.id, examSubjectId: es.get(code)!, sectionId: section.id, responsibleFacultyId: fac.get(owner)!.id, uploaderUserId: uploaderId, questionPaperId: papers.get(code === "MAT-301" ? "MAT-301-final" : code)!, status: "DRAFT" } });
    const scan = await bulkScanPdf(ctxFor(code), sheets);
    const sf = await storeFile(scan, `${code}-section-${section.name}-bulk-scan.pdf`, "application/pdf", uploaderId, c1.id, "SCAN");
    await prisma.batchFile.create({ data: { batchId: b.id, fileId: sf.id, kind: "SCAN", pageCount: sf.pageCount ?? 0 } });
    const reg = registerAs === "xlsx" ? await registerXlsx(register) : await registerPdf(ctxFor(code), section.name, register);
    const rf = await storeFile(reg, `${code}-section-${section.name}-copy-register.${registerAs}`, registerAs === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/pdf", uploaderId, c1.id, "MAPPING");
    await prisma.batchFile.create({ data: { batchId: b.id, fileId: rf.id, kind: "MAPPING", pageCount: rf.pageCount ?? 1 } });
    await prisma.uploadBatch.update({ where: { id: b.id }, data: { status: "PROCESSING" } });
    await processBatch(b.id, async () => undefined);
    return b;
  }
  const nextCode = () => nextNumber(prisma, "BATCH");

  const owners: Record<string, string> = { "CHE-301": "BUF101", "PHY-301": "BUF102", "MAT-301": "BUF103", "ENG-301": "BUF101", "CSC-301": "BUF102" };
  const uploaderOf: Record<string, string> = { BUF101: up1.id, BUF102: up2.id, BUF103: up3.id };
  const uploaderFor = (code: string) => uploaderOf[owners[code]];
  const listA = students.filter((s) => s.sectionId === secA.id), listB = students.filter((s) => s.sectionId === secB.id);
  const secABatches: string[] = [];
  // A few Section A students missed one or two papers: no answer sheet in the scan, "Absent" in the register.
  const ABSENT_A: Record<string, string[]> = {
    "PHY-301": [listA[2].rollNo],                 // Kabir Khan — absent in Physics
    "MAT-301": [listA[6].rollNo],                 // Vivaan Mishra — absent in Mathematics …
    "ENG-301": [listA[6].rollNo, listA[8].rollNo], // … and English; Arjun Choudhary — absent in English
  };
  for (const s of SUBJECTS) {
    const abs = new Set(ABSENT_A[s.code] ?? []);
    const b = await makeBatch(s.code, secA, owners[s.code], uploaderFor(s.code), listA.filter((st) => !abs.has(st.rollNo)).map((st) => studentSheet(st, s.code, students.indexOf(st))), regRows(listA, s.code, abs), "xlsx");
    const open = await prisma.verificationIssue.findMany({ where: { batchId: b.id, status: "OPEN" } });
    // Section A scans are clean, but handwriting can still produce low-confidence readings: confirm them like an uploader would.
    const u = await asUser(b.uploaderUserId);
    for (const is of open) await verifyAction(u, b.id, { action: "confirm", issueId: is.id, note: "Checked against the cover page" });
    await startMasking(u, b.id);
    await maskBatch(b.id, u.id, async () => undefined);
    await prisma.job.deleteMany({ where: { batchId: b.id, type: "MASK_BATCH" } });
    await markCompleted(u, b.id);
    await submitToAdmin(u, b.id);
    secABatches.push(b.id);
    log(`${s.name}, Section A: processed, verified, masked, completed and submitted (${b.code})${abs.size ? ` — ${abs.size} absent` : ""}`);
  }

  // Chemistry Section B — deliberate problems for the Verification Required tab.
  const chemB = listB.map((s) => studentSheet(s, "CHE-301", students.indexOf(s)));
  chemB[0].writtenName = "Ankit Verma";                             // name read differently from the record
  chemB[1].writtenRoll = null; chemB[1].writtenEnrol = null; chemB[1].writtenName = "Puja Yadav"; // roll number not readable, name spelled differently
  chemB[2].writtenCopyNo = "10925";                                  // copy number disagrees with the register
  chemB[3].weakCover = true; chemB[3].answerPages = 2;               // cover without particulars → possible new sheet
  chemB[4].skipPageLabel = 3; chemB[4].answerPages = 3;              // an answer page missing in the scan
  const absentB = new Set([listB[7].rollNo]);
  const chemBSheets = chemB.filter((_, i) => i !== 7 && i !== 6);    // Tanvi absent (register); Yash's sheet missing from the scan
  const chemBatch = await makeBatch("CHE-301", secB, "BUF101", up1.id, chemBSheets, regRows(listB, "CHE-301", absentB), "pdf");
  log(`Chemistry, Section B: processed with ${await prisma.verificationIssue.count({ where: { batchId: chemBatch.id, status: "OPEN" } })} verification requests waiting for the uploader (${chemBatch.code})`);

  // Physics Section B — completed and submitted, waiting for manual assignment.
  {
    const b = await makeBatch("PHY-301", secB, "BUF102", up2.id, listB.map((s) => studentSheet(s, "PHY-301", students.indexOf(s))), regRows(listB, "PHY-301"), "xlsx");
    const u = await asUser(up2.id);
    for (const is of await prisma.verificationIssue.findMany({ where: { batchId: b.id, status: "OPEN" } })) await verifyAction(u, b.id, { action: "confirm", issueId: is.id });
    await startMasking(u, b.id); await maskBatch(b.id, u.id, async () => undefined); await prisma.job.deleteMany({ where: { batchId: b.id, type: "MASK_BATCH" } });
    await markCompleted(u, b.id); await submitToAdmin(u, b.id);
    log(`Physics, Section B: submitted, waiting for manual assignment (${b.code})`);
  }

  // ───────── Automatic shuffle for Section A ─────────
  const plan = (await autoPlan(adminU, c1.id, exam.id)).filter((r) => secABatches.includes(r.batchId));
  const unplanned = plan.filter((r) => !r.facultyId);
  if (unplanned.length) throw new Error("Auto plan failed: " + unplanned.map((r) => r.reason).join("; "));
  // keep one Chemistry teacher free of the original evaluation so re-evaluation has eligible teachers
  await applyPlan(adminU, plan.map((r) => ({ batchId: r.batchId, facultyId: r.facultyId! })));
  log("Section A batches assigned by automatic shuffle (whole batches, never to the owner or uploader)");

  // ───────── Evaluation ─────────
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const bId of secABatches) {
    const a = await prisma.batchAssignment.findFirstOrThrow({ where: { batchId: bId, isActive: true } });
    const ev = await prisma.evaluation.findMany({ where: { batchAssignmentId: a.id } });
    const evaluator = await asUser((await prisma.faculty.findUniqueOrThrow({ where: { id: a.facultyId } })).userId);
    const batch = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: bId } });
    const qs = await prisma.schemeQuestion.findMany({ where: { paperId: batch.questionPaperId! }, orderBy: { orderIndex: "asc" } });
    const leaves = qs.filter((q) => !qs.some((k) => k.parentId === q.id));
    for (const e of ev) {
      const ability = 0.3 + rnd() * 0.65;
      const groupsUsed = new Map<string, number>();
      const marks = leaves.flatMap((q) => {
        const top = q.parentId ? qs.find((x) => x.id === q.parentId)! : q;
        if (top.choiceGroup) { const n = groupsUsed.get(top.choiceGroup) ?? 0; if (!q.parentId) { if (n >= (top.choiceCount ?? 1)) return []; groupsUsed.set(top.choiceGroup, n + 1); } }
        const m = Math.round(q.maxMarks * Math.min(1, ability + (rnd() - 0.5) * 0.3) * 2) / 2;
        return [{ questionId: q.id, marks: Math.max(0, m), notAttempted: false }];
      });
      const annotations = [
        { clientId: `t1-${e.id}`, page: 2, type: "tick" as const, data: { x: 0.82, y: 0.12, size: 0.04 } },
        { clientId: `t2-${e.id}`, page: 2, type: (ability > 0.55 ? "tick" : "cross") as "tick" | "cross", data: { x: 0.82, y: 0.22, size: 0.04 } },
        { clientId: `u1-${e.id}`, page: 2, type: "underline" as const, data: { x1: 0.15, y1: 0.142, x2: 0.6, y2: 0.142 } },
        { clientId: `c1-${e.id}`, page: 2, type: "comment" as const, data: { x: 0.5, y: 0.3, text: ability > 0.6 ? "Well explained" : "Incomplete derivation" } },
      ];
      await saveEvaluation(evaluator, e.id, { marks, annotations, overallRemarks: ability > 0.6 ? "Good attempt overall." : "Needs more detail in long answers.", submit: true });
    }
  }
  log("All Section A answer sheets evaluated (question-wise marks, annotations, remarks)");

  // ───────── Results ─────────
  await verifyResults(adminU, { examinationId: exam.id, sectionId: secA.id });
  await publishResults(adminU, { examinationId: exam.id, sectionId: secA.id });
  log("Section A results verified and published");

  // ───────── Re-evaluation ─────────
  const mgr = adminU; // only the College Admin raises, assigns and decides re-evaluation
  const target = await prisma.result.findFirstOrThrow({ where: { examSubjectId: es.get("CHE-301")!, studentId: listA[3].id } });
  const req = await raiseRequest(mgr, { resultId: target.id, reason: "Student reports that Question 6(b) was answered on an additional page and may not have been marked." });
  await assignReeval(mgr, req.id, null);
  const ra = await prisma.reevalAssignment.findFirstOrThrow({ where: { requestId: req.id } });
  const rev = await prisma.evaluation.findFirstOrThrow({ where: { reevalAssignmentId: ra.id } });
  const reU = await asUser((await prisma.faculty.findUniqueOrThrow({ where: { id: ra.facultyId } })).userId);
  const orig = await prisma.questionMark.findMany({ where: { evaluationId: target.evaluationId! } });
  const chemQs = await prisma.schemeQuestion.findMany({ where: { id: { in: orig.map((o) => o.questionId) } } });
  await saveEvaluation(reU, rev.id, { marks: orig.map((o) => { const q = chemQs.find((x) => x.id === o.questionId)!; return { questionId: o.questionId, marks: q.number === "Q6(b)" || q.number === "Q7" ? q.maxMarks : o.marks, notAttempted: o.notAttempted }; }), annotations: [{ clientId: "r1", page: 3, type: "tick", data: { x: 0.8, y: 0.2, size: 0.04 } }], overallRemarks: "Additional page checked; Q6(b) and Q7 fully correct.", submit: true });
  await decide(mgr, req.id);
  const req2 = await raiseRequest(mgr, { resultId: (await prisma.result.findFirstOrThrow({ where: { examSubjectId: es.get("CHE-301")!, studentId: listA[1].id } })).id, reason: "Totalling error suspected by the student." });
  log(`Re-evaluation ${req.code} completed and the revised result applied; ${req2.code} waiting for assignment`);

  // ───────── Mathematics Section B: paper waiting for review (already created above) ─────────
  const n = await runPendingJobs(500);
  log(`${n} background jobs finished (annotated PDFs)`);

  console.log(`\nDemo data ready in ${Math.round((Date.now() - t0) / 1000)} s. Sign in with any account below — password: ${PASSWORD}`);
  console.table([
    ["Super Admin", "superadmin@bu.demo"], ["College Admin", "admin@bu.demo"],
    ["Faculty (Chemistry & English batches)", "buf101@bu.demo"], ["Faculty (Physics & Computer Science batches)", "buf102@bu.demo"], ["Faculty (Mathematics batches)", "buf103@bu.demo"],
    ["Uploader for Dr. Rekha Shrivastava", "uploader1@bu.demo"], ["Uploader for Dr. Sanjay Mehta", "uploader2@bu.demo"], ["Uploader for Dr. Kavita Joshi", "uploader3@bu.demo"],
    ["Re-Evaluation Manager", "reeval@bu.demo"], ["Re-Evaluation Manager", "reeval2@bu.demo"],
  ].map(([role, email]) => ({ role, email })));
  void superAdmin;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
