import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { schemesToReview } from "@/server/schemes-review";
import { Badge, Card, PageHeader, Table, btnClass } from "@/components/ui";
import { fmtDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";
export const metadata = { title: "Marking schemes to review" };

export default async function Page() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  const { pending, replaced } = await schemesToReview(u.collegeId!);
  const row = (r: (typeof pending)[number], old = false) => (
    <tr key={r.id}>
      <td className="td"><div className="font-medium">{r.subject}</div><div className="text-[12px] text-ink-muted">{r.exam}</div></td>
      <td className="td text-[13px]">{r.uploadedBy}<div className="text-[12px] text-ink-muted">{fmtDateTime(r.uploadedAt)}</div></td>
      <td className="td text-[13px]">
        {r.questions === 0 ? <Badge tone="error">No questions read</Badge>
          : r.missingMarks ? <Badge tone="amber">{r.missingMarks} question{r.missingMarks > 1 ? "s" : ""} without marks</Badge>
          : r.notes ? <Badge tone="amber">{r.notes} point{r.notes > 1 ? "s" : ""} to check</Badge>
          : <Badge tone="green">Marks complete — just approve</Badge>}
        <div className="mt-1 text-[12px] text-ink-muted">{r.questions} question{r.questions === 1 ? "" : "s"} and parts read</div>
      </td>
      <td className="td text-[13px]">{r.batches.length ? r.batches.map((b) => <div key={b.id}>{b.code}</div>) : <span className="text-ink-muted">{old ? "Replaced by an approved paper" : "Not chosen by a batch yet"}</span>}</td>
      <td className="td text-right"><Link className={old ? "link" : btnClass("primary", "sm")} href={`/papers/${r.id}?from=schemes`}>{old ? "Open" : "Review"}</Link></td>
    </tr>
  );
  return (
    <>
      <PageHeader title="Marking schemes to review" sub="Question papers whose questions and marks need a check before their batches can be evaluated." back={{ href: "/admin", label: "Dashboard" }} />
      <Card pad={false} title={`Waiting for review (${pending.length})`}>
        <Table head={["Subject", "Uploaded by", "What needs checking", "Used by batch", ""]} empty="Nothing to review — every marking scheme in use is approved.">
          {pending.map((r) => row(r))}
        </Table>
      </Card>
      {replaced.length > 0 && (
        <div className="mt-5">
          <Card pad={false} title={`Old uploads, already replaced (${replaced.length})`} sub="These subjects already have an approved marking scheme, and no batch uses these papers. Nothing to do.">
            <Table head={["Subject", "Uploaded by", "What needs checking", "Used by batch", ""]}>{replaced.map((r) => row(r, true))}</Table>
          </Card>
        </div>
      )}
    </>
  );
}
