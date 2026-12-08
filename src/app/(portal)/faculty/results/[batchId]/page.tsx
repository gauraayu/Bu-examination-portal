import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { signedFileUrl } from "@/lib/files/signed-url";
import { batchAccess } from "@/services/batch";
import { marksSheet } from "@/services/results";
import { Badge, Card, Notice, PageHeader, Stat, Table, btnClass } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ batchId: string }> }) {
  const u = await requireUser(["FACULTY"]);
  const b = await batchAccess(u, (await params).batchId);
  const s = await marksSheet(b.examSubjectId, b.sectionId);
  const copies = await prisma.answerCopy.findMany({ where: { batchId: b.id } });
  const inBatch = new Set(copies.map((c) => c.studentId));
  const absent = new Set((await prisma.batchAbsentee.findMany({ where: { batchId: b.id } })).map((a) => a.studentId));
  const rows = s.rows.filter((r) => inBatch.has(r.studentId) || absent.has(r.studentId));
  const evals = await prisma.evaluation.findMany({ where: { copyId: { in: copies.map((c) => c.id) }, kind: "ORIGINAL", status: "SUBMITTED" } });
  const ann = new Map(await Promise.all(evals.filter((e) => e.annotatedFileId).map(async (e) => [e.copyId, await signedFileUrl(e.annotatedFileId!, u.id, { ttl: 3600 })] as const)));
  const copyOf = new Map(copies.map((c) => [c.studentId, c.id]));
  const done = rows.filter((r) => r.marks != null);
  const open = new Set((await prisma.reevalRequest.findMany({ where: { copyId: { in: copies.map((c) => c.id) }, status: { notIn: ["DECIDED", "REJECTED"] } } })).map((q) => q.copyId));
  return (
    <>
      <PageHeader title={`${s.subject.name} · Section ${rows[0]?.section ?? ""} — ${b.code}`} sub={s.exam.name} back={{ href: "/faculty/results", label: "My batch results" }}
        actions={<>{["xlsx", "pdf"].map((f) => <a key={f} className={btnClass("secondary", "sm")} href={`/api/export?type=batch&batchId=${b.id}&format=${f}`}>Download {f === "xlsx" ? "Excel" : "PDF"}</a>)}</>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Students" value={rows.length} /><Stat label="Evaluated" value={done.length} tone="blue" /><Stat label="Published" value={rows.filter((r) => r.status === "PUBLISHED").length} tone="green" />
        <Stat label="Absent" value={rows.filter((r) => r.status === "ABSENT").length} /><Stat label="Average" value={done.length ? (done.reduce((a, r) => a + (r.marks ?? 0), 0) / done.length).toFixed(1) : "—"} hint={`out of ${s.examSubject.maxMarks}`} />
      </div>
      <div className="mb-3"><Notice>“Submitted” marks are final from the evaluator but not yet published by the college. You cannot change marks; if you think a sheet was marked wrongly, request a re-evaluation.</Notice></div>
      <Card pad={false}>
        <Table head={["Roll No", "Student", "Enrollment", ...s.questions, "Total", "Status", "Annotated sheet", "Remarks", ""]}>
          {rows.map((r) => (
            <tr key={r.studentId}>
              <td className="td">{r.rollNo}</td><td className="td">{r.name}</td><td className="td">{r.enrollmentNo}</td>
              {s.questions.map((q) => <td key={q} className="td num">{r.questionMarks[q] ?? "—"}</td>)}
              <td className="td num font-semibold">{r.status === "ABSENT" ? "AB" : r.marks ?? "Pending"}{r.revised && <Badge tone="blue" className="ml-1">revised</Badge>}</td>
              <td className="td">{r.status === "PUBLISHED" ? <Badge tone="green">Published</Badge> : r.status === "ABSENT" ? <Badge>Absent</Badge> : r.marks == null ? <Badge>Pending</Badge> : <Badge tone="amber">Submitted, not published</Badge>}</td>
              <td className="td">{copyOf.get(r.studentId) && ann.get(copyOf.get(r.studentId)!) ? <a className="link" target="_blank" href={ann.get(copyOf.get(r.studentId)!)!}>Open PDF</a> : "—"}</td>
              <td className="td max-w-xs text-[13px]">{r.remarks ?? ""}</td>
              <td className="td">{open.has(copyOf.get(r.studentId) ?? "") && <Badge tone="amber">Re-evaluation open</Badge>}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
