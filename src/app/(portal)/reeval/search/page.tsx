import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { reevalCandidatesForResult, searchStudents, studentSubjects } from "@/services/reeval";
import { Badge, Card, Empty, PageHeader, Status, Table, btnClass } from "@/components/ui";
import { ActionButton } from "@/components/client";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; cls?: string; subject?: string; student?: string }> }) {
  const u = await requireUser(["REEVAL_MANAGER", "COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const sp = await searchParams;
  const collegeId = u.collegeId ?? undefined;
  const [classes, subjects] = await Promise.all([prisma.classGroup.findMany({ where: collegeId ? { collegeId } : {} }), prisma.subject.findMany({ where: collegeId ? { collegeId } : {}, orderBy: { code: "asc" } })]);
  const searched = true; // every student is listed; the filters only narrow the list
  const list = await searchStudents(u, { text: sp.q, classId: sp.cls, subjectId: sp.subject });
  const student = sp.student ? await prisma.student.findUnique({ where: { id: sp.student } }) : null;
  const subs = student && (u.role === "SUPER_ADMIN" || student.collegeId === u.collegeId) ? await studentSubjects(student.id) : [];
  const canRaise = u.role !== "REEVAL_MANAGER";
  const teachers = new Map(await Promise.all(subs.filter((s) => s.canRequest && canRaise).map(async (s) => [s.resultId, (await reevalCandidatesForResult(s.resultId)).filter((c) => c.eligible)] as const)));
  const base = { ...(sp.q ? { q: sp.q } : {}), ...(sp.cls ? { cls: sp.cls } : {}), ...(sp.subject ? { subject: sp.subject } : {}) };
  const open = (id: string) => `/reeval/search?${new URLSearchParams({ ...base, student: id })}`;
  const close = `/reeval/search${Object.keys(base).length ? `?${new URLSearchParams(base)}` : ""}`;
  return (
    <>
      <PageHeader title="Re-evaluation — students" sub="Students with published results. Click a student to see their subjects and raise re-evaluation (College Admin only)." actions={<Link className={btnClass("secondary", "sm")} href="/reeval/requests">Re-evaluation requests</Link>} />
      <Card className="mb-4">
        <form className="grid gap-3 md:grid-cols-[2fr_1fr_1fr_auto]" method="get">
          <input name="q" defaultValue={sp.q} className="field" placeholder="Name, roll number or enrolment number" aria-label="Search text" />
          <select name="cls" defaultValue={sp.cls} className="field" aria-label="Class"><option value="">Any class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select name="subject" defaultValue={sp.subject} className="field" aria-label="Subject"><option value="">Any subject</option>{subjects.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}</select>
          <button className={btnClass("blue")}>Search</button>
        </form>
      </Card>
      {searched && (
        <Card title={`${list.length} student${list.length === 1 ? "" : "s"}`} className="mb-4" pad={false}>
          <Table head={["Roll No", "Enrollment No", "Name", ""]} empty="No student matches.">
            {list.map((s) => <tr key={s.id}><td className="td">{s.rollNo}</td><td className="td">{s.enrollmentNo}</td><td className="td"><Link className="link font-medium" href={open(s.id)} scroll={false}>{s.name}</Link></td><td className="td text-right"><Link className="link" href={open(s.id)} scroll={false}>View subjects</Link></td></tr>)}
          </Table>
        </Card>
      )}
      {student && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 pt-16" role="dialog" aria-modal="true" aria-label={`Subjects of ${student.name}`}>
        <Link href={close} scroll={false} className="fixed inset-0 -z-10" aria-label="Close" />
        <div className="w-full max-w-4xl">
        <Card title={`${student.name} — ${student.rollNo}`} sub={`Enrollment ${student.enrollmentNo}`} pad={false} actions={<Link href={close} scroll={false} className={btnClass("secondary", "sm")}>Close ✕</Link>}>
          {subs.length === 0 ? <div className="p-4"><Empty title="No published result yet" /></div> : (
            <Table head={["Examination", "Subject", "Marks", "Result status", ""]}>
              {subs.map((s) => (
                <tr key={s.resultId}><td className="td">{s.exam}</td><td className="td">{s.subject} <span className="text-ink-muted">({s.code})</span></td><td className="td num">{s.isAbsent ? "AB" : s.marks ?? "—"} / {s.maxMarks}{s.revised && <Badge tone="blue" className="ml-1">revised</Badge>}</td><td className="td"><Status s={s.status} /></td>
                  <td className="td text-right">{s.openRequest ? <Link className="link" href={`/reeval/requests/${s.openRequest.id}`}>{s.openRequest.code} ({s.openRequest.status.toLowerCase().replace(/_/g, " ")})</Link> : s.canRequest && canRaise ? <ActionButton action="raiseReeval" payload={{ resultId: s.resultId }} label="Re-Evaluate" variant="primary" title={`Request re-evaluation — ${s.subject}`} fields={[{ name: "reason", label: "Reason", type: "textarea", required: true }, { name: "supportingFileId", label: "Supporting document (optional)", type: "file", accept: ".pdf,.jpg,.jpeg,.png" }, { name: "assignTo", label: "Assign re-evaluation to", type: "select", defaultValue: "AUTO", options: [{ value: "AUTO", label: "Automatic — least busy eligible teacher" }, ...(teachers.get(s.resultId) ?? []).map((t) => ({ value: t.facultyId, label: `${t.name} (${t.employeeId}) — ${t.load} copies now` })), { value: "LATER", label: "Assign later" }], hint: (teachers.get(s.resultId) ?? []).length ? "The first evaluator, the uploader and the batch owner are not listed." : "No eligible teacher right now — the request will wait for assignment." }, { name: "deadline", label: "Deadline (optional — default from settings)", type: "date" }]} /> : <span className="text-xs text-ink-muted">{u.role === "REEVAL_MANAGER" && s.canRequest ? "Only the College Admin can raise" : s.why || "Not available"}</span>}</td></tr>
              ))}
            </Table>
          )}
        </Card>
        </div>
        </div>
      )}
    </>
  );
}