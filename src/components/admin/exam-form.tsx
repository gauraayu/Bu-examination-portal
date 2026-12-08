"use client";
import { useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { act, Dialog } from "../client";
import { btnClass } from "../ui";

type O = { value: string; label: string };
type Row = { subjectId: string; examDate: string; maxMarks: string; passMarks: string; deadline: string };

export function ExamForm({ classes, subjects, collegeId }: { classes: O[]; subjects: O[]; collegeId?: string }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ name: "", type: "End Semester (Main)", session: "2026-27", classId: "" });
  const [rows, setRows] = useState<Row[]>([{ subjectId: "", examDate: "", maxMarks: "100", passMarks: "35", deadline: "" }]);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const upd = (i: number, p: Partial<Row>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  return (
    <>
      <button className={btnClass("primary")} onClick={() => setOpen(true)}>Create examination</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Create examination" wide>
        <form className="space-y-3" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          try { await act("createExam", { ...f, collegeId, subjects: rows.map((r) => ({ ...r, maxMarks: Number(r.maxMarks), passMarks: Number(r.passMarks) })) }); toast.success("Examination created"); setOpen(false); router.refresh(); }
          catch (x) { toast.error((x as Error).message); } setBusy(false);
        }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2"><label className="label">Examination name</label><input className="field" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="B.Sc. Semester III Examination, November 2026" /></div>
            <div><label className="label">Type</label><input className="field" required value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} /></div>
            <div><label className="label">Session</label><input className="field" required value={f.session} onChange={(e) => setF({ ...f, session: e.target.value })} /></div>
            <div className="sm:col-span-2"><label className="label">Class (course, branch, semester)</label><select className="field" required value={f.classId} onChange={(e) => setF({ ...f, classId: e.target.value })}><option value="">Select…</option>{classes.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select></div>
          </div>
          <div>
            <p className="label">Subjects</p>
            <div className="space-y-2">
              {rows.map((r, i) => (
                <div key={i} className="grid grid-cols-2 gap-2 rounded border border-line p-2 sm:grid-cols-6">
                  <select className="field col-span-2" required value={r.subjectId} onChange={(e) => upd(i, { subjectId: e.target.value })} aria-label="Subject"><option value="">Subject…</option>{subjects.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select>
                  <input className="field" type="date" required value={r.examDate} onChange={(e) => upd(i, { examDate: e.target.value })} aria-label="Exam date" title="Exam date" />
                  <input className="field" type="number" required value={r.maxMarks} onChange={(e) => upd(i, { maxMarks: e.target.value })} aria-label="Maximum marks" title="Maximum marks" />
                  <input className="field" type="number" required value={r.passMarks} onChange={(e) => upd(i, { passMarks: e.target.value })} aria-label="Pass marks" title="Pass marks" />
                  <input className="field" type="date" required value={r.deadline} onChange={(e) => upd(i, { deadline: e.target.value })} aria-label="Evaluation deadline" title="Evaluation deadline" />
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-ink-muted">Each row: subject · exam date · maximum marks · pass marks · evaluation deadline</p>
            <button type="button" className={`${btnClass("ghost", "sm")} mt-1`} onClick={() => setRows([...rows, { ...rows[rows.length - 1], subjectId: "" }])}>+ Add subject</button>
          </div>
          <div className="flex justify-end gap-2"><button type="button" className={btnClass("secondary")} onClick={() => setOpen(false)}>Cancel</button><button className={btnClass("primary")} disabled={busy}>Create</button></div>
        </form>
      </Dialog>
    </>
  );
}
