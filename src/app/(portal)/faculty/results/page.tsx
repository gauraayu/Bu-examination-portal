import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { names } from "@/server/lookup";
import { Card, PageHeader, Status, Table } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["FACULTY"]);
  const batches = await prisma.uploadBatch.findMany({ where: { responsibleFacultyId: u.facultyId!, status: { in: ["ASSIGNED", "IN_EVALUATION", "EVALUATED"] } }, orderBy: { createdAt: "desc" } });
  const n = await names(u.collegeId);
  const rows = await Promise.all(batches.map(async (b) => {
    const copies = await prisma.answerCopy.findMany({ where: { batchId: b.id, studentId: { not: null } }, select: { id: true } });
    const evals = await prisma.evaluation.count({ where: { copyId: { in: copies.map((c) => c.id) }, kind: "ORIGINAL", status: "SUBMITTED" } });
    const published = await prisma.result.count({ where: { copyId: { in: copies.map((c) => c.id) }, status: "PUBLISHED" } });
    return { b, total: copies.length, evals, published };
  }));
  return (
    <>
      <PageHeader title="My batch results" sub="Results of answer sheets you are responsible for. You can view and download them, but marks can only be changed through re-evaluation." />
      <Card pad={false}>
        <Table head={["Batch", "Subject", "Section", "Evaluated", "Published", "Status", ""]} empty="No evaluated batches yet.">
          {rows.map(({ b, total, evals, published }) => (
            <tr key={b.id}><td className="td">{b.code}</td><td className="td">{n.subject.get(n.examSubject.get(b.examSubjectId)!.subjectId)?.name}<div className="text-xs text-ink-muted">{n.exam.get(b.examinationId)?.name}</div></td><td className="td">{n.section.get(b.sectionId)?.name}</td><td className="td num">{evals} / {total}</td><td className="td num">{published} / {total}</td><td className="td"><Status s={b.status} /></td><td className="td text-right"><Link className="link" href={`/faculty/results/${b.id}`}>View results</Link></td></tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
