import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { names } from "@/server/lookup";
import { Card, Empty, LinkButton, PageHeader, Progress, Status } from "@/components/ui";
import { fmtDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["FACULTY"]);
  const as = await prisma.batchAssignment.findMany({ where: { facultyId: u.facultyId!, isActive: true }, orderBy: { assignedAt: "desc" } });
  const n = await names(u.collegeId);
  const batches = new Map((await prisma.uploadBatch.findMany({ where: { id: { in: as.map((a) => a.batchId) } } })).map((b) => [b.id, b]));
  const evals = await prisma.evaluation.findMany({ where: { batchAssignmentId: { in: as.map((a) => a.id) } } });
  const copies = new Map((await prisma.answerCopy.findMany({ where: { id: { in: evals.map((e) => e.copyId) } }, select: { id: true, anonymousId: true, pageCount: true } })).map((c) => [c.id, c]));
  return (
    <>
      <PageHeader title="Assigned copies" sub="Answer sheets are anonymous: you see only the evaluation ID, never the student's identity." />
      {!as.length && <Empty title="Nothing assigned right now">When the college administrator assigns a batch to you, it appears here.</Empty>}
      <div className="space-y-4">
        {as.map((a) => {
          const b = batches.get(a.batchId)!; const es = n.examSubject.get(b.examSubjectId)!;
          const list = evals.filter((e) => e.batchAssignmentId === a.id).sort((x, y) => (copies.get(x.copyId)?.anonymousId ?? "").localeCompare(copies.get(y.copyId)?.anonymousId ?? ""));
          const done = list.filter((e) => e.status === "SUBMITTED").length;
          const next = list.find((e) => e.status !== "SUBMITTED") ?? list[0];
          return (
            <Card key={a.id} title={`${n.subject.get(es.subjectId)?.name} — ${list.length} answer sheets`} sub={`${n.exam.get(b.examinationId)?.name} · assigned ${fmtDate(a.assignedAt)} · evaluation deadline ${fmtDate(es.deadline)}`} actions={next && <LinkButton href={`/evaluate/${next.id}`}>{done === 0 ? "Start evaluating" : done === list.length ? "Review" : "Continue evaluating"}</LinkButton>}>
              <Progress value={(done / Math.max(1, list.length)) * 100} tone="green" />
              <p className="mt-1 text-xs text-ink-muted">{done} of {list.length} submitted</p>
              <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(165px,1fr))] gap-2">
                {list.map((e) => <a key={e.id} href={`/evaluate/${e.id}`} className="min-w-0 rounded border border-line px-2.5 py-1.5 text-[13px] hover:border-navy-600"><div className="num truncate font-medium">{copies.get(e.copyId)?.anonymousId}</div><div className="mt-0.5 flex items-center justify-between gap-2"><Status s={e.status} />{e.totalMarks != null && <span className="num text-xs">{e.totalMarks}</span>}</div></a>)}
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}
