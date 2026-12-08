import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { signedFileUrl } from "@/lib/files/signed-url";
import { getSetting } from "@/lib/settings";
import { comparison, reevalCandidates } from "@/services/reeval";
import { Badge, Card, KV, Notice, PageHeader, Status, Table } from "@/components/ui";
import { ActionButton } from "@/components/client";
import { fmtDate, fmtDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser(["REEVAL_MANAGER", "COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const q = await prisma.reevalRequest.findUnique({ where: { id: (await params).id } });
  if (!q || (u.role !== "SUPER_ADMIN" && q.collegeId !== u.collegeId)) notFound();
  const [student, es, raisedBy, c, assignments, policy] = await Promise.all([
    prisma.student.findUniqueOrThrow({ where: { id: q.studentId } }), prisma.examSubject.findUniqueOrThrow({ where: { id: q.examSubjectId } }), prisma.user.findUnique({ where: { id: q.raisedById } }),
    comparison(q.id), prisma.reevalAssignment.findMany({ where: { requestId: q.id } }), getSetting("reevalPolicy", q.collegeId),
  ]);
  const subject = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
  const facs = new Map((await prisma.faculty.findMany({ where: { id: { in: [...assignments.map((a) => a.facultyId), ...(c.original ? [c.original.facultyId] : [])] } } })).map((f) => [f.id, f]));
  const fname = async (fid?: string) => { const f = fid ? facs.get(fid) : null; return f ? (await prisma.user.findUnique({ where: { id: f.userId } }))?.name : "—"; };
  const cands = q.status === "PENDING_ASSIGNMENT" ? await reevalCandidates(q.id) : [];
  const sign = (id?: string | null) => (id ? signedFileUrl(id, u.id, { ttl: 3600 }) : null);
  const [origPdf, revPdf, doc, maskedPdf] = await Promise.all([sign(c.original?.annotatedFileId), sign(c.reeval?.annotatedFileId), sign(q.supportingFileId), sign(c.copy.maskedFileId)]);
  const result = await prisma.result.findUnique({ where: { id: q.resultId } });
  const canManage = u.role !== "REEVAL_MANAGER";
  // Who has already handled this answer sheet — none of them may re-evaluate it.
  const batch = await prisma.uploadBatch.findUnique({ where: { id: c.copy.batchId } });
  const uploader = batch ? await prisma.user.findUnique({ where: { id: batch.uploaderUserId } }) : null;
  const ownerFac = batch ? await prisma.faculty.findUnique({ where: { id: batch.responsibleFacultyId } }) : null;
  const owner = ownerFac ? await prisma.user.findUnique({ where: { id: ownerFac.userId } }) : null;
  const ROLE: Record<string, string> = { UPLOADER: "Uploader", FACULTY: "Faculty", COLLEGE_ADMIN: "College Admin", SUPER_ADMIN: "Super Admin", REEVAL_MANAGER: "Re-Evaluation Manager" };
  const versions = await prisma.resultVersion.findMany({ where: { resultId: q.resultId }, orderBy: { version: "asc" } });
  return (
    <>
      <PageHeader title={`Re-evaluation ${q.code}`} sub={`${student.name} (${student.rollNo}) · ${subject.name}`} back={{ href: "/reeval/requests", label: "Requests" }} actions={<Status s={q.status} />} />
      <Card className="mb-4" title="Who has handled this answer sheet" sub="These people are not allowed to re-evaluate it — a third, different teacher must be assigned.">
        <KV items={[
          ["1. Uploaded by", uploader ? `${uploader.name} (${ROLE[uploader.role] ?? uploader.role})${batch ? ` · batch ${batch.code} · ${fmtDateTime(batch.createdAt)}` : ""}` : "—"],
          ["Batch owner (responsible faculty)", owner ? `${owner.name}${ownerFac ? ` (${ownerFac.employeeId})` : ""}` : "—"],
          ["2. First evaluated by", c.original ? `${await fname(c.original.facultyId)} · ${c.original.totalMarks ?? q.originalMarks} / ${es.maxMarks} marks${c.original.submittedAt ? ` · ${fmtDateTime(c.original.submittedAt)}` : ""}` : "—"],
          ["3. Re-evaluated by", assignments.length ? (await Promise.all(assignments.filter((a) => a.isActive).map(async (a) => `${await fname(a.facultyId)}${c.reeval?.status === "SUBMITTED" ? ` · ${c.reeval.totalMarks} / ${es.maxMarks} marks` : " · in progress"}`))).join(", ") || "—" : "Not assigned yet"],
        ]} />
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Request">
          <KV items={[["Student", `${student.name} — ${student.rollNo}`], ["Enrollment", student.enrollmentNo], ["Subject", `${subject.name} (${subject.code})`], ["Answer sheet", c.copy.anonymousId], ["Original marks", `${q.originalMarks} / ${es.maxMarks}`], ["Reason", q.reason], ["Raised by", `${raisedBy?.name} · ${fmtDateTime(q.createdAt)}`], ["Deadline", fmtDate(q.deadline)], ["Supporting document", doc ? <a className="link" href={await doc} target="_blank">Open</a> : "—"]]} />
        </Card>
        <Card title="Re-evaluator">
          {q.status === "PENDING_ASSIGNMENT" && !canManage ? <Notice>Waiting for the College Admin to assign a re-evaluator.</Notice> : q.status === "PENDING_ASSIGNMENT" ? (
            <>
              <p className="mb-3 text-sm text-ink-muted">The original evaluator, the batch owner, the uploader and anyone who already re-evaluated this sheet are excluded automatically. The re-evaluator gets a fresh anonymous copy without earlier marks, annotations or remarks.</p>
              <div className="mb-3 flex gap-2">
                <ActionButton action="assignReeval" payload={{ requestId: q.id }} label="Assign automatically" variant="primary" confirm="Assign to the least-loaded eligible teacher?" />
                <ActionButton action="assignReeval" payload={{ requestId: q.id }} label="Choose teacher" fields={[{ name: "facultyId", label: "Eligible teacher", type: "select", required: true, options: cands.filter((x) => x.eligible).map((x) => ({ value: x.facultyId, label: `${x.name} (${x.load} pending)` })) }]} />
                <ActionButton action="rejectReeval" payload={{ requestId: q.id }} label="Reject request" variant="danger" fields={[{ name: "reason", label: "Reason", required: true }]} />
              </div>
              <Table head={["Teacher", "Eligibility"]}>{cands.map((x) => <tr key={x.facultyId}><td className="td">{x.name}</td><td className="td">{x.eligible ? <Badge tone="green">Eligible</Badge> : <span className="text-[13px] text-ink-muted">{x.reasons.join(", ")}</span>}</td></tr>)}</Table>
            </>
          ) : (
            <KV items={await Promise.all(assignments.map(async (a) => [a.isActive ? "Assigned to" : "Earlier", `${await fname(a.facultyId)} · ${a.mode === "AUTO" ? "automatic" : "manual"} · ${fmtDateTime(a.assignedAt)}`] as [string, string]))} />
          )}
        </Card>
      </div>
      {c.reeval && q.status !== "PENDING_ASSIGNMENT" && (
        <Card className="mt-4" title="Comparison report" sub={`Original evaluator: ${await fname(c.original?.facultyId)} · Re-evaluator: ${await fname(c.reeval.facultyId)}`} actions={<>{origPdf && <a className="link text-sm" target="_blank" href={await origPdf}>Original annotated PDF</a>}{revPdf && <a className="link text-sm" target="_blank" href={await revPdf}>Re-evaluated annotated PDF</a>}{maskedPdf && <a className="link text-sm" target="_blank" href={await maskedPdf}>Masked sheet</a>}</>} pad={false}>
          <Table head={["Question", "Max", "Original", "Re-evaluation", "Change"]}>
            {c.rows.map((r) => <tr key={r.number}><td className="td">{r.number}</td><td className="td num">{r.max}</td><td className="td num">{r.original ?? "—"}</td><td className="td num">{r.revised ?? "—"}</td><td className={`td num font-medium ${r.change && r.change > 0 ? "text-ok" : r.change && r.change < 0 ? "text-bad" : ""}`}>{r.change ? (r.change > 0 ? `+${r.change}` : r.change) : "0"}</td></tr>)}
            <tr className="bg-page font-semibold"><td className="td">Total</td><td className="td num">{es.maxMarks}</td><td className="td num">{q.originalMarks}</td><td className="td num">{c.reeval.status === "SUBMITTED" ? c.reeval.totalMarks : "in progress"}</td><td className="td num">{c.reeval.status === "SUBMITTED" ? (((c.reeval.totalMarks ?? 0) - q.originalMarks) > 0 ? "+" : "") + Math.round(((c.reeval.totalMarks ?? 0) - q.originalMarks) * 100) / 100 : ""}</td></tr>
          </Table>
          {q.status === "EVALUATED" && canManage && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line p-4">
              <span className="text-sm">College policy: <b>{policy === "REVISED" ? "re-evaluated marks replace the original" : policy === "HIGHER" ? "higher of the two" : "average of the two"}</b>.</span>
              <span className="ml-auto" />
              <ActionButton action="decideReeval" payload={{ requestId: q.id }} label="Approve and update result" variant="primary" confirm="Apply the policy and update the student's result? A new result version is recorded and the marksheet updates automatically." />
            </div>
          )}
          {q.status === "DECIDED" && <div className="p-4"><Notice tone="green">Decided {fmtDateTime(q.decidedAt)}: final marks <b>{q.finalMarks}</b> ({q.policy?.toLowerCase()} policy). The result now shows version {result?.version}.</Notice></div>}
        </Card>
      )}
      {q.status === "ASSIGNED" && <div className="mt-4"><Notice>Waiting for the re-evaluator to submit.</Notice></div>}
      {q.status === "REJECTED" && <div className="mt-4"><Notice tone="error">Rejected: {q.policy}</Notice></div>}
      <Card className="mt-4" title="Result versions" pad={false}>
        <Table head={["Version", "Marks", "Reason", "When"]}>{versions.map((v) => <tr key={v.id}><td className="td">v{v.version}</td><td className="td num">{v.marks ?? "—"}</td><td className="td">{v.reason}</td><td className="td">{fmtDateTime(v.createdAt)}</td></tr>)}</Table>
      </Card>
    </>
  );
}
