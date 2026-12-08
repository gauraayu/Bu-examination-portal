import Link from "next/link";
import type { UploadBatch } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { Names } from "@/server/lookup";
import { Status, Table } from "../ui";
import { fmtDate } from "@/lib/utils";

/** Server component: list of upload batches with their progress. */
export async function BatchTable({ batches, n, showOwner = true, showCollege = false, empty }: { batches: UploadBatch[]; n: Names; showOwner?: boolean; showCollege?: boolean; empty?: string }) {
  const ids = batches.map((b) => b.id);
  const [issues, copies] = await Promise.all([
    prisma.verificationIssue.groupBy({ by: ["batchId"], where: { batchId: { in: ids }, status: "OPEN" }, _count: true }),
    prisma.answerCopy.groupBy({ by: ["batchId"], where: { batchId: { in: ids } }, _count: true }),
  ]);
  const ic = new Map(issues.map((i) => [i.batchId, i._count])), cc = new Map(copies.map((c) => [c.batchId, c._count]));
  return (
    <Table head={["Batch", "Subject", "Section", ...(showCollege ? ["College"] : []), ...(showOwner ? ["Responsible faculty", "Uploaded by"] : []), "Pages", "Answer sheets", "Status", "Created"]} empty={empty ?? "No batches yet."}>
      {batches.map((b) => {
        const es = n.examSubject.get(b.examSubjectId);
        const s = es ? n.subject.get(es.subjectId) : null;
        return (
          <tr key={b.id} className="hover:bg-page/60">
            <td className="td whitespace-nowrap"><Link href={`/upload/${b.id}`} className="link">{b.code}</Link></td>
            <td className="td">{s?.name}<div className="text-xs text-ink-muted">{n.exam.get(b.examinationId)?.name}</div></td>
            <td className="td">{n.section.get(b.sectionId)?.name}</td>
            {showCollege && <td className="td">{n.college.get(b.collegeId)?.code}</td>}
            {showOwner && <><td className="td">{n.faculty.get(b.responsibleFacultyId)?.name}</td><td className="td">{n.user.get(b.uploaderUserId)?.name}</td></>}
            <td className="td num">{b.totalPages || "—"}</td>
            <td className="td num">{cc.get(b.id) ?? "—"}</td>
            <td className="td"><Status s={b.status} />{(ic.get(b.id) ?? 0) > 0 && <div className="mt-0.5 text-xs text-warn">{ic.get(b.id)} to verify</div>}</td>
            <td className="td whitespace-nowrap">{fmtDate(b.createdAt)}</td>
          </tr>
        );
      })}
    </Table>
  );
}
