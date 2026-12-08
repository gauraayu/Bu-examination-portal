import Link from "next/link";
import { FolderUp, AlertTriangle, Send, FileStack } from "lucide-react";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { LinkButton, Notice } from "@/components/ui";
import { DashHeader, Kpi, KpiRow, Panel, Pipeline, Tasks, Activity, type Task } from "@/components/dash";
import { names } from "@/server/lookup";
import { recentActivity } from "@/server/dash-data";
import { BatchTable } from "@/components/upload/batch-table";
import { fmtDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function UploaderHome() {
  const u = await requireUser(["UPLOADER"]);
  const batches = await prisma.uploadBatch.findMany({ where: { uploaderUserId: u.id }, orderBy: { updatedAt: "desc" } });
  const ids = batches.map((b) => b.id);
  const [issues, pages, owner, failed, activity, n] = await Promise.all([
    prisma.verificationIssue.groupBy({ by: ["batchId"], where: { batchId: { in: ids }, status: "OPEN" }, _count: true }),
    prisma.scanPage.count({ where: { batchId: { in: ids } } }),
    u.facultyId ? prisma.faculty.findUnique({ where: { id: u.facultyId } }) : null,
    prisma.job.findMany({ where: { batchId: { in: ids }, status: "FAILED" } }),
    recentActivity({ actorId: u.id }, 6), names(u.collegeId),
  ]);
  const ownerName = owner ? n.faculty.get(owner.id)?.name : null;
  const open = issues.reduce((a, i) => a + i._count, 0);
  const by = (...s: string[]) => batches.filter((b) => s.includes(b.status)).length;
  const label = (b: (typeof batches)[number]) => `${b.code} · ${n.subject.get(n.examSubject.get(b.examSubjectId)!.subjectId)?.name}, Section ${n.section.get(b.sectionId)?.name}`;
  const tasks: Task[] = [];
  for (const i of issues) { const b = batches.find((x) => x.id === i.batchId)!; tasks.push({ tone: "urgent", title: `${i._count} verification request${i._count > 1 ? "s" : ""}`, detail: label(b), href: `/upload/${b.id}?step=6`, cta: "Verify" }); }
  for (const j of failed) { const b = batches.find((x) => x.id === j.batchId)!; tasks.push({ tone: "urgent", title: "Processing failed", detail: `${label(b)} — ${j.error ?? ""}`, href: `/upload/${b.id}?step=5`, cta: "Retry" }); }
  for (const b of batches.filter((x) => x.status === "DRAFT")) tasks.push({ tone: "warn", title: "Upload not finished", detail: label(b), href: `/upload/${b.id}`, cta: "Continue" });
  for (const b of batches.filter((x) => x.status === "VERIFICATION" && !issues.some((i) => i.batchId === x.id))) tasks.push({ tone: "warn", title: "Ready for masking", detail: label(b), href: `/upload/${b.id}?step=7`, cta: "Mask" });
  for (const b of batches.filter((x) => x.status === "READY")) tasks.push({ tone: "warn", title: "Review and mark completed", detail: label(b), href: `/upload/${b.id}?step=8`, cta: "Review" });
  for (const b of batches.filter((x) => x.status === "COMPLETED")) tasks.push({ tone: "info", title: "Completed — submit to admin", detail: label(b), href: `/upload/${b.id}?step=10`, cta: "Submit" });

  return (
    <>
      <DashHeader title={`Welcome, ${u.name.split(" (")[0]}`} sub={ownerName ? `Authorized uploader for ${ownerName}` : "Authorized uploader"}
        meta={[{ label: "Working for", value: ownerName ?? "Not linked yet" }, { label: "College", value: u.collegeName ?? "—" }, { label: "Batches", value: String(batches.length) }, { label: "Last update", value: batches[0] ? fmtDateTime(batches[0].updatedAt) : "—" }]}
        actions={<LinkButton href="/uploader/upload">Upload copies</LinkButton>} />
      {!ownerName && <div className="mb-4"><Notice tone="amber">Ask the college administrator to link your account to the faculty member you work for. You cannot create batches until then.</Notice></div>}
      <KpiRow>
        <Kpi icon={FolderUp} label="In progress" value={by("DRAFT", "PROCESSING", "MASKING", "READY", "COMPLETED")} hint="Uploading, processing or under review" href="/uploader/batches" />
        <Kpi icon={AlertTriangle} label="Verification requests" value={open} accent={open ? "red" : "grey"} hint={`${by("VERIFICATION")} batch${by("VERIFICATION") === 1 ? "" : "es"} in verification`} />
        <Kpi icon={Send} label="Submitted" value={by("SUBMITTED", "ASSIGNED", "IN_EVALUATION", "EVALUATED")} accent="green" hint="Handed over to the college" />
        <Kpi icon={FileStack} label="Pages uploaded" value={pages} accent="amber" hint="Across all your batches" />
      </KpiRow>
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Panel title="My batches by stage">
            <Pipeline stages={[{ label: "Uploading", value: by("DRAFT", "PROCESSING") }, { label: "Verification", value: by("VERIFICATION"), tone: "amber" }, { label: "Masking & review", value: by("MASKING", "READY") }, { label: "Completed", value: by("COMPLETED") }, { label: "Submitted", value: by("SUBMITTED") }, { label: "With evaluator", value: by("ASSIGNED", "IN_EVALUATION", "EVALUATED") }]} />
          </Panel>
          <Panel title="Recent batches" action={<Link href="/uploader/batches" className="link">All batches</Link>} flush><BatchTable batches={batches.slice(0, 6)} n={n} showOwner={false} empty="No batches yet. Start with “Upload copies”." /></Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Needs your attention"><Tasks items={tasks} emptyText="All your batches are up to date." /></Panel>
          <Panel title="My recent activity"><Activity rows={activity} /></Panel>
        </div>
      </div>
    </>
  );
}
