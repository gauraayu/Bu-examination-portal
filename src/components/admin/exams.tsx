import Link from "next/link";
import { prisma } from "@/lib/db";
import { Card, Status, Table } from "../ui";
import { ActionButton } from "../client";
import { ExamForm } from "./exam-form";
import { academicTree } from "@/services/org";
import { fmtDate } from "@/lib/utils";

export async function ExamList({ collegeId, superAdmin, detailBase }: { collegeId: string; superAdmin?: boolean; detailBase: string }) {
  const [exams, t] = await Promise.all([prisma.examination.findMany({ where: { collegeId }, orderBy: { createdAt: "desc" } }), academicTree(collegeId)]);
  const ess = await prisma.examSubject.findMany({ where: { examinationId: { in: exams.map((e) => e.id) } } });
  return (
    <Card title="Examinations" actions={<ExamForm collegeId={superAdmin ? collegeId : undefined} classes={t.classes.map((c) => ({ value: c.id, label: c.name }))} subjects={t.subjects.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))} />} pad={false}>
      <Table head={["Examination", "Type", "Session", "Class", "Subjects", "Status", ""]} empty="No examinations yet.">
        {exams.map((e) => (
          <tr key={e.id}><td className="td"><Link className="link" href={`${detailBase}/${e.id}`}>{e.name}</Link></td><td className="td">{e.type}</td><td className="td">{e.session}</td><td className="td">{t.classes.find((c) => c.id === e.classId)?.name}</td><td className="td num">{ess.filter((x) => x.examinationId === e.id).length}</td><td className="td"><Status s={e.status} /></td>
            <td className="td text-right">{e.status === "ACTIVE" ? <ActionButton action="setExamStatus" payload={{ id: e.id, status: "CLOSED" }} label="Close" variant="ghost" confirm="Close this examination for new uploads?" /> : <ActionButton action="setExamStatus" payload={{ id: e.id, status: "ACTIVE" }} label="Activate" variant="ghost" />}</td></tr>
        ))}
      </Table>
    </Card>
  );
}

export async function ExamDetail({ examId }: { examId: string }) {
  const e = await prisma.examination.findUniqueOrThrow({ where: { id: examId } });
  const ess = await prisma.examSubject.findMany({ where: { examinationId: e.id }, orderBy: { examDate: "asc" } });
  const subs = new Map((await prisma.subject.findMany({ where: { id: { in: ess.map((x) => x.subjectId) } } })).map((s) => [s.id, s]));
  const papers = await prisma.questionPaper.findMany({ where: { examSubjectId: { in: ess.map((x) => x.id) } }, orderBy: { createdAt: "desc" } });
  const sections = await prisma.section.findMany({ where: { classId: e.classId }, orderBy: { name: "asc" } });
  const batches = await prisma.uploadBatch.findMany({ where: { examinationId: e.id } });
  return (
    <Card title="Subjects, question papers and upload coverage" pad={false}>
      <Table head={["Subject", "Exam date", "Max / pass", "Evaluation deadline", "Question papers", ...sections.map((s) => `Section ${s.name}`), ""]}>
        {ess.map((x) => { const s = subs.get(x.subjectId)!; const ps = papers.filter((p) => p.examSubjectId === x.id); return (
          <tr key={x.id}>
            <td className="td">{s.name}<div className="text-xs text-ink-muted">{s.code}</div></td><td className="td">{fmtDate(x.examDate)}</td><td className="td num">{x.maxMarks} / {x.passMarks}</td><td className="td">{fmtDate(x.deadline)}</td>
            <td className="td">{ps.length ? ps.map((p) => <div key={p.id}><Link href={`/papers/${p.id}`} className="link text-[13px]">{p.id === x.questionPaperId ? "Approved paper" : "Paper"}</Link> <Status s={p.status} /></div>) : <span className="text-ink-muted">None</span>}</td>
            {sections.map((sec) => { const b = batches.find((bb) => bb.examSubjectId === x.id && bb.sectionId === sec.id); return <td key={sec.id} className="td">{b ? <Link href={`/upload/${b.id}`}><Status s={b.status} /></Link> : <span className="text-xs text-ink-muted">Not uploaded</span>}</td>; })}
            <td className="td text-right"><ActionButton action="uploadPaper" payload={{ examSubjectId: x.id }} label="Upload paper" variant="ghost" fields={[{ name: "fileId", label: "Question paper (PDF or image)", type: "file", accept: ".pdf,.jpg,.jpeg,.png,.tif,.tiff", required: true }]} /></td>
          </tr>); })}
      </Table>
    </Card>
  );
}
