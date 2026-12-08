import Link from "next/link";
import { prisma } from "@/lib/db";
import { marksSheet, consolidated } from "@/services/results";
import { Badge, Card, Empty, Notice, Stat, Table, btnClass } from "../ui";
import { ActionButton } from "../client";
import { cn, fmtDateTime } from "@/lib/utils";

type Q = { exam?: string; es?: string; section?: string; view?: string };

/** Subject-wise marks sheets, consolidated marksheet, verification and publication (College Admin; Super Admin per college). */
export async function ResultsAdmin({ collegeId, q, base, canPublish = true }: { collegeId: string; q: Q; base: string; canPublish?: boolean }) {
  const exams = await prisma.examination.findMany({ where: { collegeId }, orderBy: { createdAt: "desc" } });
  if (!exams.length) return <Empty title="No examinations yet" />;
  const exam = exams.find((e) => e.id === q.exam) ?? exams[0];
  const ess = await prisma.examSubject.findMany({ where: { examinationId: exam.id }, orderBy: { examDate: "asc" } });
  const subs = new Map((await prisma.subject.findMany({ where: { id: { in: ess.map((e) => e.subjectId) } } })).map((s) => [s.id, s]));
  const sections = await prisma.section.findMany({ where: { classId: exam.classId }, orderBy: { name: "asc" } });
  const view = q.view === "consolidated" ? "consolidated" : "subject";
  const es = ess.find((e) => e.id === q.es) ?? ess[0];
  const link = (p: Q) => { const m = { exam: exam.id, view, es: es?.id, section: q.section, ...p }; const sp = new URLSearchParams(Object.entries(m).filter(([, v]) => v) as [string, string][]); return `${base}${base.includes("?") ? "&" : "?"}${sp}`; };
  const pill = (on: boolean) => cn("rounded border px-2.5 py-1 text-sm", on ? "border-navy-600 bg-navy-50 font-medium text-navy-700" : "border-line bg-white hover:bg-page");
  const pubs = await prisma.publication.findMany({ where: { examinationId: exam.id }, orderBy: { createdAt: "desc" } });
  const pubUsers = new Map((await prisma.user.findMany({ where: { id: { in: pubs.map((p) => p.byUserId) } } })).map((u) => [u.id, u.name]));
  const scope = { examinationId: exam.id, examSubjectId: view === "subject" ? es?.id : null, sectionId: q.section ?? null };
  const counts = await prisma.result.groupBy({ by: ["status"], where: { examinationId: exam.id, ...(scope.examSubjectId ? { examSubjectId: scope.examSubjectId } : {}), ...(scope.sectionId ? { sectionId: scope.sectionId } : {}) }, _count: true });
  const c = Object.fromEntries(counts.map((x) => [x.status, x._count]));
  const scopeLabel = `${view === "subject" ? subs.get(es.subjectId)?.name : "all subjects"}${q.section ? `, Section ${sections.find((s) => s.id === q.section)?.name}` : ", all sections"}`;
  const dl = (type: string, extra: string) => ["xlsx", "csv", "pdf"].map((f) => <a key={f} className={btnClass("secondary", "sm")} href={`/api/export?type=${type}&${extra}${q.section ? `&sectionId=${q.section}` : ""}&format=${f}`}>{f === "xlsx" ? "Excel" : f.toUpperCase()}</a>);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-ink-muted">Examination:</span>{exams.map((e) => <Link key={e.id} href={link({ exam: e.id, es: undefined })} className={pill(e.id === exam.id)}>{e.name}</Link>)}</div>
      <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-ink-muted">Section:</span><Link href={link({ section: undefined })} className={pill(!q.section)}>All</Link>{sections.map((s) => <Link key={s.id} href={link({ section: s.id })} className={pill(q.section === s.id)}>{s.name}</Link>)}</div>
      <div className="flex flex-wrap gap-1 border-b border-line">
        {ess.map((x) => <Link key={x.id} href={link({ view: "subject", es: x.id })} className={cn("-mb-px border-b-2 px-3 py-2 text-sm", view === "subject" && es.id === x.id ? "border-burgundy-600 font-semibold text-burgundy-700" : "border-transparent text-ink-muted")}>{subs.get(x.subjectId)?.name}</Link>)}
        <Link href={link({ view: "consolidated" })} className={cn("-mb-px border-b-2 px-3 py-2 text-sm", view === "consolidated" ? "border-burgundy-600 font-semibold text-burgundy-700" : "border-transparent text-ink-muted")}>Consolidated marksheet</Link>
      </div>
      {canPublish && (
        <Card title="Verify and publish" sub={`Selection: ${scopeLabel}. Results move Submitted → Verified → Published. Published versions are locked; later changes happen only through re-evaluation and keep every version.`}>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Badge tone="amber">{c.SUBMITTED ?? 0} submitted</Badge><Badge tone="blue">{c.VERIFIED ?? 0} verified</Badge><Badge tone="green">{c.PUBLISHED ?? 0} published</Badge>
            <span className="ml-auto flex gap-2">
              <ActionButton action="verifyResults" payload={scope} label="Verify results" confirm={`Mark the submitted results for ${scopeLabel} as verified? Absent students are included as absent.`} />
              <ActionButton action="publishResults" payload={scope} label="Publish" variant="primary" confirm={`Publish ${c.VERIFIED ?? 0} verified result(s) for ${scopeLabel}? Students' results become final and are locked. Faculty and re-evaluation managers are notified.`} />
            </span>
          </div>
        </Card>
      )}
      {view === "subject" ? <SubjectSheet esId={es.id} section={q.section} dl={dl("marks", `examSubjectId=${es.id}`)} /> : <Consolidated examId={exam.id} section={q.section} dl={dl("consolidated", `examinationId=${exam.id}`)} />}
      <Card title="Publication record" pad={false}>
        <Table head={["When", "Scope", "Results", "By"]} empty="Nothing published yet.">
          {pubs.map((p) => <tr key={p.id}><td className="td">{fmtDateTime(p.createdAt)}</td><td className="td">{p.examSubjectId ? subs.get(ess.find((e) => e.id === p.examSubjectId)?.subjectId ?? "")?.name : "Whole examination"}{p.sectionId ? `, Section ${sections.find((s) => s.id === p.sectionId)?.name}` : ""}</td><td className="td num">{p.count}</td><td className="td">{pubUsers.get(p.byUserId)}</td></tr>)}
        </Table>
      </Card>
    </div>
  );
}

async function SubjectSheet({ esId, section, dl }: { esId: string; section?: string; dl: React.ReactNode }) {
  const s = await marksSheet(esId, section);
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Students" value={s.stats.students} /><Stat label="Evaluated" value={s.stats.evaluated} tone="blue" /><Stat label="Pending" value={s.stats.pending} tone={s.stats.pending ? "amber" : undefined} /><Stat label="Absent" value={s.stats.absent} />
        <Stat label="Passed" value={s.stats.passed} tone="green" /><Stat label="Failed" value={s.stats.failed} tone="red" /><Stat label="Average" value={s.stats.average} hint={`of ${s.examSubject.maxMarks}`} /><Stat label="Highest" value={s.stats.highest} />
      </div>
      <Card title={`Marks sheet — ${s.subject.name} (${s.subject.code})`} sub={`Maximum ${s.examSubject.maxMarks}, pass ${s.examSubject.passMarks}. Pending means not yet evaluated; it is never counted as zero.`} actions={dl} pad={false}>
        <Table head={["Roll No", "Student", "Enrollment", "Sec", ...s.questions, "Total", "Result", "Status"]}>
          {s.rows.map((r) => (
            <tr key={r.studentId}><td className="td">{r.rollNo}</td><td className="td">{r.name}</td><td className="td">{r.enrollmentNo}</td><td className="td">{r.section}</td>
              {s.questions.map((qn) => <td key={qn} className="td num">{r.questionMarks[qn] ?? "—"}</td>)}
              <td className="td num font-semibold">{r.status === "ABSENT" ? "AB" : r.marks ?? "—"}{r.revised && <Badge tone="blue" className="ml-1">revised v{r.version}</Badge>}</td>
              <td className="td">{r.status === "ABSENT" ? <Badge>Absent</Badge> : r.isPass == null ? <Badge>Pending</Badge> : r.isPass ? <Badge tone="green">Pass</Badge> : <Badge tone="error">Fail</Badge>}</td>
              <td className="td"><Badge tone={r.status === "PUBLISHED" ? "green" : r.status === "VERIFIED" ? "blue" : r.status === "SUBMITTED" ? "amber" : "grey"}>{r.status.toLowerCase()}</Badge></td></tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

async function Consolidated({ examId, section, dl }: { examId: string; section?: string; dl: React.ReactNode }) {
  const c = await consolidated(examId, section);
  return (
    <Card title="Consolidated marksheet" sub={`Overall pass: every subject passed and at least ${c.passPct}% in total. F = failed in subject, AB = absent, R = revised after re-evaluation.`} actions={<><a className={btnClass("primary", "sm")} href={`/marksheet?exam=${examId}${section ? `&section=${section}` : ""}`} target="_blank">Print marksheets</a><a className={btnClass("secondary", "sm")} href="/marksheet?sample=1" target="_blank">Sample marksheet</a>{dl}</>} pad={false}>
      {c.rows.some((r) => r.result === "PENDING") && <div className="p-3"><Notice tone="amber">Some subjects are still pending evaluation; those students' overall result stays Pending.</Notice></div>}
      <Table head={["Roll No", "Student", "Sec", ...c.cols.map((x) => `${x.name} (${x.maxMarks})`), "Total", "%", "Result"]}>
        {c.rows.map((r) => (
          <tr key={r.studentId}><td className="td">{r.rollNo}</td><td className="td">{r.name}<div className="text-xs text-ink-muted">{r.enrollmentNo} · <a className="link" href={`/marksheet?exam=${examId}&student=${r.studentId}`} target="_blank">Marksheet</a></div></td><td className="td">{r.section}</td>
            {r.subjects.map((s, i) => <td key={i} className="td num">{s.status === "ABSENT" ? "AB" : s.status === "PENDING" ? <span className="text-ink-muted">Pending</span> : s.status === "NOT_REGISTERED" ? "—" : <span className={s.isPass ? "" : "font-semibold text-bad"}>{s.marks}{!s.isPass && " F"}{s.revised && <sup className="text-navy-600"> R</sup>}</span>}</td>)}
            <td className="td num font-semibold">{r.total ?? "—"}</td><td className="td num">{r.percentage ?? "—"}</td>
            <td className="td">{r.result === "PASS" ? <Badge tone="green">Pass</Badge> : r.result === "FAIL" ? <Badge tone="error">Fail</Badge> : <Badge>Pending</Badge>}</td></tr>
        ))}
      </Table>
    </Card>
  );
}
