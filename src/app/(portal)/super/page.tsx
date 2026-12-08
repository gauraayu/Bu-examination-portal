import Link from "next/link";
import { Building2, ClipboardCheck, Award, ScanText } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { LinkButton, Table } from "@/components/ui";
import { DashHeader, Kpi, KpiRow, Panel, StackBar, BarList, Tasks, Activity, type Task } from "@/components/dash";
import { recentActivity } from "@/server/dash-data";
import { billablePagesThisMonth, ocrProvider } from "@/lib/ocr";
import { SHOW_OCR_COST } from "@/components/shell/nav";
import { getSetting } from "@/lib/settings";
import { pct, round2 } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function SuperHome() {
  const u = await requireUser(["SUPER_ADMIN"]);
  const colleges = await prisma.college.findMany({ orderBy: { code: "asc" } });
  const rows = await Promise.all(colleges.map(async (c) => {
    const copyIds = (await prisma.answerCopy.findMany({ where: { collegeId: c.id }, select: { id: true } })).map((x) => x.id);
    const [students, faculty, batches, ev, published, reevals, waiting] = await Promise.all([
      prisma.student.count({ where: { collegeId: c.id } }), prisma.faculty.count({ where: { collegeId: c.id } }), prisma.uploadBatch.count({ where: { collegeId: c.id } }),
      prisma.evaluation.groupBy({ by: ["status"], where: { kind: "ORIGINAL", copyId: { in: copyIds } }, _count: true }),
      prisma.result.count({ where: { collegeId: c.id, status: "PUBLISHED" } }), prisma.reevalRequest.count({ where: { collegeId: c.id, status: { notIn: ["DECIDED", "REJECTED"] } } }),
      prisma.uploadBatch.count({ where: { collegeId: c.id, status: "SUBMITTED" } }),
    ]);
    const e = Object.fromEntries(ev.map((x) => [x.status, x._count])) as Record<string, number>;
    return { c, students, faculty, batches, done: e.SUBMITTED ?? 0, draft: e.DRAFT ?? 0, notStarted: e.NOT_STARTED ?? 0, evals: ev.reduce((a, x) => a + x._count, 0), published, reevals, waiting };
  }));
  const sum = (k: "students" | "faculty" | "batches" | "done" | "draft" | "notStarted" | "evals" | "published" | "reevals" | "waiting") => rows.reduce((a, r) => a + r[k], 0);
  const [pages, free, rate, budget, warn, failedJobs, overdue, activity] = await Promise.all([
    billablePagesThisMonth(), getSetting("ocrFreePagesPerMonth"), getSetting("ocrUsdPer1000"), getSetting("ocrMonthlyBudgetUsd"), getSetting("ocrBudgetWarnPercent"),
    prisma.job.count({ where: { status: "FAILED" } }), prisma.examSubject.count({ where: { deadline: { lt: new Date() }, examinationId: { in: (await prisma.examination.findMany({ where: { status: "ACTIVE" }, select: { id: true } })).map((e) => e.id) } } }),
    recentActivity({}, 8),
  ]);
  const usd = round2((Math.max(0, pages - free) / 1000) * rate);
  const simulated = ocrProvider().simulated;
  const tasks: Task[] = [];
  for (const r of rows.filter((x) => x.waiting)) tasks.push({ tone: "warn", title: `${r.c.code}: ${r.waiting} batch${r.waiting > 1 ? "es" : ""} waiting for assignment`, href: `/super/monitoring?college=${r.c.id}`, cta: "Monitor" });
  if (SHOW_OCR_COST && usd >= (budget * warn) / 100) tasks.push({ tone: "urgent", title: `OCR spend is at ${pct(usd, budget)}% of the monthly budget`, detail: `$${usd} of $${budget}`, href: "/super/ocr", cta: "Review" });
  if (failedJobs) tasks.push({ tone: "urgent", title: `${failedJobs} background job${failedJobs > 1 ? "s" : ""} failed`, detail: "Uploaders can retry them from the batch screen.", href: "/super/monitoring", cta: "Check" });
  if (overdue) tasks.push({ tone: "warn", title: `${overdue} subject${overdue > 1 ? "s" : ""} past the evaluation deadline`, href: "/super/monitoring", cta: "Monitor" });
  if (sum("reevals")) tasks.push({ tone: "info", title: `${sum("reevals")} re-evaluation request${sum("reevals") > 1 ? "s" : ""} open across colleges`, href: "/reeval/requests", cta: "Open" });
  if (simulated) tasks.push({ tone: "info", title: "OCR is in simulation mode", detail: "Add the Google Cloud Vision key to the server's .env to read real scans.", ...(SHOW_OCR_COST ? { href: "/super/ocr", cta: "Details" } : {}) });

  return (
    <>
      <DashHeader title={`Welcome, ${u.name.split(" (")[0]}`} sub="Super Admin · Barkatullah University, Bhopal — all colleges"
        meta={[{ label: "Colleges", value: `${colleges.filter((c) => c.isActive).length} active` }, { label: "Students", value: String(sum("students")) }, { label: "Faculty", value: String(sum("faculty")) }, { label: "OCR", value: simulated ? "Simulation mode" : "Google Cloud Vision" }]}
        actions={<><LinkButton href="/super/results" variant="secondary">Results</LinkButton><LinkButton href="/super/colleges">Colleges & users</LinkButton></>} />
      <KpiRow>
        <Kpi icon={Building2} label="Upload batches" value={sum("batches")} hint={`${sum("waiting")} waiting for assignment`} href="/super/monitoring" />
        <Kpi icon={ClipboardCheck} label="Copies evaluated" value={`${sum("done")} / ${sum("evals")}`} accent="green" hint={`${pct(sum("done"), sum("evals"))}% complete`} />
        <Kpi icon={Award} label="Results published" value={sum("published")} accent="amber" hint={`${sum("reevals")} re-evaluation${sum("reevals") === 1 ? "" : "s"} open`} href="/super/results" />
        {SHOW_OCR_COST && <Kpi icon={ScanText} label="OCR this month" value={`$${usd}`} accent={usd >= (budget * warn) / 100 ? "red" : "blue"} hint={`${pages} billable pages · budget $${budget}`} href="/super/ocr" />}
      </KpiRow>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Panel title="Evaluation progress — all colleges" sub={`${sum("evals")} answer sheets assigned`}>
            <StackBar parts={[{ label: "Submitted", value: sum("done"), tone: "green" }, { label: "In progress", value: sum("draft"), tone: "amber" }, { label: "Not started", value: sum("notStarted"), tone: "grey" }]} />
          </Panel>
          <Panel title="Completion by college" sub="Share of assigned answer sheets already evaluated">
            <BarList rows={rows.map((r) => ({ label: r.c.code, sub: r.c.name, value: pct(r.done, r.evals), href: `/super/monitoring?college=${r.c.id}` }))} max={100} format={(v) => `${v}%`} />
          </Panel>
          <Panel title="Colleges" flush>
            <Table head={["College", "Students", "Faculty", "Batches", "Evaluated", "Published", "Re-evaluations"]}>
              {rows.map((r) => <tr key={r.c.id}><td className="td"><Link className="link" href={`/super/monitoring?college=${r.c.id}`}>{r.c.name}</Link><div className="text-xs text-ink-muted">{r.c.code}{!r.c.isActive && " · inactive"}</div></td><td className="td num">{r.students}</td><td className="td num">{r.faculty}</td><td className="td num">{r.batches}</td><td className="td num">{r.done}/{r.evals}</td><td className="td num">{r.published}</td><td className="td num">{r.reevals}</td></tr>)}
            </Table>
          </Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Needs your attention"><Tasks items={tasks} /></Panel>
          <Panel title="Recent activity" action={<Link href="/super/audit" className="link">Audit log</Link>}><Activity rows={activity} /></Panel>
        </div>
      </div>
    </>
  );
}
