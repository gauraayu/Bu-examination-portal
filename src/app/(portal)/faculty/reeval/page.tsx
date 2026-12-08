import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { names } from "@/server/lookup";
import { Card, LinkButton, PageHeader, Status, Table } from "@/components/ui";
import { fmtDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["FACULTY"]);
  const evals = await prisma.evaluation.findMany({ where: { facultyId: u.facultyId!, kind: "REEVAL", status: { not: "SUPERSEDED" } }, orderBy: { updatedAt: "desc" } });
  const copies = new Map((await prisma.answerCopy.findMany({ where: { id: { in: evals.map((e) => e.copyId) } } })).map((c) => [c.id, c]));
  const asg = new Map((await prisma.reevalAssignment.findMany({ where: { id: { in: evals.map((e) => e.reevalAssignmentId!) } } })).map((a) => [a.id, a]));
  const reqs = new Map((await prisma.reevalRequest.findMany({ where: { id: { in: [...asg.values()].map((a) => a.requestId) } } })).map((r) => [r.id, r]));
  const n = await names(u.collegeId);
  return (
    <>
      <PageHeader title="Re-evaluation" sub="Answer sheets assigned to you for re-evaluation. You see a fresh, anonymous copy without the earlier marks, annotations or remarks." />
      <Card pad={false}>
        <Table head={["Evaluation ID", "Subject", "Deadline", "Status", "Marks", ""]} empty="No re-evaluation assigned to you.">
          {evals.map((e) => { const c = copies.get(e.copyId)!; const r = reqs.get(asg.get(e.reevalAssignmentId!)!.requestId)!; return (
            <tr key={e.id}><td className="td font-medium">{c.anonymousId}</td><td className="td">{n.subject.get(n.examSubject.get(c.examSubjectId)!.subjectId)?.name}</td><td className="td">{fmtDate(r.deadline)}</td><td className="td"><Status s={e.status} /></td><td className="td num">{e.status === "SUBMITTED" ? e.totalMarks : "—"}</td><td className="td text-right"><LinkButton size="sm" href={`/evaluate/${e.id}`}>{e.status === "SUBMITTED" ? "View" : "Evaluate"}</LinkButton></td></tr>
          ); })}
        </Table>
      </Card>
    </>
  );
}
