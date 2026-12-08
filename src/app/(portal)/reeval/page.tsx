import Link from "next/link";
import { Inbox, UserCheck, Scale, CircleCheck } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { LinkButton } from "@/components/ui";
import { DashHeader, Kpi, KpiRow, Panel, Pipeline, BarList, Tasks, type Task } from "@/components/dash";
import { RequestTable } from "@/components/reeval/request-table";
import { fmtDate } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["REEVAL_MANAGER"]);
  const reqs = await prisma.reevalRequest.findMany({ where: { collegeId: u.collegeId! }, orderBy: { createdAt: "desc" } });
  const by = (s: string) => reqs.filter((r) => r.status === s);
  const decided = by("DECIDED");
  const up = decided.filter((r) => (r.finalMarks ?? 0) > r.originalMarks).length, down = decided.filter((r) => (r.finalMarks ?? 0) < r.originalMarks).length;
  const students = new Map((await prisma.student.findMany({ where: { id: { in: reqs.map((r) => r.studentId) } } })).map((s) => [s.id, s]));
  const tasks: Task[] = [
    ...by("EVALUATED").map((r) => ({ tone: "urgent" as const, title: `${r.code}: ready for decision`, detail: `${students.get(r.studentId)?.name} · original ${r.originalMarks}, re-evaluated ${r.revisedMarks}`, href: `/reeval/requests/${r.id}`, cta: "Decide" })),
    ...by("PENDING_ASSIGNMENT").map((r) => ({ tone: "warn" as const, title: `${r.code}: waiting for the College Admin to assign a re-evaluator`, detail: `${students.get(r.studentId)?.name} · deadline ${fmtDate(r.deadline)}`, href: `/reeval/requests/${r.id}`, cta: "View" })),
    ...reqs.filter((r) => !["DECIDED", "REJECTED"].includes(r.status) && r.deadline < new Date()).map((r) => ({ tone: "urgent" as const, title: `${r.code}: deadline ${fmtDate(r.deadline)} has passed`, href: `/reeval/requests/${r.id}`, cta: "Open" })),
  ];
  return (
    <>
      <DashHeader title={`Welcome, ${u.name}`} sub={`Re-Evaluation Manager${u.collegeName ? ` · ${u.collegeName}` : ""}`}
        meta={[{ label: "Requests", value: String(reqs.length) }, { label: "Open", value: String(reqs.filter((r) => !["DECIDED", "REJECTED"].includes(r.status)).length) }, { label: "Decided", value: String(decided.length) }, { label: "Rejected", value: String(by("REJECTED").length) }]}
        actions={<LinkButton href="/reeval/search">Search student</LinkButton>} />
      <KpiRow>
        <Kpi icon={Inbox} label="Awaiting assignment" value={by("PENDING_ASSIGNMENT").length} accent={by("PENDING_ASSIGNMENT").length ? "amber" : "grey"} href="/reeval/requests" />
        <Kpi icon={UserCheck} label="With re-evaluator" value={by("ASSIGNED").length} hint="Fresh anonymous copy, no earlier marks" />
        <Kpi icon={Scale} label="Ready for decision" value={by("EVALUATED").length} accent={by("EVALUATED").length ? "red" : "grey"} hint="Comparison report available" />
        <Kpi icon={CircleCheck} label="Decided" value={decided.length} accent="green" hint={`${up} increased · ${down} decreased`} href="/reeval/reports" />
      </KpiRow>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Panel title="Request workflow"><Pipeline stages={[{ label: "Awaiting assignment", value: by("PENDING_ASSIGNMENT").length, tone: "amber" }, { label: "With re-evaluator", value: by("ASSIGNED").length }, { label: "Ready for decision", value: by("EVALUATED").length, tone: "red" }, { label: "Decided", value: decided.length }, { label: "Rejected", value: by("REJECTED").length }, { label: "Total", value: reqs.length }]} /></Panel>
          <Panel title="Recent requests" action={<Link href="/reeval/requests" className="link">All requests</Link>} flush><RequestTable requests={reqs.slice(0, 8)} /></Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Needs your attention"><Tasks items={tasks} /></Panel>
          <Panel title="Outcome of decided requests"><BarList rows={decided.length ? [{ label: "Marks increased", value: up }, { label: "Unchanged", value: decided.length - up - down }, { label: "Marks decreased", value: down }] : []} empty="No decisions yet." /></Panel>
        </div>
      </div>
    </>
  );
}
