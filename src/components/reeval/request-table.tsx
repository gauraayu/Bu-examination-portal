import Link from "next/link";
import type { ReevalRequest } from "@prisma/client";
import { prisma } from "@/lib/db";
import { Status, Table } from "../ui";
import { fmtDate } from "@/lib/utils";

export async function RequestTable({ requests }: { requests: ReevalRequest[] }) {
  const students = new Map((await prisma.student.findMany({ where: { id: { in: requests.map((r) => r.studentId) } } })).map((s) => [s.id, s]));
  const ess = new Map((await prisma.examSubject.findMany({ where: { id: { in: requests.map((r) => r.examSubjectId) } } })).map((e) => [e.id, e]));
  const subs = new Map((await prisma.subject.findMany({ where: { id: { in: [...ess.values()].map((e) => e.subjectId) } } })).map((s) => [s.id, s]));
  return (
    <Table head={["Request", "Student", "Subject", "Original", "Revised", "Final", "Deadline", "Status"]} empty="No re-evaluation requests.">
      {requests.map((r) => { const s = students.get(r.studentId); return (
        <tr key={r.id}><td className="td whitespace-nowrap"><Link className="link" href={`/reeval/requests/${r.id}`}>{r.code}</Link></td><td className="td">{s?.name}<div className="text-xs text-ink-muted">{s?.rollNo}</div></td><td className="td">{subs.get(ess.get(r.examSubjectId)!.subjectId)?.name}</td>
          <td className="td num">{r.originalMarks}</td><td className="td num">{r.revisedMarks ?? "—"}</td><td className="td num font-semibold">{r.finalMarks ?? "—"}</td><td className="td whitespace-nowrap">{fmtDate(r.deadline)}</td><td className="td"><Status s={r.status} /></td></tr>
      ); })}
    </Table>
  );
}
