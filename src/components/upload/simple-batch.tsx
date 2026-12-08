"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, FileText, Users, ClipboardList, Loader2 } from "lucide-react";
import type { WizardData } from "@/server/batch-view";
import { ActionButton, AutoRefresh, FileUpload, act } from "../client";
import { Badge, Card, Notice, Progress, Stat, Status, btnClass } from "../ui";
import { cn, fmtDateTime, humanize } from "@/lib/utils";
import { PaperReading } from "./wizard";

/**
 * The simple upload screen: three upload areas → one "Process Documents" button → one summary with three tabs
 * → one "Submit Batch for Evaluation" button. Every technical step (reading, separation, matching, student
 * creation, hiding names) runs by itself in the background. The detailed tools stay under "Advanced view".
 */
export function SimpleBatch({ data: d, back }: { data: WizardData; back: string }) {
  const s = d.batch.status;
  const scans = d.files.filter((f) => f.kind === "SCAN" || f.kind === "SCAN_SINGLE" || f.kind === "REPLACEMENT");
  const regs = d.files.filter((f) => f.kind === "MAPPING");
  const paperBusy = !!d.paper && (d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING");
  const jobBusy = !!d.job && (d.job.status === "QUEUED" || d.job.status === "RUNNING");
  const busy = jobBusy || s === "PROCESSING" || s === "MASKING" || paperBusy;
  const advanced = `/upload/${d.batch.id}?advanced=1`;
  const draft = s === "DRAFT";
  const submitted = ["SUBMITTED", "ASSIGNED", "IN_EVALUATION", "EVALUATED"].includes(s);
  const failed = d.job?.status === "FAILED" && (s === "DRAFT" || s === "PROCESSING");

  return (
    <div className="mx-auto max-w-5xl">
      <AutoRefresh active={busy} every={2500} />
      <div className="flex items-center justify-between gap-3">
        <Link href={back} className="text-[13px] text-navy-600 hover:underline">← Batches</Link>
        <Link href={advanced} className="text-[13px] text-ink-muted hover:underline">Advanced view</Link>
      </div>
      <div className="mb-5 mt-1 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{d.subject.name} ({d.subject.code}) · Section {d.section}</h1>
          <p className="mt-0.5 text-sm text-ink-muted">{d.exam.name} · Faculty: <b className="font-medium text-ink">{d.owner}</b> · Batch {d.batch.code}</p>
        </div>
        <Status s={s} />
      </div>
      {!d.canEdit && <div className="mb-4"><Notice>You can view this batch. Only its uploader, its faculty member and the college administrator can change it.</Notice></div>}

      <Steps current={draft ? 0 : submitted ? 3 : 1} />

      {draft && !jobBusy && <UploadAreas d={d} scans={scans} regs={regs} />}
      {failed && d.job && (
        <div className="mt-4"><Notice tone="error" title="Processing stopped">{d.job.error ?? "Something went wrong."}<div className="mt-2"><ActionButton action="retryJob" payload={{ jobId: d.job.id }} label="Try again" /></div></Notice></div>
      )}
      {(s === "PROCESSING" || (draft && jobBusy)) && <Working d={d} />}
      {(s === "VERIFICATION" || s === "MASKING" || s === "READY") && <Review d={d} />}
      {submitted && (
        <div className="mt-4"><Notice tone="green" title="Batch submitted for evaluation">Submitted on {fmtDateTime(d.batch.submittedAt)}. Current status: {humanize(s)}. The college administrator assigns it to an evaluator.</Notice></div>
      )}
      {s === "COMPLETED" && d.canEdit && (
        <div className="mt-4"><Notice title="Batch completed but not yet submitted"><div className="mt-2"><ActionButton action="completeAndSubmit" payload={{ batchId: d.batch.id }} label="Submit Batch for Evaluation" variant="primary" size="md" /></div></Notice></div>
      )}
    </div>
  );
}

function Steps({ current }: { current: number }) {
  const items = ["Upload documents", "Review students and absentees", "Submit batch"];
  return (
    <ol className="mb-5 flex flex-wrap gap-2 text-[13px]" aria-label="Progress">
      {items.map((t, i) => (
        <li key={t} className={cn("flex items-center gap-2 rounded-full border px-3 py-1.5", i < current ? "border-ok bg-ok-bg text-ok" : i === current ? "border-burgundy-600 bg-burgundy-50 font-semibold text-burgundy-700" : "border-line text-ink-muted")} aria-current={i === current ? "step" : undefined}>
          <span className="flex h-5 w-5 items-center justify-center rounded-full border border-current text-[11px] font-semibold">{i < current ? <Check className="h-3 w-3" /> : i + 1}</span>{t}
        </li>
      ))}
    </ol>
  );
}

async function addFile(batchId: string, fileId: string, kind: "SCAN" | "SCAN_SINGLE" | "MAPPING") {
  try { const r = await act<{ warning?: string }>("addBatchFile", { batchId, fileId, kind }); if (r.warning) toast.warning(r.warning); }
  catch (e) { toast.error((e as Error).message); }
}

function Files({ files, batchId, canRemove }: { files: WizardData["files"]; batchId: string; canRemove: boolean }) {
  if (!files.length) return null;
  return (
    <ul className="mb-3 space-y-1.5 text-[13px]">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-2 rounded border border-line bg-page px-2 py-1.5">
          <Check className="h-4 w-4 shrink-0 text-ok" aria-hidden />
          <a href={f.url ?? "#"} target="_blank" className="min-w-0 flex-1 truncate hover:underline">{f.name}</a>
          {f.pageCount != null && <span className="shrink-0 text-ink-muted">{f.pageCount} pg</span>}
          {canRemove && <ActionButton action="removeBatchFile" payload={{ batchId, batchFileId: f.id }} label="Remove" variant="ghost" />}
        </li>
      ))}
    </ul>
  );
}

function UploadAreas({ d, scans, regs }: { d: WizardData; scans: WizardData["files"]; regs: WizardData["files"] }) {
  const [perStudent, setPerStudent] = useState(scans.some((f) => f.kind === "SCAN_SINGLE"));
  const edit = d.canEdit;
  const approved = d.papers.filter((p) => p.status === "VERIFIED" && p.id !== d.paper?.id);
  const paperName = d.papers.find((p) => p.id === d.paper?.id)?.fileName;
  const ready = scans.length > 0 && !!d.paper;
  return (
    <>
      <div className="grid gap-4 md:grid-cols-3">
        <Area n={1} icon={<FileText className="h-5 w-5" />} title="Upload Question Paper" done={!!d.paper} hint="PDF or photo of the printed or handwritten paper. Questions and marks are read automatically.">
          {d.paper && (
            <div className="mb-3 rounded border border-line bg-page px-2 py-1.5 text-[13px]">
              <div className="truncate font-medium">{paperName ?? "Question paper"}</div>
              <div className="mt-0.5 text-ink-muted">
                {d.paper.status === "VERIFIED" ? <span className="text-ok">Questions and marks ready{d.paper.totalMarks != null ? ` · ${d.paper.totalMarks} marks` : ""}</span>
                  : d.paper.status === "NEEDS_REVIEW" ? <>Some marks need a check · <Link className="link" href={`/papers/${d.paper.id}?batch=${d.batch.id}`}>Check marks</Link></>
                  : "Reading the question paper…"}
              </div>
            </div>
          )}
          {edit && <FileUpload accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff" label={d.paper ? "Upload a different paper" : "Choose question paper"} onUploaded={async (f) => { try { await act("uploadPaper", { examSubjectId: d.examSubject.id, fileId: f.id, batchId: d.batch.id }); toast.success("Question paper uploaded"); } catch (e) { toast.error((e as Error).message); } window.location.reload(); }} />}
          {edit && !d.paper && approved.length > 0 && <div className="mt-2 text-[13px]">or <ActionButton action="selectPaper" payload={{ batchId: d.batch.id, paperId: approved[0].id }} label="use the paper already approved for this subject" variant="ghost" /></div>}
        </Area>

        <Area n={2} icon={<ClipboardList className="h-5 w-5" />} title="Upload Answer Sheets" done={scans.length > 0} hint="One scanned PDF with many students, or a separate file for each student.">
          <Files files={scans} batchId={d.batch.id} canRemove={edit} />
          {edit && (
            <>
              <div className="mb-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Upload mode">
                {([[true, "Single Answer Sheet Upload", "Each PDF is one student's complete booklet. Select many PDFs (or a folder) at once — only page 1 of each is read."], [false, "Bulk Answer Sheet Upload", "One PDF holds many students' booklets — the portal finds where each booklet starts."]] as const).map(([v, t, h]) => (
                  <label key={t} className={cn("flex cursor-pointer gap-2 rounded border p-2.5 text-[13px]", perStudent === v ? "border-burgundy-600 bg-burgundy-50/40" : "border-line", scans.length > 0 && "cursor-not-allowed opacity-70")}>
                    <input type="radio" name="mode" className="mt-0.5 accent-[#8B2027]" checked={perStudent === v} onChange={() => setPerStudent(v)} disabled={scans.length > 0} />
                    <span><b className="block text-ink">{t}</b><span className="text-ink-muted">{h}</span></span>
                  </label>
                ))}
              </div>
              <FileUpload key={perStudent ? "s" : "b"} multiple folder={perStudent} accept=".pdf,.tif,.tiff,.jpg,.jpeg,.png" label={scans.length ? "Add more" : "Choose answer sheets"} onUploaded={async (f) => addFile(d.batch.id, f.id, perStudent ? "SCAN_SINGLE" : "SCAN")} onAllDone={(n) => { if (n) { toast.success(`${n} file${n > 1 ? "s" : ""} added`); window.location.reload(); } }} />
            </>
          )}
        </Area>

        <Area n={3} icon={<Users className="h-5 w-5" />} title="Upload Attendance Sheet" done={regs.length > 0} optional hint="Attendance sheet or copy number register: PDF, photo, Excel or CSV. Helps find absent students and read unclear names.">
          <Files files={regs} batchId={d.batch.id} canRemove={edit} />
          {edit && <FileUpload accept=".xlsx,.csv,.pdf,.jpg,.jpeg,.png,.tif,.tiff" label={regs.length ? "Add another" : "Choose attendance sheet"} onUploaded={async (f) => { await addFile(d.batch.id, f.id, "MAPPING"); window.location.reload(); }} />}
        </Area>
      </div>

      {d.paper && (d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING") && <div className="mt-4"><PaperReading key={d.paper.id} /></div>}

      {edit && (
        <div className="mt-5 flex flex-wrap items-center gap-3 rounded-md border border-line bg-white p-4">
          <ActionButton action="startProcessing" payload={{ batchId: d.batch.id }} label="Process Documents" variant="primary" size="md" disabled={!ready} success="Processing started" />
          <p className="text-[13px] text-ink-muted">{ready ? "Everything else happens automatically. You can leave this page open or come back later." : !d.paper ? "Upload the question paper (1) and the answer sheets (2) to continue." : "Upload the answer sheets (2) to continue."}</p>
        </div>
      )}
    </>
  );
}

function Area({ n, icon, title, hint, done, optional, children }: { n: number; icon: React.ReactNode; title: string; hint: string; done: boolean; optional?: boolean; children: React.ReactNode }) {
  return (
    <section className={cn("flex flex-col rounded-md border bg-white p-4", done ? "border-ok/50" : "border-line")} aria-labelledby={`area-${n}`}>
      <div className="mb-1 flex items-center gap-2">
        <span className={cn("flex h-7 w-7 items-center justify-center rounded-full text-sm font-semibold", done ? "bg-ok text-white" : "bg-burgundy-50 text-burgundy-700")}>{done ? <Check className="h-4 w-4" /> : n}</span>
        <span className="text-ink-muted">{icon}</span>
        <h2 id={`area-${n}`} className="text-[15px] font-semibold">{title}</h2>
        {optional && <span className="ml-auto text-[11px] text-ink-muted">Optional</span>}
      </div>
      <p className="mb-3 text-[13px] leading-snug text-ink-muted">{hint}</p>
      <div className="mt-auto">{children}</div>
    </section>
  );
}

const STAGES = ["Reading uploaded documents", "Identifying student copies", "Matching student records", "Preparing evaluation batch"];

function stageOf(d: WizardData) {
  const p = d.job?.progress ?? 0;
  if (d.batch.status === "MASKING") return 3;
  if (p >= 94) return 2;
  if (p >= 88) return 1;
  return 0;
}

function Working({ d }: { d: WizardData }) {
  const stage = stageOf(d);
  const paperBusy = !!d.paper && (d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING");
  const pct = d.batch.status === "MASKING" ? 95 + (d.job?.progress ?? 0) / 20 : Math.max(2, (d.job?.progress ?? 0) * 0.95);
  return (
    <Card className="mt-2">
      <div role="status" aria-live="polite">
        <div className="mb-2 flex items-center gap-2 text-[15px] font-semibold"><Loader2 className="h-4 w-4 animate-spin text-burgundy-700" aria-hidden />{d.job?.message && !/^(Started|Waiting to start|Queued)/i.test(d.job.message) ? d.job.message : STAGES[stage] + "…"}</div>
        <Progress value={pct} />
        <ol className="mt-4 grid gap-2 text-[13px] sm:grid-cols-4">
          {STAGES.map((t, i) => (
            <li key={t} className={cn("flex items-center gap-2", i < stage ? "text-ok" : i === stage ? "font-semibold text-ink" : "text-ink-muted")}>
              {i < stage ? <Check className="h-4 w-4" aria-hidden /> : <span className={cn("h-2 w-2 rounded-full", i === stage ? "bg-burgundy-600" : "bg-line-strong")} aria-hidden />}{t}
            </li>
          ))}
        </ol>
        {paperBusy && <p className="mt-3 text-[13px] text-ink-muted">Reading the question paper alongside…</p>}
        <p className="mt-3 text-[13px] text-ink-muted">You can leave this page. You will get a notification when it is done.</p>
      </div>
      <LiveLog d={d} paperBusy={paperBusy} />
    </Card>
  );
}

/** Live, page-by-page log of what has been read so far: which page starts which answer sheet, and the name / roll number found on it. */
function LiveLog({ d, paperBusy }: { d: WizardData; paperBusy: boolean }) {
  type Line = { key: string; tone: "new" | "page" | "info" | "ok"; text: React.ReactNode };
  const lines: Line[] = [];
  if (d.paper) lines.push({ key: "paper", tone: paperBusy ? "info" : "ok", text: paperBusy ? <>{d.paperJob?.message && !/^(Started|Waiting to start)/i.test(d.paperJob.message) ? d.paperJob.message : "Question paper — reading questions and marks…"}</> : <>Question paper read{d.paper.totalMarks ? <> — total <b>{d.paper.totalMarks}</b> marks</> : null}</> });
  let sheet = 0;
  for (const p of d.pages) {
    if (p.cover || sheet === 0) {
      sheet++;
      const who = [p.name ? <>Name detected: <b>{p.name}</b></> : p.cover && <>name not detected</>, p.roll ? <>Roll / enrollment no. detected: <b>{p.roll}</b></> : p.cover && <>roll no. not detected</>].filter(Boolean);
      lines.push({ key: p.id, tone: "new", text: <>Page {p.pageNo} — <b>answer sheet #{sheet}</b> starts here{p.cover ? " (cover page detected)" : ""}{who.length ? <> · {who.map((w, i) => <span key={i}>{i ? " · " : ""}{w}</span>)}</> : p.cover ? " · name / roll number not clear yet" : ""}</> });
    } else if (!p.read) {
      // Single answer-sheet uploads: pages after the first are stored for the evaluator without being read.
      const prev = lines[lines.length - 1];
      if (prev?.key.startsWith("unread:")) { const [, a0] = prev.key.split(":"); prev.key = `unread:${a0}:${p.pageNo}`; prev.text = <>Pages {a0}–{p.pageNo} — stored for the evaluator (not read: single answer sheet)</>; }
      else lines.push({ key: `unread:${p.pageNo}`, tone: "page", text: <>Page {p.pageNo} — stored for the evaluator (not read: single answer sheet)</> });
    } else {
      lines.push({ key: p.id, tone: "page", text: <>Page {p.pageNo} — answer page of sheet #{sheet}{p.label ? ` (page number ${p.label} written)` : ""}{p.possible ? " · might be a new sheet, will be checked" : ""}</> });
    }
  }
  if (d.mapping.length) {
    const absent = d.mapping.filter((m) => m.attendance === "ABSENT").length;
    lines.push({ key: "att", tone: "ok", text: <>Attendance sheet read — <b>{d.mapping.length}</b> rows{absent ? `, ${absent} marked absent` : ""}</> });
  }
  if (d.copies.length) lines.push({ key: "copies", tone: "ok", text: <><b>{d.copies.length}</b> answer sheet{d.copies.length === 1 ? "" : "s"} separated · {d.copies.filter((c) => c.studentId).length} matched to students</> });
  if (!lines.length) return null;
  const shown = lines.slice(-40);
  return (
    <div className="mt-4 border-t border-line pt-3">
      <div className="mb-2 text-[13px] font-semibold">What has been found so far</div>
      <ol className="max-h-72 space-y-1 overflow-y-auto text-[13px]" aria-live="polite">
        {lines.length > shown.length && <li className="text-ink-muted">… {lines.length - shown.length} earlier lines</li>}
        {shown.map((l) => (
          <li key={l.key} className={cn("flex items-start gap-2", l.tone === "page" ? "pl-5 text-ink-muted" : "")}>
            {l.tone === "new" && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-burgundy-600" aria-hidden />}
            {(l.tone === "ok") && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ok" aria-hidden />}
            {l.tone === "info" && <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-ink-muted" aria-hidden />}
            <span>{l.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

const range = (p: number[]) => (!p.length ? "—" : p.length === 1 ? `${p[0]}` : `${p[0]}–${p[p.length - 1]}`);

function Review({ d }: { d: WizardData }) {
  const masking = d.batch.status === "MASKING";
  const open = d.issues.filter((i) => i.status === "OPEN");
  const attention = open.filter((i) => i.type !== "NO_ANSWER_SHEET");
  const live = d.copies.filter((c) => !c.confirmations.excluded);
  const linked = new Set(live.map((c) => c.studentId).filter(Boolean));
  const absent = new Set(d.absentees.map((a) => a.studentId));
  const missing = d.students.filter((s) => !linked.has(s.id) && !absent.has(s.id));
  const absentRows = d.students.filter((s) => absent.has(s.id));
  const created = live.filter((c) => c.autoRegistered).length;
  const paperProblem = d.paper?.status !== "VERIFIED";
  const attentionCount = attention.length + (paperProblem ? 1 : 0);
  const [tab, setTab] = useState<"det" | "abs" | "att">(attentionCount ? "att" : missing.length ? "abs" : "det");
  const blockers = [
    attentionCount ? `${attentionCount} item(s) in Needs Attention` : null,
    missing.length ? `${missing.length} student(s) without an answer sheet — mark them absent if they did not appear` : null,
  ].filter(Boolean) as string[];

  return (
    <>
      {masking && <div className="mb-4"><Working d={d} /></div>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <Stat label="Registered students" value={d.students.length} />
        <Stat label="Answer sheets detected" value={live.length} />
        <Stat label="Students identified" value={live.filter((c) => c.studentId).length} tone="green" />
        <Stat label="New students created" value={created} tone="blue" />
        <Stat label="Without answer sheet" value={missing.length} tone={missing.length ? "amber" : undefined} />
        <Stat label="Needs attention" value={attentionCount} tone={attentionCount ? "red" : "green"} />
      </div>

      <div className="mt-5 rounded-md border border-line bg-white">
        <div role="tablist" className="flex flex-wrap border-b border-line px-2">
          <Tab on={tab === "det"} set={() => setTab("det")} label="Detected Students" n={live.length} />
          <Tab on={tab === "abs"} set={() => setTab("abs")} label="Absent / Missing" n={missing.length} warn={missing.length > 0} />
          <Tab on={tab === "att"} set={() => setTab("att")} label="Needs Attention" n={attentionCount} warn={attentionCount > 0} />
        </div>
        <div className="p-4" role="tabpanel">
          {tab === "det" && <Detected d={d} copies={live} />}
          {tab === "abs" && <Absent d={d} missing={missing} absentRows={absentRows} />}
          {tab === "att" && <Attention d={d} items={attention} paperProblem={paperProblem} />}
        </div>
      </div>

      {d.canEdit && (
        <div className="mt-5 flex flex-wrap items-center gap-3 rounded-md border border-line bg-white p-4">
          <ActionButton action="completeAndSubmit" payload={{ batchId: d.batch.id }} label="Submit Batch for Evaluation" variant="primary" size="md" disabled={blockers.length > 0} confirm="Submit this batch for evaluation? Student names are hidden from the evaluator." />
          <p className="text-[13px] text-ink-muted">{blockers.length ? <>Before submitting: {blockers.join("; ")}.</> : masking ? "Student details are being hidden. You can submit now; it finishes by itself." : "Everything is ready."}</p>
        </div>
      )}
    </>
  );
}

function Tab({ on, set, label, n, warn }: { on: boolean; set: () => void; label: string; n: number; warn?: boolean }) {
  return (
    <button role="tab" aria-selected={on} onClick={set} className={cn("-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm", on ? "border-burgundy-600 font-semibold text-burgundy-700" : "border-transparent text-ink-muted hover:text-ink")}>
      {label}<span className={cn("rounded-full px-1.5 text-[11px] font-semibold", warn ? "bg-warn text-white" : "bg-page text-ink-muted")}>{n}</span>
    </button>
  );
}

function Detected({ d, copies }: { d: WizardData; copies: WizardData["copies"] }) {
  const openByCopy = new Set(d.issues.filter((i) => i.status === "OPEN" && i.copyId).map((i) => i.copyId));
  if (!copies.length) return <p className="text-sm text-ink-muted">No answer sheets were found in the uploaded files.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead><tr className="border-b border-line text-left text-ink-muted"><th className="py-2 pr-3 font-medium">#</th><th className="py-2 pr-3 font-medium">Student name</th><th className="py-2 pr-3 font-medium">Roll number</th><th className="py-2 pr-3 font-medium">Copy number</th><th className="py-2 pr-3 font-medium">Pages</th><th className="py-2 font-medium">Status</th></tr></thead>
        <tbody>
          {copies.map((c) => {
            const st = d.students.find((x) => x.id === c.studentId);
            return (
              <tr key={c.id} className="border-b border-line last:border-0">
                <td className="py-2 pr-3 text-ink-muted">{c.seq}</td>
                <td className="py-2 pr-3 font-medium">{st?.name ?? c.detected.name?.value ?? <span className="text-ink-muted">Not read</span>}</td>
                <td className="py-2 pr-3">{st?.rollNo ?? c.detected.rollNo?.value ?? "—"}</td>
                <td className="py-2 pr-3">{c.copyNo ?? "—"}</td>
                <td className="py-2 pr-3">{range(c.pages)} <span className="text-ink-muted">({c.pages.length})</span></td>
                <td className="py-2">
                  <div className="flex flex-wrap gap-1">
                    {openByCopy.has(c.id) || !c.studentId ? <Badge tone="amber">Needs attention</Badge> : <Badge tone="green">Ready</Badge>}
                    {c.autoRegistered && <Badge tone="blue">New student</Badge>}
                    {c.fromRegister && <Badge tone="grey">Found via attendance sheet</Badge>}
                    {c.sectionNote && <Badge tone="grey">{c.sectionNote}</Badge>}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Absent({ d, missing, absentRows }: { d: WizardData; missing: WizardData["students"]; absentRows: WizardData["students"] }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const reg = useMemo(() => new Map(d.mapping.filter((m) => m.studentId).map((m) => [m.studentId!, m])), [d.mapping]);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const reason = "Absent in the examination";
  return (
    <>
      {missing.length > 0 ? (
        <>
          <p className="mb-3 text-[13px] text-ink-muted">No answer sheet was found for these students. Mark them absent only if they did not appear — a sheet may also be missing because of a scanning problem (then use <Link className="link" href={`/upload/${d.batch.id}?advanced=1&step=6`}>Advanced view</Link> to upload it).</p>
          {d.canEdit && (
            <div className="mb-3 flex flex-wrap gap-2">
              <ActionButton action="markAbsentMany" payload={{ batchId: d.batch.id, studentIds: [...sel], reason }} label={`Mark selected as absent (${sel.size})`} disabled={!sel.size} onDone={() => setSel(new Set())} />
              <ActionButton action="markAbsentMany" payload={{ batchId: d.batch.id, studentIds: missing.map((m) => m.id), reason }} label={`Mark all as absent (${missing.length})`} variant="primary" confirm={`Mark all ${missing.length} student(s) without an answer sheet as absent?`} />
            </div>
          )}
          <table className="w-full text-[13px]">
            <thead><tr className="border-b border-line text-left text-ink-muted">
              <th className="w-8 py-2"><input type="checkbox" aria-label="Select all" className="accent-[#8B2027]" checked={sel.size === missing.length} onChange={(e) => setSel(e.target.checked ? new Set(missing.map((m) => m.id)) : new Set())} /></th>
              <th className="py-2 pr-3 font-medium">Student name</th><th className="py-2 pr-3 font-medium">Roll number</th><th className="py-2 pr-3 font-medium">Attendance sheet</th><th className="py-2" /></tr></thead>
            <tbody>
              {missing.map((m) => (
                <tr key={m.id} className="border-b border-line last:border-0">
                  <td className="py-2"><input type="checkbox" aria-label={`Select ${m.name}`} className="accent-[#8B2027]" checked={sel.has(m.id)} onChange={() => toggle(m.id)} /></td>
                  <td className="py-2 pr-3 font-medium">{m.name}</td><td className="py-2 pr-3">{m.rollNo}</td>
                  <td className="py-2 pr-3">{reg.get(m.id) ? humanize(reg.get(m.id)!.attendance ?? "—") : <span className="text-ink-muted">Not listed</span>}</td>
                  <td className="py-2 text-right">{d.canEdit && <ActionButton action="markAbsentMany" payload={{ batchId: d.batch.id, studentIds: [m.id], reason }} label="Mark as absent" variant="ghost" />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : <Notice tone="green">Every registered student has an answer sheet or is marked absent.</Notice>}
      {absentRows.length > 0 && (
        <div className="mt-5">
          <h3 className="mb-2 text-sm font-semibold">Marked absent ({absentRows.length})</h3>
          <ul className="space-y-1 text-[13px]">
            {absentRows.map((m) => { const a = d.absentees.find((x) => x.studentId === m.id); return (
              <li key={m.id} className="flex flex-wrap items-center gap-2 rounded bg-page px-2 py-1.5">
                <span className="font-medium">{m.name}</span><span className="text-ink-muted">{m.rollNo} · {a?.markedBy === "SYSTEM" ? "absent in the attendance sheet" : a?.reason}</span>
                {d.canEdit && <span className="ml-auto"><ActionButton action="verify" payload={{ batchId: d.batch.id, step: { action: "unmarkAbsent", studentId: m.id } }} label="Undo" variant="ghost" /></span>}
              </li>); })}
          </ul>
        </div>
      )}
    </>
  );
}

function Attention({ d, items, paperProblem }: { d: WizardData; items: WizardData["issues"]; paperProblem: boolean }) {
  if (!items.length && !paperProblem) return <Notice tone="green">Nothing needs your attention.</Notice>;
  const fix = `/upload/${d.batch.id}?advanced=1&step=6`;
  return (
    <ul className="space-y-2">
      {paperProblem && d.paper && (
        <li className="flex flex-wrap items-center gap-3 rounded border border-line p-3 text-[13px]">
          <span className="flex-1">{d.paper.status === "NEEDS_REVIEW" ? "Some marks on the question paper could not be read. Fill in only the missing marks." : "The question paper is still being read."}</span>
          {d.paper.status === "NEEDS_REVIEW" && <Link className={btnClass("primary", "sm")} href={`/papers/${d.paper.id}?batch=${d.batch.id}`}>Check marks</Link>}
        </li>
      )}
      {items.map((i) => {
        const identify = !!i.copyId && IDENTITY.includes(i.type);
        const sug = (i.suggestion ?? null) as { studentId?: string; label?: string } | null;
        return (
          <li key={i.id} className="rounded border border-line p-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="min-w-[16rem] flex-1">{i.message}</span>
              {d.canEdit && !identify && <ActionButton action="verify" payload={{ batchId: d.batch.id, step: { action: "confirm", issueId: i.id, note: "Checked and correct" } }} label="It is correct" />}
              {d.canEdit && identify && sug?.studentId && <ActionButton action="verify" payload={{ batchId: d.batch.id, step: { action: "setStudent", copyId: i.copyId, studentId: sug.studentId } }} label={`It is ${sug.label ?? "the suggested student"}`} />}
              <Link className={btnClass("secondary", "sm")} href={fix}>Fix</Link>
            </div>
            {d.canEdit && identify && <Identify d={d} copyId={i.copyId!} defaultName={(sug as { newName?: string } | null)?.newName ?? ""} />}
          </li>
        );
      })}
    </ul>
  );
}

const IDENTITY = ["ROLL_NOT_DETECTED", "LOW_CONFIDENCE", "NAME_MISMATCH", "UNKNOWN_STUDENT", "NEW_STUDENT", "DUPLICATE_STUDENT", "NO_COVER_PAGE"];

/** Pick the student of an unidentified answer sheet, or add a new student, without leaving the page. */
function Identify({ d, copyId, defaultName }: { d: WizardData; copyId: string; defaultName: string }) {
  const router = useRouter();
  const linked = new Set(d.copies.filter((c) => c.studentId).map((c) => c.studentId));
  const free = d.students.filter((s) => !linked.has(s.id));
  const [sid, setSid] = useState("");
  const [name, setName] = useState(defaultName); const [roll, setRoll] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (step: Record<string, unknown>) => {
    setBusy(true);
    try { const r = await act<{ message?: string; summary?: string }>("verify", { batchId: d.batch.id, step }); toast.success(r.message ?? r.summary ?? "Saved"); router.refresh(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2">
      <label className="sr-only" htmlFor={`st-${copyId}`}>Student</label>
      <select id={`st-${copyId}`} className="field h-8 max-w-[18rem] py-0 text-[13px]" value={sid} onChange={(e) => setSid(e.target.value)}>
        <option value="">Choose the student…</option>
        {free.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.rollNo})</option>)}
      </select>
      <button className={btnClass("secondary", "sm")} disabled={!sid || busy} onClick={() => run({ action: "setStudent", copyId, studentId: sid })}>Link</button>
      <span className="px-1 text-ink-muted">or new student:</span>
      <input aria-label="Student name" className="field h-8 w-40 py-0 text-[13px]" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <input aria-label="Roll number" className="field h-8 w-32 py-0 text-[13px]" placeholder="Roll number" value={roll} onChange={(e) => setRoll(e.target.value)} />
      <button className={btnClass("secondary", "sm")} disabled={name.trim().length < 2 || !roll.trim() || busy} onClick={() => run({ action: "createStudent", copyId, name: name.trim(), rollNo: roll.trim() })}>Add</button>
    </div>
  );
}
