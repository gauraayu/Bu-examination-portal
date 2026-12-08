import { schemesToReview } from "@/server/schemes-review";
import Link from "next/link";
import { FolderUp, Shuffle, ClipboardCheck, Award } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { LinkButton } from "@/components/ui";
import { DashHeader, Kpi, KpiRow, Panel, Pipeline, StackBar, BarList, Tasks, Activity, type Task } from "@/components/dash";
import { subjectResults, recentActivity } from "@/server/dash-data";
import { names } from "@/server/lookup";
import { fmtDate, pct } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function AdminHome() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  const c = u.collegeId!;
  const copyIds = (await prisma.answerCopy.findMany({ where: { collegeId: c }, select: { id: true } })).map((x) => x.id);
  const [students, faculty, batches, evals, results, reevals, papers, subj, activity, n] = await Promise.all([
    prisma.student.count({ where: { collegeId: c } }), prisma.faculty.count({ where: { collegeId: c } }), prisma.uploadBatch.findMany({ where: { collegeId: c } }),
    prisma.evaluation.groupBy({ by: ["status"], where: { copyId: { in: copyIds }, kind: "ORIGINAL" }, _count: true }),
    prisma.result.groupBy({ by: ["status"], where: { collegeId: c }, _count: true }),
    prisma.reevalRequest.groupBy({ by: ["status"], where: { collegeId: c }, _count: true }),
    schemesToReview(c),
    subjectResults(c), recentActivity({ collegeId: c }), names(c),
  ]);
  const ev = Object.fromEntries(evals.map((e) => [e.status, e._count])) as Record<string, number>;
  const evTotal = evals.reduce((a, e) => a + e._count, 0);
  const rs = Object.fromEntries(results.map((r) => [r.status, r._count])) as Record<string, number>;
  const rq = Object.fromEntries(reevals.map((r) => [r.status, r._count])) as Record<string, number>;
  const by = (...s: string[]) => batches.filter((b) => s.includes(b.status)).length;
  const waiting = batches.filter((b) => b.status === "SUBMITTED");
  const overdue = subj.rows.filter((r) => r.deadline < new Date() && r.evaluated === 0);

  const tasks: Task[] = [];
  if (waiting.length) tasks.push({ tone: "urgent", title: `${waiting.length} submitted batch${waiting.length > 1 ? "es" : ""} waiting for an evaluator`, detail: waiting.slice(0, 3).map((b) => `${b.code} · ${n.subject.get(n.examSubject.get(b.examSubjectId)!.subjectId)?.name}`).join(", "), href: "/admin/evaluation", cta: "Assign" });
  if (rs.SUBMITTED) tasks.push({ tone: "warn", title: `${rs.SUBMITTED} evaluated result${rs.SUBMITTED > 1 ? "s" : ""} to verify`, href: "/admin/results", cta: "Verify" });
  if (rs.VERIFIED) tasks.push({ tone: "warn", title: `${rs.VERIFIED} verified result${rs.VERIFIED > 1 ? "s" : ""} not yet published`, href: "/admin/results", cta: "Publish" });
  // Only schemes that matter are counted (a batch uses it, or its subject has no approved scheme); one → open it directly.
  const toReview = papers.pending;
  if (toReview.length) tasks.push({ tone: "warn", title: `${toReview.length} marking scheme${toReview.length > 1 ? "s" : ""} waiting for review`, detail: toReview.length === 1 ? `${toReview[0].subject} — batches cannot be evaluated with an unverified scheme.` : "Batches cannot be evaluated with an unverified scheme.", href: toReview.length === 1 ? `/papers/${toReview[0].id}?from=schemes` : "/admin/schemes", cta: "Review" });
  if (rq.EVALUATED) tasks.push({ tone: "urgent", title: `${rq.EVALUATED} re-evaluation${rq.EVALUATED > 1 ? "s" : ""} ready for decision`, href: "/reeval/requests", cta: "Decide" });
  if (rq.PENDING_ASSIGNMENT) tasks.push({ tone: "info", title: `${rq.PENDING_ASSIGNMENT} re-evaluation request${rq.PENDING_ASSIGNMENT > 1 ? "s" : ""} to assign`, href: "/reeval/requests", cta: "Open" });
  if (by("VERIFICATION")) tasks.push({ tone: "info", title: `${by("VERIFICATION")} batch${by("VERIFICATION") > 1 ? "es" : ""} waiting for uploader verification`, detail: "Uploaders are resolving OCR verification requests.", href: "/admin/copies?status=VERIFICATION", cta: "View" });
  for (const o of overdue) tasks.push({ tone: "urgent", title: `${o.name}: evaluation deadline ${fmtDate(o.deadline)} has passed`, href: "/admin/copies", cta: "Check" });

  return (
    <>
      <DashHeader title={`Welcome, ${u.name}`} sub={`College Admin · ${u.collegeName ?? ""}`}
        meta={[{ label: "Current examination", value: subj.exam?.name ?? "None" }, { label: "Session", value: subj.exam?.session ?? "—" }, { label: "Students", value: String(students) }, { label: "Faculty", value: String(faculty) }]}
        actions={<><LinkButton href="/admin/results" variant="secondary">Results</LinkButton><LinkButton href="/admin/evaluation">Assign batches</LinkButton></>} />
      <KpiRow>
        <Kpi icon={FolderUp} label="Upload batches" value={batches.length} hint={`${by("VERIFICATION")} in verification · ${by("DRAFT", "PROCESSING", "MASKING", "READY")} in progress`} href="/admin/copies" />
        <Kpi icon={Shuffle} label="Awaiting assignment" value={waiting.length} accent={waiting.length ? "red" : "grey"} hint="Whole batches, ready for an evaluator" href="/admin/evaluation" />
        <Kpi icon={ClipboardCheck} label="Copies evaluated" value={`${ev.SUBMITTED ?? 0} / ${evTotal}`} accent="green" hint={`${pct(ev.SUBMITTED ?? 0, evTotal)}% of assigned copies`} />
        <Kpi icon={Award} label="Results published" value={rs.PUBLISHED ?? 0} accent="amber" hint={`${(rs.SUBMITTED ?? 0) + (rs.VERIFIED ?? 0)} awaiting verification or publication`} href="/admin/results" />
      </KpiRow>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Panel title="Answer-book pipeline" sub="Batches at each stage. Select a stage to see its batches.">
            <Pipeline stages={[
              { label: "Uploading", value: by("DRAFT", "PROCESSING"), href: "/admin/copies?status=DRAFT" },
              { label: "Verification", value: by("VERIFICATION"), href: "/admin/copies?status=VERIFICATION", tone: "amber" },
              { label: "Masking & review", value: by("MASKING", "READY", "COMPLETED"), href: "/admin/copies?status=READY" },
              { label: "Submitted", value: by("SUBMITTED"), href: "/admin/copies?status=SUBMITTED", tone: "red" },
              { label: "In evaluation", value: by("ASSIGNED", "IN_EVALUATION"), href: "/admin/copies?status=IN_EVALUATION" },
              { label: "Evaluated", value: by("EVALUATED"), href: "/admin/copies?status=EVALUATED" },
            ]} />
          </Panel>
          <Panel title="Evaluation progress" sub={`${evTotal} answer sheets assigned to evaluators`} action={<Link href="/admin/evaluation" className="link">Details</Link>}>
            <StackBar parts={[{ label: "Submitted", value: ev.SUBMITTED ?? 0, tone: "green" }, { label: "In progress", value: ev.DRAFT ?? 0, tone: "amber" }, { label: "Not started", value: ev.NOT_STARTED ?? 0, tone: "grey" }]} />
          </Panel>
          <Panel title="Pass rate by subject" sub={subj.exam ? `${subj.exam.name} · evaluated answer sheets only` : undefined} action={<Link href="/admin/results" className="link">Marks sheets</Link>}>
            <BarList rows={subj.rows.filter((r) => r.evaluated).map((r) => ({ label: r.name, value: r.passPct, sub: `${r.evaluated} evaluated · average ${r.avgPct}%` }))} max={100} format={(v) => `${v}%`} empty="No evaluated answer sheets yet." />
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Needs your attention"><Tasks items={tasks} /></Panel>
          <Panel title="Recent activity"><Activity rows={activity} /></Panel>
        </div>
      </div>
    </>
  );
}
