import { prisma } from "@/lib/db";
import { names } from "@/server/lookup";
import { AssignBoard } from "./assign";
import { Badge, Card, Progress, Table } from "../ui";
import { ActionButton } from "../client";
import { fmtDate } from "@/lib/utils";

export async function EvaluationAdmin({ collegeId, superAdmin }: { collegeId: string; superAdmin?: boolean }) {
  const n = await names(collegeId);
  const waiting = await prisma.uploadBatch.findMany({ where: { collegeId, status: "SUBMITTED" }, orderBy: { submittedAt: "asc" } });
  const counts = new Map((await prisma.answerCopy.groupBy({ by: ["batchId"], where: { batchId: { in: waiting.map((b) => b.id) }, studentId: { not: null } }, _count: true })).map((c) => [c.batchId, c._count]));
  const active = await prisma.batchAssignment.findMany({ where: { isActive: true, batchId: { in: (await prisma.uploadBatch.findMany({ where: { collegeId }, select: { id: true } })).map((b) => b.id) } }, orderBy: { assignedAt: "desc" } });
  const evs = await prisma.evaluation.groupBy({ by: ["batchAssignmentId", "status"], where: { batchAssignmentId: { in: active.map((a) => a.id) } }, _count: true });
  const batches = new Map((await prisma.uploadBatch.findMany({ where: { id: { in: active.map((a) => a.batchId) } } })).map((b) => [b.id, b]));
  const subj = (esId: string) => n.subject.get(n.examSubject.get(esId)!.subjectId)?.name ?? "";
  return (
    <div className="space-y-4">
      <AssignBoard collegeId={superAdmin ? collegeId : undefined} batches={waiting.map((b) => ({ id: b.id, code: b.code, subject: subj(b.examSubjectId), section: n.section.get(b.sectionId)?.name ?? "", owner: n.faculty.get(b.responsibleFacultyId)?.name ?? "", uploader: n.user.get(b.uploaderUserId)?.name ?? "", copies: counts.get(b.id) ?? 0, exam: n.exam.get(b.examinationId)?.name ?? "" }))} />
      <Card title="Assigned batches" sub="An assignment can be withdrawn only before any answer sheet is opened. Started evaluations are never moved automatically." pad={false}>
        <Table head={["Batch", "Subject", "Section", "Evaluator", "Mode", "Assigned", "Progress", ""]} empty="No active assignments.">
          {active.map((a) => {
            const b = batches.get(a.batchId)!; const rows = evs.filter((e) => e.batchAssignmentId === a.id);
            const total = rows.reduce((s, r) => s + r._count, 0); const done = rows.find((r) => r.status === "SUBMITTED")?._count ?? 0; const started = rows.filter((r) => r.status !== "NOT_STARTED").reduce((s, r) => s + r._count, 0);
            return (
              <tr key={a.id}><td className="td">{b.code}</td><td className="td">{subj(b.examSubjectId)}</td><td className="td">{n.section.get(b.sectionId)?.name}</td><td className="td">{n.faculty.get(a.facultyId)?.name}</td><td className="td"><Badge tone={a.mode === "AUTO" ? "blue" : "grey"}>{a.mode === "AUTO" ? "Automatic" : "Manual"}</Badge></td><td className="td">{fmtDate(a.assignedAt)}</td>
                <td className="td w-48"><Progress value={(done / Math.max(1, total)) * 100} tone="green" /><div className="mt-0.5 text-xs text-ink-muted">{done}/{total} submitted</div></td>
                <td className="td text-right">{started === 0 && <ActionButton action="revokeAssignment" payload={{ assignmentId: a.id }} label="Withdraw" variant="danger" fields={[{ name: "reason", label: "Reason", required: true }]} />}</td></tr>
            );
          })}
        </Table>
      </Card>
    </div>
  );
}
