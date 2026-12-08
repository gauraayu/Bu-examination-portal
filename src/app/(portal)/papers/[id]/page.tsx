import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { signedFileUrl } from "@/lib/files/signed-url";
import { SchemeEditor } from "@/components/upload/scheme-editor";
import { AutoRefresh } from "@/components/client";
import { Card, PageHeader, Progress } from "@/components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Marking scheme" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ batch?: string; from?: string }> }) {
  const user = await requireUser(["UPLOADER", "FACULTY", "COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const { id } = await params; const { batch, from } = await searchParams;
  const p = await prisma.questionPaper.findUnique({ where: { id } });
  if (!p) notFound();
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== p.collegeId) redirect("/");
  const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: p.examSubjectId } });
  const [subject, exam, qs, file] = await Promise.all([prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } }), prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } }), prisma.schemeQuestion.findMany({ where: { paperId: id }, orderBy: { orderIndex: "asc" } }), prisma.storedFile.findUniqueOrThrow({ where: { id: p.fileId } })]);
  const used = await prisma.evaluation.count({ where: { status: { not: "NOT_STARTED" }, copyId: { in: (await prisma.answerCopy.findMany({ where: { batchId: { in: (await prisma.uploadBatch.findMany({ where: { questionPaperId: id }, select: { id: true } })).map((b) => b.id) } }, select: { id: true } })).map((c) => c.id) } } });
  const back = batch ? { href: `/upload/${batch}?step=4`, label: "Back to batch" } : from === "schemes" && user.role === "COLLEGE_ADMIN" ? { href: "/admin/schemes", label: "Marking schemes to review" } : from === "papers" && user.role === "COLLEGE_ADMIN" ? { href: "/admin/papers", label: "Question papers" } : { href: user.role === "COLLEGE_ADMIN" ? `/admin/exams/${exam.id}` : "/", label: "Back" };
  if (p.status === "UPLOADED" || p.status === "PROCESSING") return (
    <><AutoRefresh /><PageHeader title={`Question paper — ${subject.name}`} back={back} /><Card><Progress value={p.status === "PROCESSING" ? 60 : 15} /><p className="mt-2 text-sm text-ink-muted">Reading the question paper with OCR. This page refreshes automatically.</p></Card></>
  );
  const detected = (p.detected ?? {}) as { examination?: string; subject?: string; subjectCode?: string; maxMarks?: number; instructions?: string[]; warnings?: string[]; computedTotal?: number; provider?: string };
  return (
    <>
      <PageHeader title={`Marking scheme — ${subject.name} (${subject.code})`} sub={`${exam.name} · maximum ${es.maxMarks} marks`} back={back} />
      <SchemeEditor
        paperId={id} batchId={batch ?? null} status={p.status} locked={used > 0} examMax={es.maxMarks} simulated={p.ocrSimulated}
        fileUrl={await signedFileUrl(file.id, user.id, { ttl: 3600 })} pageCount={file.pageCount ?? 1} isPdf={file.mimeType === "application/pdf"}
        detected={{ examination: detected.examination ?? null, subject: detected.subject ?? null, subjectCode: detected.subjectCode ?? null, maxMarks: detected.maxMarks ?? null, instructions: detected.instructions ?? [], warnings: detected.warnings ?? [] }}
        expected={{ subject: subject.name, code: subject.code }}
        rows={qs.map((q) => ({ key: q.id, parentKey: q.parentId, number: q.number, text: q.text, maxMarks: q.maxMarks, section: q.section, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount }))}
        maxMarks={p.totalMarks ?? detected.maxMarks ?? es.maxMarks}
      />
    </>
  );
}
