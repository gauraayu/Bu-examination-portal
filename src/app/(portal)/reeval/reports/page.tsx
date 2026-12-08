import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { Card, PageHeader, Stat, Table } from "@/components/ui";
import { round2 } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["REEVAL_MANAGER", "COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const reqs = await prisma.reevalRequest.findMany({ where: u.role === "SUPER_ADMIN" ? {} : { collegeId: u.collegeId! } });
  const ess = new Map((await prisma.examSubject.findMany({ where: { id: { in: reqs.map((r) => r.examSubjectId) } } })).map((e) => [e.id, e]));
  const subs = new Map((await prisma.subject.findMany({ where: { id: { in: [...ess.values()].map((e) => e.subjectId) } } })).map((s) => [s.id, s]));
  const decided = reqs.filter((r) => r.status === "DECIDED");
  const bySubject = [...new Set(reqs.map((r) => ess.get(r.examSubjectId)!.subjectId))].map((sid) => {
    const rs = reqs.filter((r) => ess.get(r.examSubjectId)!.subjectId === sid); const d = rs.filter((r) => r.status === "DECIDED");
    const changes = d.map((r) => (r.finalMarks ?? 0) - r.originalMarks);
    return { name: subs.get(sid)?.name, total: rs.length, decided: d.length, increased: changes.filter((x) => x > 0).length, decreased: changes.filter((x) => x < 0).length, avg: changes.length ? round2(changes.reduce((a, b) => a + b, 0) / changes.length) : 0 };
  });
  return (
    <>
      <PageHeader title="Re-evaluation reports" />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Requests" value={reqs.length} /><Stat label="Decided" value={decided.length} tone="green" /><Stat label="Marks increased" value={decided.filter((r) => (r.finalMarks ?? 0) > r.originalMarks).length} tone="blue" /><Stat label="Marks decreased" value={decided.filter((r) => (r.finalMarks ?? 0) < r.originalMarks).length} tone="red" />
      </div>
      <Card title="By subject" pad={false}>
        <Table head={["Subject", "Requests", "Decided", "Increased", "Decreased", "Average change"]}>{bySubject.map((s) => <tr key={s.name}><td className="td">{s.name}</td><td className="td num">{s.total}</td><td className="td num">{s.decided}</td><td className="td num">{s.increased}</td><td className="td num">{s.decreased}</td><td className="td num">{s.avg > 0 ? "+" : ""}{s.avg}</td></tr>)}</Table>
      </Card>
    </>
  );
}
