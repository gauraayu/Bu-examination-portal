"use client";
import { useState } from "react";
import { toast } from "sonner";
import { act, FileUpload } from "../client";
import { btnClass, Card, Notice } from "../ui";

type Opt = { id: string; label: string };
export type NewBatchOptions = { exams: { id: string; name: string; course?: string; semester?: number; subjects: (Opt & { code?: string; name?: string })[]; sections: Opt[] }[]; faculty?: Opt[]; owner?: string | null };

/** Step 1 of an upload: choose examination, subject and section (and, for admins, the responsible faculty). */
export function NewBatchForm({ options }: { options: NewBatchOptions }) {
  const [exam, setExam] = useState(options.exams[0]?.id ?? "");
  const [subject, setSubject] = useState("");
  const [section, setSection] = useState("");
  const [owner, setOwner] = useState("");
  const [busy, setBusy] = useState(false);
  // Step 1 takes the question paper only; answer sheets (single or bulk) are added on the batch page.
  const kind = "PAPER" as "PAPER" | "SCAN" | "SCAN_SINGLE";
  const [extra, setExtra] = useState<string[]>([]); // further single-student PDFs chosen together
  const [reading, setReading] = useState(false);
  const [auto, setAuto] = useState<{ fileId: string; name: string; kind: "PAPER" | "SCAN" | "SCAN_SINGLE"; found: string[] } | null>(null);
  const [newSubj, setNewSubj] = useState<{ code: string; name: string } | null>(null);
  const [showNewExam, setShowNewExam] = useState(false);
  const [newExam, setNewExam] = useState<{ name: string; course: string; semester: string; year: string | null; subject: string | null; code: string | null; maxMarks: number | null } | null>(null);
  const [added, setAdded] = useState<Record<string, { id: string; label: string }[]>>({});
  const e0 = options.exams.find((x) => x.id === exam);
  const e = e0 ? { ...e0, subjects: [...e0.subjects, ...(added[e0.id] ?? []).filter((a) => !e0.subjects.some((s) => s.id === a.id))] } : undefined;
  // No examination yet: the question paper can still create one (Step 1); the selection form below waits for it.
  const noExams = !options.exams.length;
  return (
    <>
    <Card title="Step 1 · Upload the question paper" sub="The examination, subject and section are read from the paper — you only check them. Answer sheets (single or bulk) are uploaded on the next page." className="mb-4">
      <div className="grid max-w-xl gap-3">
        <FileUpload key={kind} multiple={kind === "SCAN_SINGLE"} folder={kind === "SCAN_SINGLE"} accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff" label={kind === "PAPER" ? "Choose question paper" : kind === "SCAN_SINGLE" ? "Choose answer sheets (PDFs)" : "Choose the bulk PDF"} onUploaded={async (f) => {
          // Several single-student PDFs: the first one is read to fill in the details; the rest are just added to the batch.
          if (kind === "SCAN_SINGLE" && auto?.kind === "SCAN_SINGLE") { setExtra((x) => [...x, f.id]); return; }
          setReading(true);
          try {
            const r = await act<{ target: { examId: string; examSubjectId: string | null; sectionId: string | null; found: string[] } | null; newSubject: { code: string | null; name: string | null } | null; newExam: { name: string; course: string; semester: string; year: string | null; subject: string | null; code: string | null; maxMarks: number | null } | null }>("detectUploadTarget", { fileId: f.id, kind: kind === "PAPER" ? "PAPER" : "SCAN" });
            setNewExam(r.newExam ?? null); setShowNewExam(!r.target && !!r.newExam);
            const t = r.target;
            setAuto({ fileId: f.id, name: f.fileName ?? "file", kind, found: t?.found ?? [] });
            setNewSubj(r.newSubject ? { code: r.newSubject.code ?? "", name: r.newSubject.name ?? "" } : null);
            if (r.newSubject) { if (t) { setExam(t.examId); setSection(t.sectionId ?? ""); } setSubject(""); toast.info("This subject is not in the examination yet — check it and click Add subject"); return; }
            if (!t) { toast.warning("Could not read the examination or subject from this file. Please choose them below."); return; }
            setExam(t.examId); setSubject(t.examSubjectId ?? ""); setSection(t.sectionId ?? "");
            toast.success(t.examSubjectId ? "Examination and subject filled in — please check" : "Examination filled in — please choose the subject");
          } catch (x) { toast.error((x as Error).message); } finally { setReading(false); }
        }} />
        {reading && <p className="text-sm text-ink-muted">Reading the file…</p>}
        {newExam && !reading && auto && !showNewExam && auto.kind === "PAPER" && (
          <p className="text-[13px]">Not the right examination? <button type="button" className="link font-semibold" onClick={() => setShowNewExam(true)}>Add this paper as a new examination and subject</button></p>
        )}
        {newExam && showNewExam && !reading && auto && (
          <div className="rounded border border-navy-200 bg-navy-50 p-3 text-sm">
            <p className="mb-1"><b>New examination found on the paper</b> — it is not in the portal yet.</p>
            <ul className="mb-2 list-disc pl-5 text-[13px]">
              <li>Examination: <b>{newExam.name}</b></li>
              <li>Course: {newExam.course} · {newExam.semester}{newExam.year ? ` · ${newExam.year}` : ""}</li>
              {newExam.subject && <li>Paper: {newExam.subject}{newExam.code ? ` (${newExam.code})` : ""}{newExam.maxMarks ? ` · maximum ${newExam.maxMarks} marks` : ""}</li>}
            </ul>
            <button type="button" className={btnClass("primary", "sm")} disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                const c = await act<{ examSubjectId: string; sectionId: string; message: string }>("createExamFromPaper", { fileId: auto.fileId });
                toast.success(c.message);
                const b = await act<{ id: string }>("createBatch", { examSubjectId: c.examSubjectId, sectionId: c.sectionId, responsibleFacultyId: owner || undefined });
                await act("uploadPaper", { examSubjectId: c.examSubjectId, fileId: auto.fileId, batchId: b.id });
                window.location.href = `/upload/${b.id}?step=2`;
              } catch (x) { toast.error((x as Error).message); setBusy(false); }
            }}>Create examination and continue</button>
            <p className="mt-1 text-[12px] text-ink-muted">If another teacher already created this examination for a different subject, it is reused — nothing is duplicated.</p>
          </div>
        )}
        {newSubj && !reading && !showNewExam && (
          <div className="rounded border border-warn/40 bg-warn-bg p-3 text-sm">
            <p className="mb-2"><b>New subject found on the paper.</b> It is not part of the examination yet. Check the code and name, choose the examination, then add it — it is saved for future uploads too.</p>
            <div className="mb-2 grid gap-2 sm:grid-cols-[8rem_1fr]">
              <input className="field" aria-label="Subject code" placeholder="Code (e.g. BOT-301)" value={newSubj.code} onChange={(x) => setNewSubj({ ...newSubj, code: x.target.value })} />
              <input className="field" aria-label="Subject name" placeholder="Subject name" value={newSubj.name} onChange={(x) => setNewSubj({ ...newSubj, name: x.target.value })} />
            </div>
            <button type="button" className={btnClass("primary", "sm")} disabled={busy || !exam || (!newSubj.code.trim() && !newSubj.name.trim())} onClick={async () => {
              setBusy(true);
              try {
                const r = await act<{ examSubjectId: string; label: string; message: string }>("addSubjectFromPaper", { examinationId: exam, code: newSubj.code || null, name: newSubj.name || null });
                setAdded((m) => ({ ...m, [exam]: [...(m[exam] ?? []), { id: r.examSubjectId, label: r.label }] }));
                setSubject(r.examSubjectId); setNewSubj(null); toast.success(r.message);
              } catch (x) { toast.error((x as Error).message); } finally { setBusy(false); }
            }}>Add subject to {options.exams.find((x) => x.id === exam)?.name ?? "the examination"}</button>
          </div>
        )}
        {auto && !reading && !newSubj && !showNewExam && (
          auto.found.length
            ? <Notice tone="green">{extra.length ? `${extra.length + 1} answer sheets chosen. ` : ""}Found in <b>{auto.name}</b>: {auto.found.join(", ")}. Check the choices below{!section ? " and choose the section" : ""}. The file will be added to the batch automatically.</Notice>
            : <Notice tone="amber">Nothing could be read from <b>{auto.name}</b>. Choose the examination, subject and section below. The file will still be added to the batch.</Notice>
        )}
      </div>
    </Card>
    <Card title="Examination, subject and section" sub="One batch holds the answer sheets of one subject for one class section.">
      <form className="grid max-w-xl gap-4" onSubmit={async (ev) => {
        ev.preventDefault(); setBusy(true);
        try {
          const b = await act<{ id: string }>("createBatch", { examSubjectId: subject, sectionId: section, responsibleFacultyId: owner || undefined });
          if (auto) {
            try {
              if (auto.kind === "PAPER") await act("uploadPaper", { examSubjectId: subject, fileId: auto.fileId, batchId: b.id });
              else for (const id of [auto.fileId, ...extra]) await act("addBatchFile", { batchId: b.id, fileId: id, kind: auto.kind === "SCAN_SINGLE" ? "SCAN_SINGLE" : "SCAN" });
            } catch (x) { toast.error(`The batch was created, but the file could not be added: ${(x as Error).message}`); }
          }
          window.location.href = `/upload/${b.id}?step=2`;
        }
        catch (x) { toast.error((x as Error).message); setBusy(false); }
      }}>
        {noExams && <Notice tone="amber">There is no examination in your college yet. Upload the question paper above — the examination and subject are created from it — or ask the college administrator.</Notice>}
        {!noExams && <>
        <div><label className="label" htmlFor="exam">Examination</label><select id="exam" className="field" value={exam} onChange={(x) => { setExam(x.target.value); setSubject(""); setSection(""); }}>{options.exams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>
        <div><label className="label" htmlFor="subj">Subject</label><select id="subj" className="field" required value={subject} onChange={(x) => setSubject(x.target.value)}><option value="">Select…</option>{e?.subjects.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></div>
        </>}
        {!noExams && <div><label className="label" htmlFor="sec">Class section</label><select id="sec" className="field" required value={section} onChange={(x) => setSection(x.target.value)}><option value="">Select…</option>{e?.sections.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></div>}
        {options.faculty && <div><label className="label" htmlFor="own">Responsible faculty</label><select id="own" className="field" required value={owner} onChange={(x) => setOwner(x.target.value)}><option value="">Select…</option>{options.faculty.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select><p className="mt-1 text-xs text-ink-muted">The batch belongs to this teacher; they can never be its evaluator.</p></div>}
        {options.owner && <p className="text-sm text-ink-muted">Responsible faculty: <b className="text-ink">{options.owner}</b></p>}
        {!noExams && <div><button className={btnClass("primary")} disabled={busy || !subject || !section}>{busy ? "Creating…" : "Continue to upload"}</button></div>}
      </form>
    </Card>
    </>
  );
}
