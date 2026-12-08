import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { PaperUpload } from "@/components/admin/paper-upload";
import { ActionButton, AutoRefresh } from "@/components/client";
import { Badge, Card, PageHeader, Status } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Question papers" };

/** College admin: every subject of the open examinations, with its question papers and an upload box. */
export default async function Page({ searchParams }: { searchParams: Promise<{ exam?: string }> }) {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  const { exam: examId } = await searchParams;
  const exams = await prisma.examination.findMany({ where: { collegeId: u.collegeId! }, orderBy: { createdAt: "desc" } });
  const exam = exams.find((e) => e.id === examId) ?? exams[0];
  if (!exam) return <><PageHeader title="Question papers" /><Card><p className="text-sm text-ink-muted">Create an examination first (Examinations).</p></Card></>;
  const ess = await prisma.examSubject.findMany({ where: { examinationId: exam.id }, orderBy: { examDate: "asc" } });
  const [subjects, papers] = await Promise.all([
    prisma.subject.findMany({ where: { id: { in: ess.map((e) => e.subjectId) } } }),
    prisma.questionPaper.findMany({ where: { examSubjectId: { in: ess.map((e) => e.id) } }, orderBy: { createdAt: "desc" } }),
  ]);
  const [files, users] = await Promise.all([
    prisma.storedFile.findMany({ where: { id: { in: papers.map((p) => p.fileId) } }, select: { id: true, fileName: true } }),
    prisma.user.findMany({ where: { id: { in: papers.map((p) => p.uploadedById) } }, select: { id: true, name: true, role: true } }),
  ]);
  const batches = await prisma.uploadBatch.findMany({ where: { questionPaperId: { in: papers.map((p) => p.id) } }, select: { code: true, questionPaperId: true } });
  const ROLE: Record<string, string> = { FACULTY: "Teacher", UPLOADER: "Uploader", COLLEGE_ADMIN: "Admin", SUPER_ADMIN: "Super Admin", REEVAL_MANAGER: "Re-evaluation" };
  const reading = papers.some((p) => p.status === "UPLOADED" || p.status === "PROCESSING");
  return (
    <>
      {reading && <AutoRefresh />}
      <PageHeader title="Question papers" sub="Every question paper of the college — uploaded here by you, or by a teacher or uploader with their batch. A paper is read automatically; when its questions and marks add up, it is approved, and new batches of that subject use it." />
      {exams.length > 1 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {exams.map((e) => <Link key={e.id} href={`/admin/papers?exam=${e.id}`} className={`rounded-md border px-3 py-1.5 text-[13px] ${e.id === exam.id ? "border-burgundy-600 bg-burgundy-50 font-medium text-burgundy-700" : "border-line text-ink-muted hover:bg-burgundy-50"}`}>{e.name}</Link>)}
        </div>
      )}
      <div className="grid gap-4">
        {ess.map((es) => {
          const sub = subjects.find((s) => s.id === es.subjectId);
          const mine = papers.filter((p) => p.examSubjectId === es.id);
          const main = mine.find((p) => p.id === es.questionPaperId);
          return (
            <Card key={es.id} title={`${sub?.name ?? "—"} (${sub?.code ?? "—"})`} sub={`Exam date ${es.examDate ? fmtDateTime(es.examDate).split(",")[0] : "—"} · maximum ${es.maxMarks} marks`}
              actions={main ? <Badge tone={main.status === "VERIFIED" ? "green" : "amber"}>{main.status === "VERIFIED" ? "Paper approved" : "Paper needs review"}</Badge> : <Badge tone="amber">No paper yet</Badge>}>
              {mine.length > 0 && (
                <ul className="mb-4 divide-y divide-line rounded-md border border-line">
                  {mine.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 text-[13px]">
                      <div className="min-w-[180px] flex-1">
                        <div className="font-medium">{files.find((f) => f.id === p.fileId)?.fileName ?? "Question paper"}</div>
                        {(() => { const by = users.find((x) => x.id === p.uploadedById); const used = batches.filter((b) => b.questionPaperId === p.id).map((b) => b.code); return (
                          <div className="text-[12px] text-ink-muted">Uploaded by {by?.name ?? "—"}{by ? ` (${ROLE[by.role] ?? by.role})` : ""} · {fmtDateTime(p.createdAt)}{used.length ? ` · used by batch ${used.join(", ")}` : ""}</div>
                        ); })()}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Status s={p.status} />
                        {p.id === es.questionPaperId && <Badge tone="blue">Subject&apos;s paper</Badge>}
                        {p.status === "VERIFIED" && p.id !== es.questionPaperId && <ActionButton action="setSubjectPaper" payload={{ paperId: p.id }} label="Use for this subject" />}
                        {p.status !== "UPLOADED" && p.status !== "PROCESSING" && <Link className="link" href={`/papers/${p.id}?from=papers`}>{p.status === "NEEDS_REVIEW" ? "Review" : "View"}</Link>}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <PaperUpload examSubjectId={es.id} label={mine.length ? "Upload another paper" : "Upload question paper"} />
            </Card>
          );
        })}
      </div>
    </>
  );
}
