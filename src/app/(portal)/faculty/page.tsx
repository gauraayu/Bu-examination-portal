import Link from "next/link";
import { ClipboardCheck, RefreshCw, FolderUp, Gauge } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { LinkButton, Progress, Status, Table } from "@/components/ui";
import { DashHeader, Kpi, KpiRow, Panel, Ring, Tasks, type Task } from "@/components/dash";
import { names } from "@/server/lookup";
import { fmtDate, pct } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function FacultyHome() {
  const u = await requireUser(["FACULTY"]);
  const fid = u.facultyId!;
  const [fac, evals, myBatches, reevals, assignments, subjects, n] = await Promise.all([
    prisma.faculty.findUniqueOrThrow({ where: { id: fid } }),
    prisma.evaluation.findMany({ where: { facultyId: fid, kind: "ORIGINAL", status: { not: "SUPERSEDED" } } }),
    prisma.uploadBatch.findMany({ where: { responsibleFacultyId: fid }, orderBy: { updatedAt: "desc" } }),
    prisma.evaluation.findMany({ where: { facultyId: fid, kind: "REEVAL" } }),
    prisma.batchAssignment.findMany({ where: { facultyId: fid, isActive: true }, orderBy: { assignedAt: "desc" } }),
    prisma.facultySubject.findMany({ where: { facultyId: fid } }),
    names(u.collegeId),
  ]);
  const done = evals.filter((e) => e.status === "SUBMITTED").length;
  const pending = evals.length - done;
  const rePending = reevals.filter((e) => e.status !== "SUBMITTED");
  const next = evals.find((e) => e.status === "DRAFT") ?? evals.find((e) => e.status === "NOT_STARTED");
  const batchMap = new Map((await prisma.uploadBatch.findMany({ where: { id: { in: assignments.map((a) => a.batchId) } } })).map((b) => [b.id, b]));
  const deadlines = assignments.map((a) => n.examSubject.get(batchMap.get(a.batchId)!.examSubjectId)!.deadline).sort((a, b) => a.getTime() - b.getTime());
  const verify = myBatches.filter((b) => b.status === "VERIFICATION");
  const evaluated = myBatches.filter((b) => b.status === "EVALUATED");

  const tasks: Task[] = [];
  if (next) tasks.push({ tone: "urgent", title: `${pending} answer sheet${pending > 1 ? "s" : ""} to evaluate`, detail: deadlines[0] ? `Earliest deadline ${fmtDate(deadlines[0])}` : undefined, href: `/evaluate/${next.id}`, cta: next.status === "DRAFT" ? "Continue" : "Start" });
  if (rePending.length) tasks.push({ tone: "warn", title: `${rePending.length} re-evaluation${rePending.length > 1 ? "s" : ""} assigned to you`, href: `/evaluate/${rePending[0].id}`, cta: "Open" });
  for (const b of verify) tasks.push({ tone: "warn", title: `${b.code}: OCR verification needed`, detail: `${n.subject.get(n.examSubject.get(b.examSubjectId)!.subjectId)?.name}, Section ${n.section.get(b.sectionId)?.name}`, href: `/upload/${b.id}?step=6`, cta: "Verify" });
  if (!fac.profileDone || !subjects.length) tasks.push({ tone: "info", title: "Complete your teaching profile", detail: "Subjects you teach and availability decide which batches you can be assigned.", href: "/faculty/profile", cta: "Update" });
  if (evaluated.length) tasks.push({ tone: "done", title: `${evaluated.length} of your batches have been evaluated`, href: "/faculty/results", cta: "Results" });

  return (
    <>
      <DashHeader title={`Welcome, ${u.name}`} sub={`${fac.designation ?? "Faculty"} · ${u.collegeName ?? ""}`}
        meta={[{ label: "Employee ID", value: fac.employeeId }, { label: "Subjects", value: subjects.map((s) => n.subject.get(s.subjectId)?.code).filter(Boolean).join(", ") || "Not set" }, { label: "Availability", value: fac.isAvailable ? "Available for evaluation" : "Unavailable" }, { label: "Workload limit", value: `${fac.maxCopies} copies` }]}
        actions={<><LinkButton href="/faculty/uploads/new" variant="secondary">Upload copies</LinkButton>{next && <LinkButton href={`/evaluate/${next.id}`}>{next.status === "DRAFT" ? "Continue evaluating" : "Start evaluating"}</LinkButton>}</>} />
      <KpiRow>
        <Kpi icon={ClipboardCheck} label="Copies to evaluate" value={pending} accent={pending ? "red" : "grey"} hint={`${done} of ${evals.length} submitted`} href="/faculty/assigned" />
        <Kpi icon={RefreshCw} label="Re-evaluations pending" value={rePending.length} accent={rePending.length ? "amber" : "grey"} hint={`${reevals.length - rePending.length} completed`} href="/faculty/reeval" />
        <Kpi icon={FolderUp} label="My upload batches" value={myBatches.length} hint={`${verify.length} need verification`} href="/faculty/uploads" />
        <Kpi icon={Gauge} label="Current workload" value={`${pending + rePending.length} / ${fac.maxCopies}`} accent="green" hint="Copies not yet submitted" />
      </KpiRow>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Panel title="Assigned for evaluation" sub="Answer sheets are anonymous; you see only the evaluation ID." action={<Link href="/faculty/assigned" className="link">All assigned</Link>} flush>
            <Table head={["Subject", "Copies", "Deadline", "Progress", ""]} empty="Nothing is assigned to you right now.">
              {assignments.map((a) => {
                const b = batchMap.get(a.batchId)!; const es = n.examSubject.get(b.examSubjectId)!;
                const list = evals.filter((e) => e.batchAssignmentId === a.id); const d = list.filter((e) => e.status === "SUBMITTED").length;
                const nx = list.find((e) => e.status !== "SUBMITTED");
                return <tr key={a.id}><td className="td">{n.subject.get(es.subjectId)?.name}<div className="text-xs text-ink-muted">{n.exam.get(b.examinationId)?.name}</div></td><td className="td num">{list.length}</td><td className="td">{fmtDate(es.deadline)}</td><td className="td w-56"><Progress value={pct(d, list.length)} tone="green" /><div className="mt-1 text-xs text-ink-muted">{d} of {list.length} submitted</div></td><td className="td text-right">{nx ? <LinkButton size="sm" href={`/evaluate/${nx.id}`}>{d ? "Continue" : "Start"}</LinkButton> : <Status s="DONE" />}</td></tr>;
              })}
            </Table>
          </Panel>
          <Panel title="My upload batches" action={<Link href="/faculty/uploads" className="link">All batches</Link>} flush>
            <Table head={["Batch", "Subject", "Section", "Status"]} empty="No batches yet.">
              {myBatches.slice(0, 6).map((b) => <tr key={b.id}><td className="td"><Link className="link" href={`/upload/${b.id}`}>{b.code}</Link></td><td className="td">{n.subject.get(n.examSubject.get(b.examSubjectId)!.subjectId)?.name}</td><td className="td">{n.section.get(b.sectionId)?.name}</td><td className="td"><Status s={b.status} /></td></tr>)}
            </Table>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Evaluation progress"><Ring value={pct(done, evals.length)} label={`${done} of ${evals.length} answer sheets submitted`} sub={pending ? `${pending} remaining` : evals.length ? "All assigned copies are done" : "No copies assigned yet"} /></Panel>
          <Panel title="Needs your attention"><Tasks items={tasks} /></Panel>
        </div>
      </div>
    </>
  );
}
