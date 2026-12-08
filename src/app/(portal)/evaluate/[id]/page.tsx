import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { signedFileUrl } from "@/lib/files/signed-url";
import { getSetting } from "@/lib/settings";
import { evaluationAccess, queueFor, schemeForCopy } from "@/services/evaluation";
import { Workspace } from "@/components/evaluation/workspace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Evaluate" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser(["FACULTY"]);
  const { id } = await params;
  const ev = await evaluationAccess(user, id);
  const { paper, questions, copy } = await schemeForCopy(ev.copyId);
  const [marks, anns, queue, step, paperFile, es] = await Promise.all([
    prisma.questionMark.findMany({ where: { evaluationId: id } }),
    prisma.annotation.findMany({ where: { evaluationId: id } }),
    queueFor(ev),
    getSetting("markStep", copy.collegeId),
    prisma.storedFile.findUniqueOrThrow({ where: { id: paper.fileId } }),
    prisma.examSubject.findUniqueOrThrow({ where: { id: copy.examSubjectId } }),
  ]);
  const subject = await prisma.subject.findUniqueOrThrow({ where: { id: es.subjectId } });
  const masked = await prisma.storedFile.findUniqueOrThrow({ where: { id: copy.maskedFileId! } });
  const ttl = 4 * 3600;
  return (
    <Workspace
      evaluation={{ id: ev.id, status: ev.status, kind: ev.kind, overallRemarks: ev.overallRemarks ?? "", updatedAt: ev.updatedAt.toISOString() }}
      copy={{ anonymousId: copy.anonymousId!, pages: masked.pageCount ?? copy.pageCount, url: await signedFileUrl(masked.id, user.id, { ttl }) }}
      paper={{ url: await signedFileUrl(paperFile.id, user.id, { ttl }), pages: paperFile.pageCount ?? 1, isPdf: paperFile.mimeType === "application/pdf", modelAnswer: paper.modelAnswerId ? await signedFileUrl(paper.modelAnswerId, user.id, { ttl }) : null }}
      subject={`${subject.name} (${subject.code})`} maxMarks={es.maxMarks} step={step}
      questions={questions.map((q) => ({ id: q.id, parentId: q.parentId, number: q.number, text: q.text, maxMarks: q.maxMarks, section: q.section, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount, orderIndex: q.orderIndex }))}
      marks={marks.map((m) => ({ questionId: m.questionId, marks: m.marks, notAttempted: m.notAttempted, remarks: m.remarks ?? "" }))}
      annotations={anns.map((a) => ({ clientId: a.clientId, page: a.page, type: a.type, data: a.data as Record<string, unknown> }))}
      queue={queue}
    />
  );
}
