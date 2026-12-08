import { requireUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { consolidated } from "@/services/results";
import { forbidden, notFound } from "@/lib/errors";
import { PrintButton } from "./print-button";

export const dynamic = "force-dynamic";
export const metadata = { title: "Statement of Marks" };

const fmt = (d: Date) => d.toLocaleDateString("en-IN", { day: "2-digit", month: "long", year: "numeric" });

/**
 * Printable statement of marks (marksheet) with the Barkatullah University logo — one A4 page per student.
 * ?exam=<id>[&section=<id>][&student=<id>]. College Admin (own college) and Super Admin.
 * Results not yet published are printed as PROVISIONAL.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ exam?: string; section?: string; student?: string; sample?: string }> }) {
  const user = await requireUser(["COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const q = await searchParams;
  if (q.sample) return <Sheet {...sampleData()} />;
  if (!q.exam) throw notFound();
  const exam = await prisma.examination.findUnique({ where: { id: q.exam } });
  if (!exam) throw notFound();
  if (user.role !== "SUPER_ADMIN" && user.collegeId !== exam.collegeId) throw forbidden();
  const [college, klass, c, published] = await Promise.all([
    prisma.college.findUniqueOrThrow({ where: { id: exam.collegeId } }),
    prisma.classGroup.findUnique({ where: { id: exam.classId } }),
    consolidated(exam.id, q.section || null),
    prisma.result.findMany({ where: { examinationId: exam.id, status: "PUBLISHED" }, select: { studentId: true, examSubjectId: true } }),
  ]);
  const pub = new Set(published.map((p) => `${p.studentId}:${p.examSubjectId}`));
  const rows = q.student ? c.rows.filter((r) => r.studentId === q.student) : c.rows;
  return (
    <Sheet
      collegeName={college.name}
      exam={{ name: exam.name, session: exam.session, semester: String(exam.semester) }}
      className={klass?.name ?? "—"}
      passPct={c.passPct}
      cols={c.cols}
      rows={rows}
      isFinal={(r) => c.cols.every((col, i) => r.subjects[i].status === "NOT_REGISTERED" || r.subjects[i].status === "ABSENT" || pub.has(`${r.studentId}:${col.examSubjectId}`))}
    />
  );
}

type Col = { examSubjectId: string; code: string; name: string; maxMarks: number; passMarks: number };
type Subj = { status: string; marks?: number | null; revised?: boolean; isPass?: boolean | null };
type Row = { studentId: string; name: string; rollNo: string; enrollmentNo: string; section: string; subjects: Subj[]; max: number; total: number | null; percentage: number | null; result: string };
type SheetProps = { collegeName: string; exam: { name: string; session: string; semester: string }; className: string; passPct: number; cols: Col[]; rows: Row[]; isFinal: (r: Row) => boolean; sample?: boolean };

/** Dummy marksheet (5 subjects, made-up student) — a template to show the layout. Not linked to any real record. */
function sampleData(): SheetProps {
  const subjects: [string, string, number][] = [["PHY-301", "Physics", 72], ["CHE-302", "Chemistry", 65], ["MAT-303", "Mathematics", 81], ["ENG-304", "English Language", 58], ["CSC-305", "Computer Science", 77]];
  const cols = subjects.map(([code, name], i) => ({ examSubjectId: `s${i}`, code, name, maxMarks: 100, passMarks: 33 }));
  const total = subjects.reduce((a, [, , m]) => a + m, 0);
  return {
    sample: true,
    collegeName: "Sample College of Science, Bhopal",
    exam: { name: "B.Sc. Semester III Examination, November 2026", session: "2026-27", semester: "III" },
    className: "B.Sc. (PCM) Second Year",
    passPct: 40,
    cols,
    rows: [{ studentId: "sample", name: "Sample Student Name", rollNo: "0000000000", enrollmentNo: "BU00SC0000", section: "A", max: 500, total, percentage: Math.round((total / 500) * 10000) / 100, result: "PASS", subjects: subjects.map(([, , m]) => ({ status: "EVALUATED", marks: m, revised: false, isPass: m >= 33 })) }],
    isFinal: () => true,
  };
}

function Sheet({ collegeName, exam, className, passPct, cols, rows, isFinal, sample }: SheetProps) {
  const today = fmt(new Date());
  const c = { cols, passPct };
  const college = { name: collegeName };
  const klass = { name: className };
  return (
    <div className="ms-root">
      <div className="ms-toolbar">
        <span>{sample ? "Sample marksheet (dummy data)" : `${rows.length} marksheet${rows.length === 1 ? "" : "s"} · ${exam.name}`}</span>
        <PrintButton />
      </div>
      {!rows.length && <p className="ms-empty">No students found for this selection.</p>}
      {rows.map((r) => {
        const final = isFinal(r);
        return (
          <section key={r.studentId} className="ms-page">
            <img src="/brand/bu-logo.png" alt="" className="ms-watermark" aria-hidden />
            <div className="ms-head">
              <img src="/brand/bu-logo.png" alt="Barkatullah University logo" className="ms-logo" />
              <div className="ms-title">
                <div className="ms-hi">बरकतउल्ला विश्वविद्यालय, भोपाल</div>
                <div className="ms-uni">Barkatullah University, Bhopal</div>
                <div className="ms-college">{college.name}</div>
                <div className="ms-doc">Statement of Marks</div>
              </div>
            </div>
            {sample && <div className="ms-provisional">SAMPLE — dummy data for illustration only</div>}
            {!final && <div className="ms-provisional">Provisional — results not yet published</div>}
            <div className="ms-exam">{exam.name} · Session {exam.session}</div>
            <table className="ms-info">
              <tbody>
                <tr><th>Name of Student</th><td colSpan={3}><b>{r.name}</b></td></tr>
                <tr><th>Roll Number</th><td>{r.rollNo}</td><th>Enrollment Number</th><td>{r.enrollmentNo}</td></tr>
                <tr><th>Class</th><td>{klass.name}</td><th>Section · Semester</th><td>{r.section} · {exam.semester}</td></tr>
              </tbody>
            </table>
            <table className="ms-marks">
              <thead><tr><th>S.No.</th><th>Code</th><th>Subject</th><th>Max. Marks</th><th>Min. Marks</th><th>Marks Obtained</th><th>Result</th></tr></thead>
              <tbody>
                {c.cols.map((col, i) => {
                  const s = r.subjects[i];
                  if (s.status === "NOT_REGISTERED") return null;
                  const obt = s.status === "ABSENT" ? "AB" : s.status === "PENDING" ? "—" : `${s.marks}${s.revised ? " *" : ""}`;
                  const res = s.status === "ABSENT" ? "Absent" : s.status === "PENDING" ? "Pending" : s.isPass ? "Pass" : "Fail";
                  return <tr key={col.examSubjectId}><td>{i + 1}</td><td>{col.code}</td><td className="l">{col.name}</td><td>{col.maxMarks}</td><td>{col.passMarks}</td><td className="b">{obt}</td><td className={res === "Fail" || res === "Absent" ? "bad" : ""}>{res}</td></tr>;
                })}
              </tbody>
              <tfoot>
                <tr><td colSpan={3} className="l">Grand Total</td><td>{r.max}</td><td></td><td className="b">{r.total ?? "—"}</td><td></td></tr>
              </tfoot>
            </table>
            <div className="ms-summary">
              <div><span>Percentage</span><b>{r.percentage != null ? `${r.percentage}%` : "—"}</b></div>
              <div><span>Result</span><b className={r.result === "FAIL" ? "bad" : r.result === "PASS" ? "good" : ""}>{r.result === "PASS" ? "PASS" : r.result === "FAIL" ? "FAIL" : "PENDING"}</b></div>
              <div><span>Minimum overall</span><b>{c.passPct}%</b></div>
            </div>
            <p className="ms-notes">AB = Absent · * = revised after re-evaluation · Overall pass requires a pass in every subject and at least {c.passPct}% in total. This is a computer-generated statement from the Digital Copy Evaluation Portal.</p>
            <div className="ms-sign">
              <div><span className="ms-date">Date of issue: {today}</span></div>
              <div className="ms-sig">Prepared by</div>
              <div className="ms-sig">Checked by</div>
              <div className="ms-sig">Controller of Examinations</div>
            </div>
          </section>
        );
      })}
      <style>{CSS}</style>
    </div>
  );
}

const CSS = `
.ms-root{background:#eceae6;min-height:100vh;padding:24px 0;font-family:Georgia,'Times New Roman',serif;color:#1d1d1d}
.ms-toolbar{max-width:210mm;margin:0 auto 16px;display:flex;justify-content:space-between;align-items:center;font:14px system-ui,sans-serif;color:#444}
.ms-empty{text-align:center;font:15px system-ui,sans-serif}
.ms-page{position:relative;overflow:hidden;width:210mm;height:297mm;margin:0 auto 20px;background:#fff;padding:14mm 16mm;box-sizing:border-box;border:1px solid #d8d2cc;box-shadow:0 1px 3px rgba(0,0,0,.08);page-break-after:always;break-after:page}
.ms-page:before{content:"";position:absolute;inset:7mm;border:2px solid #7a1f2b;outline:1px solid #c9a96a;outline-offset:-5px;pointer-events:none}
.ms-page:last-of-type{page-break-after:auto;break-after:auto}
.ms-watermark{position:absolute;left:50%;top:52%;width:105mm;transform:translate(-50%,-50%);opacity:.06;pointer-events:none}
.ms-head{position:relative;display:flex;align-items:center;gap:14px;border-bottom:2px solid #7a1f2b;padding-bottom:10px}
.ms-logo{width:26mm;height:auto}
.ms-title{flex:1;text-align:center}
.ms-hi{font-size:15px;color:#7a1f2b}
.ms-uni{font-size:24px;font-weight:700;color:#7a1f2b;letter-spacing:.3px}
.ms-college{font-size:14px;margin-top:2px}
.ms-doc{display:inline-block;margin-top:8px;padding:3px 18px;border:1px solid #7a1f2b;background:#fbf3f3;font-size:15px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:#7a1f2b}
.ms-provisional{position:relative;margin:10px 0 0;text-align:center;font:600 12px system-ui,sans-serif;color:#9a5b00;background:#fff6e5;border:1px solid #f0d49a;padding:4px}
.ms-exam{position:relative;text-align:center;font-size:15px;font-weight:700;margin:12px 0 10px}
.ms-info,.ms-marks{position:relative;width:100%;border-collapse:collapse;font-size:13.5px}
.ms-info th,.ms-info td{border:1px solid #bfb5ad;padding:6px 8px;text-align:left}
.ms-info th{width:22%;background:#fbf3f3;font-weight:600;color:#5a1620}
.ms-marks{margin-top:14px}
.ms-marks th{background:#7a1f2b;color:#fff;font-weight:600;padding:7px 6px;border:1px solid #7a1f2b;font-size:12.5px}
.ms-marks td{border:1px solid #bfb5ad;padding:7px 6px;text-align:center}
.ms-marks tbody tr:nth-child(even) td{background:#fcf8f6}
.ms-marks td.l{text-align:left}
.ms-marks td.b{font-weight:700}
.ms-marks tfoot td{background:#fbf3f3;font-weight:700;border-top:2px solid #7a1f2b}
.bad{color:#a31d24}.good{color:#1f6b35}
.ms-summary{position:relative;display:flex;gap:12px;margin-top:14px}
.ms-summary div{flex:1;border:1px solid #bfb5ad;background:#fbf3f3;padding:8px 10px;display:flex;justify-content:space-between;align-items:center;font-size:13.5px}
.ms-summary b{font-size:16px}
.ms-notes{position:relative;margin-top:12px;font:11.5px system-ui,sans-serif;color:#555;line-height:1.5}
.ms-sign{position:absolute;left:16mm;right:16mm;bottom:18mm;display:grid;grid-template-columns:1.3fr 1fr 1fr 1.3fr;gap:16px;align-items:end;font-size:12.5px}
.ms-sig{border-top:1px solid #333;padding-top:5px;text-align:center}
.ms-date{font-size:12.5px}
@page{size:A4;margin:0}
@media print{.ms-root{background:#fff;padding:0}.ms-toolbar{display:none}.ms-page{margin:0;border:none;box-shadow:none}}
`;
