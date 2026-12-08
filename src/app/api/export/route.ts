import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { route } from "@/lib/api";
import { forbidden, notFound } from "@/lib/errors";
import { toCsv, toPdf, toXlsx, type Table } from "@/lib/export";
import { marksSheet, consolidated } from "@/services/results";
import { batchAccess } from "@/services/batch";

export const runtime = "nodejs";
const fmt = (v: number | null | undefined) => (v == null ? null : v);

/** Downloads: subject marks sheet, consolidated marksheet, or a batch owner's results. ?format=xlsx|csv|pdf */
export const GET = route({}, async ({ req, user }) => {
  const q = new URL(req.url).searchParams;
  const format = q.get("format") ?? "xlsx";
  let t: Table;
  const checkCollege = (collegeId: string) => { if (user.role !== "SUPER_ADMIN" && user.collegeId !== collegeId) throw forbidden(); };

  if (q.get("type") === "marks") {
    const s = await marksSheet(q.get("examSubjectId")!, q.get("sectionId"));
    checkCollege(s.exam.collegeId);
    if (!["SUPER_ADMIN", "COLLEGE_ADMIN", "REEVAL_MANAGER"].includes(user.role)) throw forbidden();
    t = { title: `Marks sheet — ${s.subject.name} (${s.subject.code})`, subtitle: `${s.exam.name} · Maximum ${s.examSubject.maxMarks}, pass ${s.examSubject.passMarks}`, head: ["Roll No", "Enrollment No", "Student", "Section", ...s.questions, "Total", "Result", "Status"], rows: s.rows.map((r) => [r.rollNo, r.enrollmentNo, r.name, r.section, ...s.questions.map((n) => { const v = r.questionMarks[n]; return v === "NA" ? "NA" : fmt(v as number | null); }), r.status === "ABSENT" ? "AB" : r.marks == null ? "Pending" : r.marks, r.status === "ABSENT" ? "Absent" : r.isPass == null ? "Pending" : r.isPass ? "Pass" : "Fail", r.status + (r.revised ? " (revised)" : "")]), footer: "Pending means the answer sheet is not evaluated yet; it is not counted as zero." };
  } else if (q.get("type") === "consolidated") {
    const c = await consolidated(q.get("examinationId")!, q.get("sectionId"), user.role === "FACULTY");
    checkCollege(c.exam.collegeId);
    if (!["SUPER_ADMIN", "COLLEGE_ADMIN", "REEVAL_MANAGER"].includes(user.role)) throw forbidden();
    t = { title: `Consolidated marksheet — ${c.exam.name}`, subtitle: `Overall pass: every subject passed and at least ${c.passPct}%`, head: ["Roll No", "Enrollment No", "Student", "Section", ...c.cols.map((x) => `${x.name} (${x.maxMarks})`), "Total", "%", "Result"], rows: c.rows.map((r) => [r.rollNo, r.enrollmentNo, r.name, r.section, ...r.subjects.map((s) => (s.status === "ABSENT" ? "AB" : s.status === "PENDING" ? "Pending" : s.status === "NOT_REGISTERED" ? "—" : `${s.marks}${s.isPass ? "" : " F"}${s.revised ? " R" : ""}`)), r.total == null ? "Pending" : `${r.total}/${r.max}`, r.percentage ?? "", r.result]), footer: "AB = absent, F = failed in subject, R = revised after re-evaluation. Pending subjects are not counted as zero." };
  } else if (q.get("type") === "batch") {
    const b = await batchAccess(user, q.get("batchId")!);
    const s = await marksSheet(b.examSubjectId, b.sectionId);
    const copies = await prisma.answerCopy.findMany({ where: { batchId: b.id } });
    const inBatch = new Set(copies.map((c) => c.studentId));
    const abs = new Set((await prisma.batchAbsentee.findMany({ where: { batchId: b.id } })).map((a) => a.studentId));
    t = { title: `Batch ${b.code} results — ${s.subject.name}`, subtitle: s.exam.name, head: ["Roll No", "Enrollment No", "Student", ...s.questions, "Total", "Status", "Remarks"], rows: s.rows.filter((r) => inBatch.has(r.studentId) || abs.has(r.studentId)).map((r) => [r.rollNo, r.enrollmentNo, r.name, ...s.questions.map((n) => { const v = r.questionMarks[n]; return v === "NA" ? "NA" : fmt(v as number | null); }), r.status === "ABSENT" ? "AB" : r.marks ?? "Pending", r.status === "PUBLISHED" ? "Published" : r.status === "ABSENT" ? "Absent" : r.marks == null ? "Pending" : "Submitted (not published)", r.remarks ?? ""]) };
  } else throw notFound();

  const name = t.title.replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").slice(0, 80);
  const [buf, type, ext] = format === "csv" ? [toCsv(t), "text/csv; charset=utf-8", "csv"] : format === "pdf" ? [await toPdf(t), "application/pdf", "pdf"] : [await toXlsx(t), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"];
  return new NextResponse(new Uint8Array(buf), { headers: { "content-type": type, "content-disposition": `attachment; filename="${name}.${ext}"`, "cache-control": "no-store" } });
});
