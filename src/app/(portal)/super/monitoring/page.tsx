import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { CollegePicker, superCollege } from "@/components/admin/college-scope";
import { EvaluationAdmin } from "@/components/admin/evaluation";
import { BatchTable } from "@/components/upload/batch-table";
import { names } from "@/server/lookup";
import { Card, PageHeader, Progress, Table } from "@/components/ui";
import { fmtDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ college?: string }> }) {
  await requireUser(["SUPER_ADMIN"]);
  const cid = await superCollege((await searchParams).college);
  const n = await names(cid);
  const faculty = await prisma.faculty.findMany({ where: { collegeId: cid } });
  const ev = await prisma.evaluation.groupBy({ by: ["facultyId", "status"], where: { facultyId: { in: faculty.map((f) => f.id) } }, _count: true });
  const overdue = await prisma.examSubject.findMany({ where: { collegeId: cid, deadline: { lt: new Date() } } });
  const batches = await prisma.uploadBatch.findMany({ where: { collegeId: cid }, orderBy: { updatedAt: "desc" }, take: 30 });
  return (
    <>
      <PageHeader title="Evaluation monitoring" />
      <CollegePicker current={cid} base="/super/monitoring" />
      <div className="space-y-4">
        <Card title="Evaluator progress" pad={false}>
          <Table head={["Evaluator", "Assigned", "Submitted", "Progress"]} empty="No evaluations yet.">
            {faculty.map((f) => { const r = ev.filter((e) => e.facultyId === f.id); const tot = r.reduce((a, x) => a + x._count, 0); if (!tot) return null; const done = r.find((x) => x.status === "SUBMITTED")?._count ?? 0; return <tr key={f.id}><td className="td">{n.faculty.get(f.id)?.name}</td><td className="td num">{tot}</td><td className="td num">{done}</td><td className="td w-64"><Progress value={(done / tot) * 100} tone="green" /></td></tr>; })}
          </Table>
        </Card>
        {overdue.length > 0 && <Card title="Subjects past the evaluation deadline" pad={false}><Table head={["Subject", "Examination", "Deadline"]}>{overdue.map((e) => <tr key={e.id}><td className="td">{n.subject.get(e.subjectId)?.name}</td><td className="td">{n.exam.get(e.examinationId)?.name}</td><td className="td">{fmtDate(e.deadline)}</td></tr>)}</Table></Card>}
        <EvaluationAdmin collegeId={cid} superAdmin />
        <Card title="Recent batches" pad={false}><BatchTable batches={batches} n={n} /></Card>
      </div>
    </>
  );
}
