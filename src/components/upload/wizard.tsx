"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, ChevronUp, FileText, AlertTriangle, ExternalLink } from "lucide-react";
import type { WizardData } from "@/server/batch-view";
import { ActionButton, AutoRefresh, FileUpload, act, Dialog, Fields, type Field } from "../client";
import { Badge, Card, KV, Notice, Progress, Stat, Status, Table, btnClass } from "../ui";
import { cn, fmtDate, fmtDateTime, humanize } from "@/lib/utils";
import { MaskEditor } from "./mask-editor";

const STEPS = ["Select exam & subject", "Upload answer sheets", "Upload copy number register", "Question paper", "OCR & separation", "Verify students", "Masking", "Review", "Mark completed", "Submit to admin"];
const ORDER = ["DRAFT", "PROCESSING", "VERIFICATION", "MASKING", "READY", "COMPLETED", "SUBMITTED", "ASSIGNED", "IN_EVALUATION", "EVALUATED"];

export function BatchWizard({ data, back, initialStep, simpleHref }: { data: WizardData; back: string; initialStep?: number; simpleHref?: string }) {
  const d = data;
  const st = ORDER.indexOf(d.batch.status);
  const scans = d.files.filter((f) => f.kind === "SCAN" || f.kind === "SCAN_SINGLE" || f.kind === "REPLACEMENT");
  const regs = d.files.filter((f) => f.kind === "MAPPING");
  const open = d.issues.filter((i) => i.status === "OPEN");
  const done = [
    true, scans.length > 0, regs.length > 0 || st >= 2, d.paper?.status === "VERIFIED",
    st >= 2, st >= 2 && open.length === 0 && st !== 1, st >= 4, st >= 4, st >= 5, st >= 6,
  ];
  const current = done.findIndex((x) => !x);
  const [step, setStepState] = useState(initialStep ? Math.min(9, Math.max(0, initialStep - 1)) : current === -1 ? 7 : current);
  // The open step is kept in the address (?step=N), so the page stays on the same step after an upload refreshes it.
  const setStep = (i: number) => {
    setStepState(i);
    try { const u = new URL(window.location.href); u.searchParams.set("step", String(i + 1)); window.history.replaceState(window.history.state, "", u); } catch { /* ignore */ }
  };
  const jobPending = !!d.job && (d.job.status === "QUEUED" || d.job.status === "RUNNING");
  const busy = jobPending || (!!d.paperJob && (d.paperJob.status === "QUEUED" || d.paperJob.status === "RUNNING")) || d.batch.status === "PROCESSING" || d.batch.status === "MASKING" || d.paper?.status === "PROCESSING" || d.paper?.status === "UPLOADED";
  const locked = !d.canEdit || st >= 5;

  return (
    <div>
      <AutoRefresh active={busy} />
      <div className="flex items-center justify-between gap-3"><Link href={back} className="text-[13px] text-navy-600 hover:underline">← Batches</Link>{simpleHref && <Link href={simpleHref} className="text-[13px] text-navy-600 hover:underline">Back to simple view</Link>}</div>
      <div className="mb-4 mt-1 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{d.subject.name} ({d.subject.code}) · Section {d.section} <span className="font-normal text-ink-muted">— {d.batch.code}</span></h1>
          <p className="mt-0.5 text-sm text-ink-muted">{d.exam.name} · Responsible faculty: <b className="font-medium text-ink">{d.owner}</b>{!d.uploaderIsOwner && <> · Uploaded by {d.uploader}</>}</p>
        </div>
        <div className="flex items-center gap-2">{d.batch.ocrSimulated && <Badge tone="amber">OCR simulation</Badge>}<Status s={d.batch.status} /></div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[250px_1fr]">
        <ol className="h-fit rounded border border-line bg-white p-2">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button onClick={() => setStep(i)} className={cn("flex w-full items-center gap-2.5 rounded px-2 py-2 text-left text-[13px]", step === i ? "bg-navy-50 font-semibold text-navy-700" : "hover:bg-page")}>
                <span className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs font-semibold", done[i] ? "border-ok bg-ok text-white" : i === current ? "border-burgundy-600 text-burgundy-700" : "border-line-strong text-ink-muted")}>{done[i] ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
                <span className="flex-1">{s}</span>
                {i === 5 && open.length > 0 && <span className="rounded-full bg-warn px-1.5 text-[11px] font-semibold text-white">{open.length}</span>}
              </button>
            </li>
          ))}
        </ol>

        <div className="min-w-0 space-y-4">
          {!d.canEdit && <Notice>You can view this batch. Only its uploader, its responsible faculty member and the college administrator can change it.</Notice>}
          {step === 0 && (
            <Card title="Step 1 · Examination and subject">
              <KV items={[["Examination", d.exam.name], ["Session", d.exam.session], ["Subject", `${d.subject.name} (${d.subject.code})`], ["Section", d.section], ["Exam date", fmtDate(d.examSubject.examDate)], ["Maximum / pass marks", `${d.examSubject.maxMarks} / ${d.examSubject.passMarks}`], ["Registered students", d.students.length], ["Responsible faculty", d.owner], ["Uploaded by", d.uploader], ["Created", fmtDateTime(d.batch.createdAt)]]} />
              <Next onClick={() => setStep(1)} />
            </Card>
          )}
          {step === 1 && (
            <Card title="Step 2 · Scanned answer sheets" sub="Choose how the answer sheets were scanned, then upload. TIFF / JPEG / PNG images work too.">
              <ScanModeStep d={d} scans={scans} />
              <Next onClick={() => setStep(2)} disabled={!scans.length} />
            </Card>
          )}
          {step === 2 && (
            <Card title="Step 3 · Copy number register (optional)" sub="The invigilator's register linking roll numbers to answer-book copy numbers: Excel, CSV, PDF or a photo. With it, absent students and wrong copy numbers are caught. Without it, students are read from the answer-sheet covers — new ones can be added during verification.">
              <FileList files={regs} batchId={d.batch.id} canRemove={d.batch.status === "DRAFT" && d.canEdit} />
              {d.batch.status === "DRAFT" && d.canEdit && <div className="mt-3"><FileUpload accept=".xlsx,.csv,.pdf,.jpg,.jpeg,.png,.tif,.tiff" label="Choose register file" onUploaded={async (f) => addFile(d.batch.id, f.id, "MAPPING")} /></div>}
              <p className="mt-2 text-xs text-ink-muted">Excel/CSV columns: Roll No, Enrollment No, Student Name, Copy No, Attendance (Present / Absent).</p>
              {d.mapping.length > 0 && <div className="mt-4"><h3 className="mb-2 text-sm font-semibold">Register as read ({d.mapping.length} rows)</h3><RegisterTable d={d} /></div>}
              <Next onClick={() => setStep(3)} />
            </Card>
          )}
          {step === 3 && <PaperStep d={d} locked={locked} next={() => setStep(4)} />}
          {step === 4 && <ProcessStep d={d} go={() => setStep(5)} />}
          {step === 5 && <VerifyStep d={d} locked={locked} />}
          {step === 6 && <MaskStep d={d} locked={locked} />}
          {step === 7 && <ReviewStep d={d} />}
          {step === 8 && (
            <Card title="Step 9 · Mark completed">
              {d.batch.status === "READY" ? (
                <><p className="text-sm">Marking the batch completed confirms that every answer sheet is linked to the right student, all registered students are accounted for, every sheet is masked and the marking scheme is verified.</p>
                  <ReviewStats d={d} />
                  <div className="mt-4"><StudentsWithoutCopy d={d} /></div>
                  {d.canEdit && <div className="mt-4 flex flex-wrap gap-2"><ActionButton action="completeAndSubmit" payload={{ batchId: d.batch.id }} label="Complete and submit to admin" variant="primary" size="md" confirm="Mark this batch completed and submit it to the college admin for assignment to an evaluator?" /><ActionButton action="markCompleted" payload={{ batchId: d.batch.id }} label="Only mark completed" size="md" confirm="Mark this batch as completed? You can still reopen it until it is submitted." /></div>}</>
              ) : st >= 5 ? (<><Notice tone="green">Completed on {fmtDateTime(d.batch.completedAt)}.</Notice><div className="mt-4"><StudentsWithoutCopy d={d} compact /></div>{d.batch.status === "COMPLETED" && d.canEdit && <div className="mt-3"><ActionButton action="reopenBatch" payload={{ batchId: d.batch.id }} label="Reopen for corrections" /></div>}</>)
                : <Notice tone="amber">Finish verification and masking first.</Notice>}
            </Card>
          )}
          {step === 9 && (
            <Card title="Step 10 · Submit to admin">
              {d.batch.status === "COMPLETED" ? (<><div className="mb-4"><StudentsWithoutCopy d={d} compact /></div><p className="text-sm">The college administrator will assign the whole batch to an eligible evaluator. You (the responsible faculty member) and the uploader can never be its evaluator.</p>{d.canEdit && <div className="mt-4"><ActionButton action="submitBatch" payload={{ batchId: d.batch.id }} label="Submit to college admin" variant="primary" size="md" confirm="Submit this batch? It can no longer be changed after submission." /></div>}</>)
                : st >= 6 ? <Notice tone="green">Submitted on {fmtDateTime(d.batch.submittedAt)}. Current status: {humanize(d.batch.status)}.</Notice> : <Notice tone="amber">Mark the batch completed first.</Notice>}
            </Card>
          )}
          <History d={d} />
        </div>
      </div>
    </div>
  );
}

async function addFile(batchId: string, fileId: string, kind: "SCAN" | "SCAN_SINGLE" | "MAPPING", reload = true) {
  try { const r = await act<{ warning?: string }>("addBatchFile", { batchId, fileId, kind }); if (r.warning) toast.warning(r.warning); else if (reload) toast.success("File added"); }
  catch (e) { toast.error((e as Error).message); }
  if (reload) window.location.reload();
}

/** Step 2: bulk scan (every page read) or one PDF per student (only the cover page read). */
function ScanModeStep({ d, scans }: { d: WizardData; scans: WizardData["files"] }) {
  const hasSingle = scans.some((f) => f.kind === "SCAN_SINGLE");
  const hasBulk = scans.some((f) => f.kind === "SCAN");
  const [mode, setMode] = useState<"BULK" | "SINGLE">(hasSingle && !hasBulk ? "SINGLE" : "BULK");
  const editable = d.batch.status === "DRAFT" && d.canEdit;
  const opts = [
    { v: "BULK" as const, title: "Bulk scan", body: "Many students' answer sheets in one or a few big PDFs. Every page is read by OCR to find where each answer sheet starts and to check page numbers.", cost: "OCR on every page" },
    { v: "SINGLE" as const, title: "One PDF per student", body: "A folder with a separate PDF for each student's answer sheet. Only the first page (the cover) is read by OCR — the other pages go straight to evaluation.", cost: "OCR on the cover page only — much cheaper" },
  ];
  return (
    <>
      <fieldset className="mb-4 grid gap-3 sm:grid-cols-2" disabled={!editable || (hasBulk && hasSingle)}>
        <legend className="sr-only">How were the answer sheets scanned?</legend>
        {opts.map((o) => (
          <label key={o.v} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3.5", mode === o.v ? "border-burgundy-600 bg-burgundy-50/60 ring-1 ring-burgundy-600" : "border-line bg-white hover:border-line-strong", !editable && "cursor-default")}>
            <input type="radio" name="scanMode" className="mt-1 accent-[#8B2027]" checked={mode === o.v} onChange={() => setMode(o.v)} />
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{o.title}</span>
              <span className="mt-0.5 block text-[13px] leading-snug text-ink-muted">{o.body}</span>
              <span className={cn("mt-1.5 inline-block rounded px-1.5 py-0.5 text-[11px] font-medium", o.v === "SINGLE" ? "bg-ok-bg text-ok" : "bg-page text-ink-muted")}>{o.cost}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === "SINGLE" && <p className="mb-3 text-xs text-ink-muted">Each file becomes one answer sheet, in file-name order. Name the files by roll number (e.g. BU2026011.pdf) to keep them in order. The first page of every file must be the cover.</p>}
      <div className={scans.length > 8 ? "max-h-80 overflow-y-auto rounded border border-line" : ""}>
        <FileList files={scans} batchId={d.batch.id} canRemove={editable} />
      </div>
      {scans.length > 0 && <p className="mt-1.5 text-xs text-ink-muted">{scans.length} file{scans.length > 1 ? "s" : ""} · {scans.reduce((s, f) => s + (f.pageCount ?? 0), 0)} pages{hasSingle ? ` · ${scans.filter((f) => f.kind === "SCAN_SINGLE").length} student PDFs (cover page read only)` : ""}</p>}
      {editable && (
        <div className="mt-3">
          {mode === "BULK"
            ? <FileUpload key="bulk" multiple accept=".pdf,.tif,.tiff,.jpg,.jpeg,.png" label="Choose scanned files" onUploaded={async (f) => addFile(d.batch.id, f.id, "SCAN", false)} onAllDone={(n) => { if (n) { toast.success(`${n} file${n > 1 ? "s" : ""} added`); window.location.reload(); } }} />
            : <FileUpload key="single" multiple folder accept=".pdf,.tif,.tiff,.jpg,.jpeg,.png" label="Choose student PDFs" onUploaded={async (f) => addFile(d.batch.id, f.id, "SCAN_SINGLE", false)} onAllDone={(n) => { if (n) { toast.success(`${n} student answer sheet${n > 1 ? "s" : ""} added`); window.location.reload(); } }} />}
        </div>
      )}
    </>
  );
}
function Next({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return <div className="mt-4 flex justify-end"><button className={btnClass("blue")} onClick={onClick} disabled={disabled}>Continue</button></div>;
}
function FileList({ files, batchId, canRemove }: { files: WizardData["files"]; batchId: string; canRemove: boolean }) {
  if (!files.length) return <p className="text-sm text-ink-muted">No files yet.</p>;
  return (
    <ul className="divide-y divide-line rounded border border-line">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-3 px-3 py-2 text-sm">
          <FileText className="h-4 w-4 text-ink-muted" />
          <a href={f.url ?? "#"} target="_blank" className="link min-w-0 flex-1 truncate">{f.name}</a>
          <span className="text-ink-muted">{f.pageCount ? `${f.pageCount} pages · ` : ""}{(f.size / 1024 / 1024).toFixed(1)} MB</span>
          {f.kind === "REPLACEMENT" && <Badge tone="blue">Re-uploaded pages</Badge>}
          {canRemove && <ActionButton action="removeBatchFile" payload={{ batchId, batchFileId: f.id }} label="Remove" variant="ghost" confirm={`Remove ${f.name} from this batch?`} />}
        </li>
      ))}
    </ul>
  );
}
function RegisterTable({ d }: { d: WizardData }) {
  return (
    <Table head={["#", "Student", "Copy No", "Attendance", "Match"]}>
      {d.mapping.map((m) => <tr key={m.rowNo}><td className="td text-ink-muted">{m.rowNo}</td><td className="td"><p className="font-medium">{m.name}</p><p className="num text-xs text-ink-muted">{m.rollNo}{m.enrollmentNo ? ` · ${m.enrollmentNo}` : ""}</p></td><td className="td num">{m.copyNo ?? "—"}</td><td className="td">{m.attendance === "ABSENT" ? <Badge>Absent</Badge> : "Present"}</td><td className="td">{m.studentId ? <Badge tone="green">Linked</Badge> : <Badge tone="error">Unknown</Badge>}</td></tr>)}
    </Table>
  );
}

function PaperStep({ d, locked, next }: { d: WizardData; locked: boolean; next: () => void }) {
  return (
    <Card title="Step 4 · Question paper and marking scheme" sub="Every batch needs an approved marking scheme. Upload the paper (OCR reads questions, sub-questions, marks and choices) or reuse one already approved for this subject.">
      {d.paper ? (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded border border-line bg-page px-3 py-2 text-sm">
          <span>Selected paper:</span><Status s={d.paper.status} />{d.paper.totalMarks != null && <span>{d.paper.totalMarks} marks</span>}
          {d.paper.status === "NEEDS_REVIEW" && <Link href={`/papers/${d.paper.id}?batch=${d.batch.id}`} className={btnClass("primary", "sm")}>Review marking scheme</Link>}
          {d.paper.status === "VERIFIED" && <>{d.paper.auto && <span className="text-ink-muted">Approved automatically from OCR ·</span>}<Link href={`/papers/${d.paper.id}?batch=${d.batch.id}`} className="link">{d.paper.auto ? "View or correct scheme" : "View scheme"}</Link></>}
          {(d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING") && <span className="text-ink-muted">Reading the paper with OCR…</span>}
        </div>
      ) : <Notice tone="amber" title="No question paper selected">Upload the question paper or choose an approved one below.</Notice>}
      {d.paper && (d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING") && d.paperJob?.error && (
        <div className="mb-4">
          {d.paperJob.status === "FAILED"
            ? <Notice tone="error" title="The question paper could not be read">{d.paperJob.error}<div className="mt-2"><ActionButton action="retryJob" payload={{ jobId: d.paperJob.id }} label="Retry" /></div></Notice>
            : <Notice tone="amber" title="Reading the paper stopped with an error — trying again automatically"><p className="break-words">{d.paperJob.error}</p></Notice>}
        </div>
      )}
      {d.paper && (d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING") && !d.paperJob?.error && <PaperReading key={d.paper.id} />}
      {d.paper && (d.paper.status === "UPLOADED" || d.paper.status === "PROCESSING") && !d.paperJob?.error && (
        <p className="mb-3 text-[13px] text-ink-muted">This usually takes under a minute. <b>Continue</b> turns on after the marking scheme is approved.{d.papers.some((p) => p.status === "VERIFIED") ? <> To go on now, press <b>Use this paper</b> on an approved (Verified) paper of this subject below.</> : null}</p>
      )}
      {d.paper?.status === "NEEDS_REVIEW" && <p className="mb-3 text-[13px] text-ink-muted">Some marks on this paper could not be read. Press <b>Fix marks</b>, fill in only the missing marks and approve. Or press <b>Use this paper</b> on another paper of this subject.</p>}
      {d.papers.length > 0 && (
        <Table head={["File", "Uploaded", "Status", ""]}>
          {d.papers.map((p) => (
            <tr key={p.id}>
              <td className="td"><a href={p.url ?? "#"} target="_blank" className="link">{p.fileName}</a></td><td className="td">{fmtDateTime(p.createdAt)}</td><td className="td">{p.job?.status === "FAILED" ? <Badge tone="error">Reading failed</Badge> : p.stuck ? <Badge tone="amber">Stopped</Badge> : <Status s={p.status} />}</td>
              <td className="td text-right">
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {d.paper?.id === p.id && <Badge tone="blue">Selected</Badge>}
                  {d.paper?.id !== p.id && (p.status === "VERIFIED" || p.status === "NEEDS_REVIEW") && !locked && <ActionButton action="selectPaper" payload={{ batchId: d.batch.id, paperId: p.id }} label="Use this paper" />}
                  {p.status === "NEEDS_REVIEW" && <Link className="link" href={`/papers/${p.id}?batch=${d.batch.id}`}>{d.paper?.id === p.id ? "Fix marks" : "Review"}</Link>}
                  {p.stuck && !locked && <ActionButton action="rereadPaper" payload={{ paperId: p.id }} label="Read again" />}
                  {p.job?.status === "FAILED" && <span title={p.job.error ?? ""}><ActionButton action="retryJob" payload={{ jobId: p.job.id }} label="Retry" /></span>}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}
      {!locked && <div className="mt-4"><h3 className="mb-2 text-sm font-semibold">Upload a new question paper</h3><FileUpload accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff" label="Choose question paper" onUploaded={async (f) => { try { await act("uploadPaper", { examSubjectId: d.examSubject.id, fileId: f.id, batchId: d.batch.id }); toast.success("Uploaded. Reading the paper…"); } catch (e) { toast.error((e as Error).message); } window.location.reload(); }} /></div>}
      <Next onClick={next} disabled={d.paper?.status !== "VERIFIED"} />
    </Card>
  );
}

type LogRow = { pageNo: number; kind: "cover" | "page" | "unread"; sheet: number; pageInSheet: number; name: string | null; roll: string | null };

/**
 * Turns the pages into "page 1 → new answer sheet of X", "page 2 → page 2 of sheet 1", …
 * After separation the real answer sheets are used; while OCR is still running, a page with a cover
 * or with another student's name / roll number than the sheet before it starts a new sheet.
 */
function separationLog(pages: WizardData["pages"], copies: WizardData["copies"] = []): LogRow[] {
  const sorted = [...pages].sort((a, b) => a.pageNo - b.pageNo);
  if (copies.length && sorted.every((p) => p.copyId)) {
    const seqOf = new Map(copies.map((c) => [c.id, c]));
    return sorted.map((p) => {
      const c = seqOf.get(p.copyId!);
      const first = c?.pages[0] === p.pageNo;
      return { pageNo: p.pageNo, kind: first ? "cover" : p.read ? "page" : "unread", sheet: c?.seq ?? 0, pageInSheet: (c?.pages.indexOf(p.pageNo) ?? 0) + 1, name: first ? c?.detected.name?.value ?? p.name : p.name, roll: first ? c?.detected.rollNo?.value ?? c?.detected.enrollmentNo?.value ?? p.roll : p.roll };
    });
  }
  let sheet = 0, inSheet = 0, who: string | null = null;
  return sorted.map((p) => {
    const id = (p.roll ?? p.name ?? "").toLowerCase().replace(/\s+/g, "") || null;
    const changed = !!id && !!who && id !== who;
    if (p.cover || sheet === 0 || changed) { sheet++; inSheet = 1; who = id; } else { inSheet++; if (!who && id) who = id; }
    return { pageNo: p.pageNo, kind: p.cover || changed || inSheet === 1 ? "cover" : p.read ? "page" : "unread", sheet, pageInSheet: inSheet, name: p.name, roll: p.roll };
  });
}

/** Live view while OCR runs: a page being turned over, and a running list of what each page turned out to be. */
function LiveSeparation({ d, live = false }: { d: WizardData; live?: boolean }) {
  const rows = separationLog(d.pages, d.copies);
  const latest = [...d.pages].sort((a, b) => b.pageNo - a.pageNo)[0];
  const sheets = rows.filter((r) => r.kind === "cover").length;
  const shown = live ? [...rows].reverse().slice(0, 14) : rows;
  return (
    <div className={cn("grid gap-4", live && "md:grid-cols-[220px_1fr]")}>
      {live && (
        <div className="flex flex-col items-center gap-2">
          <div className="bu-flip-stage" aria-hidden>
            <div className="bu-sheet bu-sheet-back" />
            <div className="bu-sheet bu-sheet-base">{latest?.img && /* eslint-disable-next-line @next/next/no-img-element */ <img src={latest.img} alt="" />}</div>
            <div className="bu-sheet bu-sheet-turn"><span className="bu-scanline" /></div>
          </div>
          <p className="text-center text-xs text-ink-muted" aria-live="polite">{rows.length ? <>Reading page <b className="num text-ink">{rows.length}</b>{d.batch.totalPages ? <> of <span className="num">{d.batch.totalPages}</span></> : null} · <b className="num text-ink">{sheets}</b> answer sheet{sheets === 1 ? "" : "s"} found</> : "Starting…"}</p>
        </div>
      )}
      <ol className={cn("space-y-1 text-[13px]", live ? "max-h-[300px] overflow-hidden" : "max-h-[360px] overflow-y-auto pr-1")} aria-label="Pages read">
        {!rows.length && <li className="text-ink-muted">No page has been read yet.</li>}
        {shown.map((r, i) => (
          <li key={r.pageNo} className={cn("flex items-start gap-2 rounded px-2 py-1.5", r.kind === "cover" ? "bg-ok-bg/70" : "bg-page/60", live && i === 0 && "bu-log-new")}>
            <span className="num w-14 shrink-0 text-ink-muted">Page {r.pageNo}</span>
            {r.kind === "cover" ? (
              <span className="min-w-0">
                <b className="text-ok">New answer sheet #{r.sheet}</b>
                {r.name || r.roll ? <> — {r.name ?? <i className="text-ink-muted">name not read</i>}{r.roll && <span className="num text-ink-muted"> · Roll {r.roll}</span>}</> : <span className="text-warn"> — roll number not read (check in Verify)</span>}
              </span>
            ) : (
              <span className="min-w-0 text-ink-muted">Page {r.pageInSheet} of answer sheet #{r.sheet}{r.kind === "unread" ? " · stored without OCR" : ""}</span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function ProcessStep({ d, go }: { d: WizardData; go: () => void }) {
  const s = d.batch.status;
  const ready = d.files.some((f) => f.kind === "SCAN" || f.kind === "SCAN_SINGLE") && !!d.paper;
  return (
    <Card title="Step 5 · OCR and automatic separation" sub="Each page is read; cover pages are found from several signals together (heading, roll / enrolment / copy number labels, subject…), never from a name alone. Every page ends up in exactly one answer sheet or is flagged. The original files are kept unchanged.">
      {s === "DRAFT" && d.job?.type === "PROCESS_BATCH" && (d.job.status === "QUEUED" || d.job.status === "RUNNING") && (
        // A failed attempt is retried automatically: show why, instead of offering "Start" again.
        <Notice tone="amber" title={d.job.error ? "OCR stopped with an error — trying again automatically" : "Starting OCR…"}>
          {d.job.error && <p className="break-words">{d.job.error}</p>}
          <p className="mt-1 text-xs">The portal retries a few times. If the same error keeps coming, fix it (see the message) and press Retry when it shows.</p>
        </Notice>
      )}
      {s === "DRAFT" && !(d.job?.type === "PROCESS_BATCH" && (d.job.status === "QUEUED" || d.job.status === "RUNNING")) && (
        <>
          {d.job?.status === "FAILED" && <Notice tone="error" title="OCR could not finish">{d.job.error}<div className="mt-2"><ActionButton action="retryJob" payload={{ jobId: d.job.id }} label="Retry" /></div></Notice>}
          <ul className="my-3 space-y-1 text-sm">
            <li>{d.files.some((f) => f.kind === "SCAN" || f.kind === "SCAN_SINGLE") ? "✓" : "✗"} Scanned answer sheets uploaded</li>
            <li>{d.files.some((f) => f.kind === "MAPPING") ? "✓ Copy number register uploaded" : "– Copy number register not uploaded (optional — students will be read from the covers)"}</li>
            <li>{d.paper ? "✓" : "✗"} Question paper selected</li>
          </ul>
          {d.canEdit && <ActionButton action="startProcessing" payload={{ batchId: d.batch.id }} label="Process all documents" variant="primary" size="md" disabled={!ready} />}
        </>
      )}
      {s === "PROCESSING" && (
        <div className="space-y-3">
          <Progress value={d.job?.progress ?? 0} />
          <p className="text-sm text-ink-muted">{d.job?.message ?? "Waiting to start"} · You can leave this page; processing continues in the background.</p>
          {d.job?.error && <p className="text-sm text-warn">{d.job.error}</p>}
          <LiveSeparation d={d} live />
        </div>
      )}
      {ORDER.indexOf(s) >= 2 && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <Stat label="Pages read" value={d.summary.totalPages} />
            <Stat label="Answer sheets found" value={d.summary.detectedCopies} />
            <Stat label="Auto-matched" value={d.copies.filter((c) => c.status === "MATCHED").length} tone="green" />
            <Stat label="New students registered" value={d.copies.filter((c) => c.autoRegistered).length} tone="green" />
            <Stat label="Need verification" value={d.issues.filter((i) => i.status === "OPEN").length} tone="amber" />
          </div>
          <details className="mt-3 rounded border border-line">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Page-by-page separation log</summary>
            <div className="border-t border-line p-3"><LiveSeparation d={d} /></div>
          </details>
          <Next onClick={go} />
        </>
      )}
    </Card>
  );
}

// ───────────────────────── Step 6 ─────────────────────────

function VerifyStep({ d, locked }: { d: WizardData; locked: boolean }) {
  const [tab, setTab] = useState<"issues" | "sheets" | "register" | "resolved" | "absent">("issues");
  const open = d.issues.filter((i) => i.status === "OPEN");
  const resolved = d.issues.filter((i) => i.status === "RESOLVED");
  if (ORDER.indexOf(d.batch.status) < 2) return <Card title="Step 6 · Verify students"><Notice tone="amber">Run OCR and separation first (step 5).</Notice></Card>;
  const tabs: [typeof tab, string][] = [["issues", `Verification Required (${open.length})`], ["sheets", `Answer sheets (${d.copies.length})`], ["absent", `Copy not received / Absent (${d.students.length - new Set(d.copies.filter((c) => !c.confirmations.excluded && c.studentId).map((c) => c.studentId)).size})`], ["register", "Copy register"], ["resolved", `Resolved (${resolved.length})`]];
  return (
    <Card title="Step 6 · Verify students" sub="Only uncertain or conflicting records are listed. After each correction the batch is checked again automatically." pad={false}>
      <div className="flex flex-wrap gap-1 border-b border-line px-3 pt-2" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("-mb-px border-b-2 px-3 py-2 text-[13px]", tab === k ? "border-burgundy-600 font-semibold text-burgundy-700" : "border-transparent text-ink-muted hover:text-ink")}>{l}</button>)}
      </div>
      <div className="p-4">
        {tab === "issues" && d.batch.status === "VERIFICATION" && d.canEdit && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span>Answer sheets split in the wrong places? Re-check them with the latest rules — the pages are not read again, so there is no OCR cost.</span>
            <ActionButton action="recheckSeparation" payload={{ batchId: d.batch.id }} label="Re-check separation" variant="secondary" confirm="Separate this batch again from the text already read? Corrections made on this screen will be cleared." refresh={false} onDone={() => window.location.reload()} />
          </div>
        )}
        {tab === "issues" && <NewStudentsBanner d={d} open={open} locked={locked} />}
        {tab === "issues" && (open.length ? <div className="space-y-3">{open.map((i) => <IssueCard key={i.id} i={i} d={d} locked={locked} />)}</div> : <Notice tone="green" title="Nothing needs verification">Every answer sheet is matched to a registered student and every student is accounted for. Continue to masking.</Notice>)}
        {tab === "sheets" && <SheetsTable d={d} locked={locked} />}
        {tab === "register" && (d.mapping.length ? <RegisterTable d={d} /> : <p className="text-sm text-ink-muted">No register rows were read.</p>)}
        {tab === "absent" && <StudentsWithoutCopy d={d} compact={locked} />}
        {tab === "resolved" && (
          <Table head={["Request", "Resolution", "By", "When"]} empty="No resolved requests yet.">
            {resolved.map((i) => <tr key={i.id}><td className="td max-w-md">{i.message}</td><td className="td">{i.resolution}</td><td className="td">{i.resolvedBy}</td><td className="td whitespace-nowrap">{fmtDateTime(i.resolvedAt)}</td></tr>)}
          </Table>
        )}
      </div>
    </Card>
  );
}

const CONFIRMABLE = new Set(["SUPPLEMENTARY_UNLINKED", "PAPER_MISMATCH", "NAME_MISMATCH", "LOW_CONFIDENCE", "SUBJECT_MISMATCH", "MARKED_ABSENT_BUT_FOUND", "NOT_IN_REGISTER", "DUPLICATE_STUDENT", "POSSIBLE_NEW_SHEET", "MISSING_PAGES", "DUPLICATE_PAGES", "COPY_NO_MISMATCH", "COPY_NO_NOT_DETECTED", "REGISTER_UNKNOWN_STUDENT", "REGISTER_DUPLICATE_COPY_NO", "DUPLICATE_COPY_NO"]);
const CONFIRM_HINT: Record<string, string> = {
  NAME_MISMATCH: "Roll and copy number are right — the copy stays with this student.",
  LOW_CONFIDENCE: "The roll number was read correctly — keep this student.",
  SUBJECT_MISMATCH: "The copy is of this subject — keep it in this batch.",
  MARKED_ABSENT_BUT_FOUND: "The student did write the exam — keep the copy.",
  NOT_IN_REGISTER: "The copy is genuine; the register missed this student.",
  DUPLICATE_STUDENT: "Both copies are correct as they are.",
  POSSIBLE_NEW_SHEET: "It is the same student's copy — do not split.",
  MISSING_PAGES: "The copy is complete — no page is missing.",
  DUPLICATE_PAGES: "The pages are correct — nothing was scanned twice.",
  COPY_NO_MISMATCH: "The number written on the copy is the right one.",
  COPY_NO_NOT_DETECTED: "The copy number shown here is correct.",
  REGISTER_UNKNOWN_STUDENT: "Ignore this register row.",
  REGISTER_DUPLICATE_COPY_NO: "Ignore — the register entry is acceptable.",
  DUPLICATE_COPY_NO: "The copy numbers are correct as they are.",
};
const FIELD_LABEL: Record<string, string> = { name: "Name", rollNo: "Roll No", enrollmentNo: "Enrollment", copyNo: "Copy No", subject: "Subject", subjectCode: "Subject code", examination: "Examination", examDate: "Exam date", college: "College", collegeCode: "College code", semester: "Semester", course: "Course", session: "Session" };

function IssueCard({ i, d, locked }: { i: WizardData["issues"][number]; d: WizardData; locked: boolean }) {
  const copy = d.copies.find((c) => c.id === i.copyId);
  const student = d.students.find((s) => s.id === (i.studentId ?? copy?.studentId));
  const sug = i.suggestion ?? {};
  const exp = (i.expected ?? {}) as Record<string, string>;
  const run = async (step: Record<string, unknown>, ok = "Saved. The batch was checked again.") => { try { await act("verify", { batchId: d.batch.id, step }); toast.success(ok); window.location.reload(); } catch (e) { toast.error((e as Error).message); } };
  const otherSheets = d.copies.filter((c) => c.id !== copy?.id && !c.confirmations.excluded);
  const studentOpts = d.students.map((s) => ({ value: s.id, label: `${s.rollNo} — ${s.name}` }));
  return (
    <div className="rounded border border-warn/40 bg-white">
      <div className="flex gap-3 border-b border-line bg-warn-bg/60 px-4 py-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warn" />
        <div className="min-w-0 flex-1"><p className="text-sm font-semibold text-ink">{i.message}</p><p className="mt-0.5 text-xs text-ink-muted">{humanize(i.type)}{i.pages.length > 0 && ` · scanned pages ${i.pages[0]}${i.pages.length > 1 ? `–${i.pages[i.pages.length - 1]}` : ""}`}{copy && ` · answer sheet ${copy.seq}`}</p></div>
      </div>
      <div className={`grid gap-4 p-4 ${copy?.first ? "md:grid-cols-[150px_1fr]" : ""}`}>
        {copy?.first && <a href={copy.first} target="_blank" className="block"><img src={copy.first} alt={`First page of answer sheet ${copy.seq}`} className="w-full rounded border border-line" /></a>}
        <div className="min-w-0 space-y-3 text-sm">
          <div className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            <Row k="Student" v={student ? `${student.name}` : "Not identified"} />
            {!copy ? <>
            <Row k="Roll number" v={<span className="num">{student?.rollNo ?? exp.rollNo ?? "—"}</span>} />
            <Row k="Copy number" v={exp.copyNo ? <><span className="num">{exp.copyNo}</span><span className="text-ink-muted"> (from register)</span></> : "—"} />
            <Row k="Answer sheet" v={<span className="font-medium text-bad">Not found in the scan</span>} />
            </> : <>
            <Row k="Roll number" v={<>{copy?.detected.rollNo ? <Detected f={copy.detected.rollNo} /> : <span className="text-bad">not read</span>}{(student?.rollNo || exp.rollNo) && <span className="text-ink-muted"> · expected {student?.rollNo ?? exp.rollNo}</span>}</>} />
            <Row k="Copy number" v={<>{copy?.copyNo ? <span className="num">{copy.copyNo}</span> : <span className="text-bad">not read</span>}{exp.copyNo && <span className="text-ink-muted"> · register {exp.copyNo}</span>}</>} />
            <Row k="Scanned pages" v={i.pages.length ? `${i.pages[0]}–${i.pages[i.pages.length - 1]} (${i.pages.length})` : "—"} />
            </>}
          </div>
          {copy && Object.keys(copy.detected).length > 0 && (
            <details className="rounded border border-line bg-page px-3 py-2"><summary className="cursor-pointer text-[13px] font-medium">OCR-extracted information</summary>
              <dl className="mt-2 grid gap-x-6 gap-y-0.5 text-[13px] sm:grid-cols-2">{Object.entries(copy.detected).map(([k, v]) => <div key={k} className="flex gap-2"><dt className="w-28 shrink-0 text-ink-muted">{FIELD_LABEL[k] ?? k}</dt><dd><Detected f={v} /></dd></div>)}</dl>
            </details>
          )}
          {typeof sug.label === "string" && <p className="rounded border border-navy-100 bg-navy-50 px-3 py-2 text-[13px] text-navy-800"><b>Suggested:</b> {sug.label}{typeof sug.reason === "string" ? ` — ${sug.reason}` : ""}</p>}
          {!locked && (
            <div className="space-y-3 pt-1">
              {i.type === "NEW_STUDENT" && copy && <NewStudentActions d={d} copyId={copy.id} ns={(sug.newStudent ?? {}) as NewStudentData} run={run} />}
              {(typeof sug.copyNo === "string" || (typeof sug.studentId === "string" && !student) || sug.action === "SPLIT") && copy && (
                <div className="rounded border border-ok/30 bg-ok-bg/60 p-3">
                  <p className="mb-2 text-xs font-semibold text-ok">Recommended — one click fixes it</p>
                  <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(210px,1fr))]">
                    {typeof sug.copyNo === "string" && <Tile hint={`Replace the number read on the copy with ${String(sug.copyNo)} from the copy register.`}><button className={btnClass("primary", "sm")} onClick={() => run({ action: "setCopyNo", copyId: copy.id, copyNo: sug.copyNo })}>Use register copy number {String(sug.copyNo)}</button></Tile>}
                    {typeof sug.studentId === "string" && !student && <Tile hint={`${String(sug.label ?? "")}`}><button className={btnClass("primary", "sm")} onClick={() => run({ action: "setStudent", copyId: copy.id, studentId: sug.studentId })}>Link to suggested student</button></Tile>}
                    {sug.action === "SPLIT" && <Tile hint={`Page ${String(sug.atPage)} looks like a new cover page. A separate answer sheet will start from it.`}><button className={btnClass("primary", "sm")} onClick={() => run({ action: "split", copyId: copy.id, atPageNo: sug.atPage })}>Split at page {String(sug.atPage)}</button></Tile>}
                  </div>
                </div>
              )}
              <div>
                <p className="mb-2 text-xs font-semibold text-ink-muted">{copy ? "Or choose what is right after looking at the cover page" : "Choose one"}</p>
                <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(210px,1fr))]">
                  {CONFIRMABLE.has(i.type) && <Tile hint={CONFIRM_HINT[i.type] ?? "Everything is fine — keep this copy as it is."}><ActionButton action="verify" payload={{ batchId: d.batch.id, step: { action: "confirm", issueId: i.id } }} label="Yes, this is correct" title="Confirm as correct" fields={[{ name: "note", label: "Note (optional)", type: "textarea" }]} refresh={false} onDone={() => window.location.reload()} /></Tile>}
                  {copy && <Tile hint={student ? "This copy belongs to another student." : "Choose whose copy this is."}><StepForm label={student ? "Change student" : "Choose student"} fields={[{ name: "studentId", label: "Student", type: "select", options: studentOpts, required: true, defaultValue: (sug.studentId as string) ?? student?.id }]} onSubmit={(v) => run({ action: "setStudent", copyId: copy.id, studentId: v.studentId })} /></Tile>}
                  {copy && <Tile hint="The copy number was read wrongly or written wrongly."><StepForm label="Fix copy number" fields={[{ name: "copyNo", label: "Copy number", required: true, defaultValue: (sug.copyNo as string) ?? copy.copyNo ?? "" }]} onSubmit={(v) => run({ action: "setCopyNo", copyId: copy.id, copyNo: v.copyNo })} /></Tile>}
                  {copy && copy.pages.length > 1 && <Tile hint="Two students' copies got joined into one."><StepForm label="Split into two copies" fields={[{ name: "atPageNo", label: "The second copy starts at scanned page", type: "select", required: true, options: copy.pages.slice(1).map((p) => ({ value: String(p), label: `Page ${p}` })), defaultValue: sug.atPage ? String(sug.atPage) : undefined }]} onSubmit={(v) => run({ action: "split", copyId: copy.id, atPageNo: Number(v.atPageNo) })} /></Tile>}
                  {copy && otherSheets.length > 0 && <Tile hint="These pages belong to another student's copy."><StepForm label="Join with another copy" fields={[{ name: "intoCopyId", label: "Add these pages to", type: "select", required: true, options: otherSheets.map((c) => ({ value: c.id, label: `Answer sheet ${c.seq} (pages ${c.pages[0]}–${c.pages[c.pages.length - 1]})${c.studentId ? ` — ${d.students.find((s) => s.id === c.studentId)?.name}` : ""}` })) }]} onSubmit={(v) => run({ action: "merge", copyId: copy.id, intoCopyId: v.intoCopyId })} /></Tile>}
                  {copy && ["MISSING_PAGES", "DUPLICATE_PAGES", "NO_COVER_PAGE", "ROLL_NOT_DETECTED"].includes(i.type) && <Tile hint="A page was missed or is unclear — upload only those pages."><ReuploadPages d={d} copyId={copy.id} pages={copy.pages} pageIds={copy.pageIds} /></Tile>}
                  {copy && i.type === "NO_COVER_PAGE" && <Tile hint="Blank or extra pages — kept aside, not deleted."><StepForm label="Not a student's page" fields={[{ name: "reason", label: "Reason (pages are kept, not deleted)", required: true, defaultValue: "Blank / separator pages" }]} onSubmit={(v) => run({ action: "excludeCopy", copyId: copy.id, reason: v.reason })} /></Tile>}
                  {i.type === "NO_ANSWER_SHEET" && i.studentId && <Tile hint={`${student?.name ?? "This student"}'s copy was not scanned — upload it now (PDF or photos).`}><UploadStudentCopy d={d} studentId={i.studentId} label="Upload copy" /></Tile>}
                  {i.type === "NO_ANSWER_SHEET" && i.studentId && <Tile hint="The student did not write this exam."><StepForm label="Student was absent" fields={[{ name: "reason", label: "Reason", required: true, defaultValue: "Absent in the examination" }]} onSubmit={(v) => run({ action: "markAbsent", studentId: i.studentId, reason: v.reason })} /></Tile>}
                </div>
                {i.type === "NO_ANSWER_SHEET" && <p className="mt-2 text-xs text-ink-muted">If the copy is already in the scan but was not recognised, open the “Answer sheets” tab and use “Change student” on that copy.</p>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
type NewStudentData = { name?: string; rollNo?: string; enrollmentNo?: string };

/** A cover shows a roll number that is not in the student list: add the student from the cover details. */
function NewStudentActions({ d, copyId, ns, run }: { d: WizardData; copyId: string; ns: NewStudentData; run: (step: Record<string, unknown>, ok?: string) => Promise<void> }) {
  const complete = !!ns.name && ns.name.length >= 2 && !!ns.rollNo;
  const fields = [
    { name: "name", label: "Student name", required: true, defaultValue: ns.name ?? "" },
    { name: "rollNo", label: "Roll number", required: true, defaultValue: ns.rollNo ?? "" },
    { name: "enrollmentNo", label: "Enrollment number (if on the cover)", defaultValue: ns.enrollmentNo ?? "", hint: "Leave blank if not written — the admin can add it later." },
  ];
  const submit = (v: Record<string, string>) => run({ action: "createStudent", copyId, name: v.name, rollNo: v.rollNo, enrollmentNo: v.enrollmentNo || undefined }, "Student added and linked to this copy.");
  return (
    <div className="rounded border border-ok/30 bg-ok-bg/60 p-3">
      <p className="mb-2 text-xs font-semibold text-ok">New student — check the details read from the cover</p>
      <div className="grid gap-2 grid-cols-[repeat(auto-fill,minmax(210px,1fr))]">
        {complete && <Tile hint={`Adds ${ns.name} (Roll ${ns.rollNo}${ns.enrollmentNo ? `, Enrollment ${ns.enrollmentNo}` : ""}) to this section for this subject, and links this copy.`}><button className={btnClass("primary", "sm")} onClick={() => run({ action: "createStudent", copyId, name: ns.name, rollNo: ns.rollNo, enrollmentNo: ns.enrollmentNo || undefined }, "Student added and linked to this copy.")}>Add as new student</button></Tile>}
        <Tile hint={complete ? "Name or roll number was read wrongly — correct it, then add." : "Part of the cover could not be read — type the missing details, then add."}><StepForm label={complete ? "Correct details and add" : "Fill details and add"} fields={fields} onSubmit={submit} /></Tile>
      </div>
    </div>
  );
}

/** One click for every new student found on the covers whose name and roll number were both read. */
function NewStudentsBanner({ d, open, locked }: { d: WizardData; open: WizardData["issues"]; locked: boolean }) {
  const news = open.filter((i) => i.type === "NEW_STUDENT");
  if (news.length < 2 || locked) return null;
  const ready = news.filter((i) => { const n = (i.suggestion?.newStudent ?? {}) as NewStudentData; return !!n.name && n.name.length >= 2 && !!n.rollNo; });
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded border border-navy-100 bg-navy-50 px-4 py-3">
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-navy-800">{news.length} students on the covers are not in the student list yet</p>
        <p className="text-xs text-ink-muted">{ready.length} have both name and roll number read — they can be added in one go. Check the names below first.{news.length > ready.length ? ` ${news.length - ready.length} need details typed in.` : ""}</p>
      </div>
      {ready.length > 0 && <ActionButton action="verify" payload={{ batchId: d.batch.id, step: { action: "createAllStudents" } }} label={`Add all ${ready.length} new students`} variant="primary" confirm={`Add ${ready.length} new students to this section using the names and roll numbers read from the covers?`} refresh={false} onDone={() => window.location.reload()} />}
    </div>
  );
}

function Tile({ hint, children }: { hint: string; children: React.ReactNode }) {
  // Button always fits the tile: full width, text wraps instead of being cut off.
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded border border-line bg-white p-2.5">
      <div className="w-full [&>button]:h-auto [&>button]:min-h-8 [&>button]:w-full [&>button]:whitespace-normal [&>button]:py-1.5 [&>button]:text-center [&>button]:leading-snug">{children}</div>
      <p className="text-[12px] leading-snug text-ink-muted">{hint}</p>
    </div>
  );
}

/** Upload the answer sheet of a registered student whose copy was not in the bulk scan. */
function UploadStudentCopy({ d, studentId, label }: { d: WizardData; studentId: string; label: string }) {
  const [open, setOpen] = useState(false);
  const s = d.students.find((x) => x.id === studentId);
  return (
    <>
      <button className={btnClass("blue", "sm")} onClick={() => setOpen(true)}>{label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Upload answer sheet — ${s?.name ?? ""} (${s?.rollNo ?? ""})`}>
        <p className="mb-3 text-sm text-ink-muted">Upload the full answer sheet of this student only (PDF, or JPEG/PNG photos of each page). It is read, linked to this student and checked again automatically.</p>
        <FileUpload accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff" label="Choose file" onUploaded={async (f) => { try { await act("verify", { batchId: d.batch.id, step: { action: "uploadStudentCopy", studentId, fileId: f.id } }); toast.success("Answer sheet added and linked"); window.location.reload(); } catch (e) { toast.error((e as Error).message); } }} />
      </Dialog>
    </>
  );
}

const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <div className="flex gap-2"><span className="w-28 shrink-0 text-ink-muted">{k}</span><span className="min-w-0 font-medium">{v}</span></div>;
const Detected = ({ f }: { f: { value: string; conf: number } }) => <span>{f.value} <span className={cn("text-[11px]", f.conf < 0.85 ? "text-warn" : "text-ink-soft")}>({Math.round(f.conf * 100)}%)</span></span>;

function StepForm({ label, fields, onSubmit }: { label: string; fields: Field[]; onSubmit: (v: Record<string, string>) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button className={btnClass("secondary", "sm")} onClick={() => { setV(Object.fromEntries(fields.filter((f) => f.defaultValue != null).map((f) => [f.name, String(f.defaultValue)]))); setOpen(true); }}>{label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={label}>
        <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); await onSubmit(v); setBusy(false); }}>
          <Fields fields={fields} values={v} set={(k, x) => setV((s) => ({ ...s, [k]: String(x) }))} />
          <div className="mt-4 flex justify-end gap-2"><button type="button" className={btnClass("secondary")} onClick={() => setOpen(false)}>Cancel</button><button className={btnClass("primary")} disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
        </form>
      </Dialog>
    </>
  );
}

function ReuploadPages({ d, copyId, pages, pageIds }: { d: WizardData; copyId: string; pages: number[]; pageIds: string[] }) {
  const [open, setOpen] = useState(false);
  const [replace, setReplace] = useState<string[]>([]);
  return (
    <>
      <button className={btnClass("secondary", "sm")} onClick={() => setOpen(true)}>Upload missing pages</button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Re-upload only the affected pages">
        <p className="mb-2 text-sm text-ink-muted">Upload a PDF or image with just the missing or unclear pages. They are added to this answer sheet; there is no need to upload the whole batch again.</p>
        <p className="label">Pages to replace (optional — they are kept but set aside)</p>
        <div className="mb-3 flex flex-wrap gap-2">{pages.map((p, k) => <label key={p} className="flex items-center gap-1 text-sm"><input type="checkbox" className="accent-burgundy-600" checked={replace.includes(pageIds[k])} onChange={(e) => setReplace(e.target.checked ? [...replace, pageIds[k]] : replace.filter((x) => x !== pageIds[k]))} />Page {p}</label>)}</div>
        <FileUpload accept=".pdf,.jpg,.jpeg,.png,.tif,.tiff" onUploaded={async (f) => { try { await act("verify", { batchId: d.batch.id, step: { action: "replacePages", copyId, fileId: f.id, replacePageIds: replace } }); toast.success("Pages added and the batch checked again"); window.location.reload(); } catch (e) { toast.error((e as Error).message); } }} />
      </Dialog>
    </>
  );
}

function SheetsTable({ d, locked }: { d: WizardData; locked: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const byStudent = useMemo(() => new Map(d.students.map((s) => [s.id, s])), [d.students]);
  const set = d.pages.filter((p) => p.excluded);
  return (
    <div className="space-y-3">
      <Table head={["", "Sheet", "Scanned pages", "Student", "Copy No", "OCR confidence", "Status", ""]}>
        {d.copies.map((c) => {
          const s = c.studentId ? byStudent.get(c.studentId) : null;
          return [
            <tr key={c.id} className={c.confirmations.excluded ? "opacity-60" : ""}>
              <td className="td w-16">{c.first && <img src={c.first} alt="" className="h-16 w-12 rounded border border-line object-cover object-top" />}</td>
              <td className="td font-medium">{c.seq}{c.anonymousId && <div className="text-xs font-normal text-ink-muted">{c.anonymousId}</div>}</td>
              <td className="td num">{c.pages.length ? `${c.pages[0]}–${c.pages[c.pages.length - 1]}` : "—"} <span className="text-ink-muted">({c.pages.length})</span></td>
              <td className="td">{s ? <>{s.name}<div className="text-xs text-ink-muted">{s.rollNo}</div></> : c.confirmations.excluded ? <span className="text-ink-muted">Not an answer sheet</span> : <span className="text-bad">Not identified</span>}</td>
              <td className="td num">{c.copyNo ?? "—"}</td>
              <td className="td num">{c.confidence != null ? <span className={c.confidence < 0.85 ? "text-warn" : ""}>{Math.round(c.confidence * 100)}%</span> : "—"}</td>
              <td className="td"><Status s={c.status} />{c.autoRegistered && <div className="mt-1"><Badge tone="green">New Student — Automatically Registered</Badge></div>}{c.sectionNote && <div className="mt-1"><Badge tone="blue">{c.sectionNote}</Badge></div>}{c.confirmations.identity && <div className="mt-0.5 text-[11px] text-ink-muted">confirmed by {c.confirmations.identity.by}</div>}</td>
              <td className="td text-right"><button className={btnClass("ghost", "sm")} onClick={() => setOpenId(openId === c.id ? null : c.id)}>{openId === c.id ? "Hide pages" : "Pages"}</button></td>
            </tr>,
            openId === c.id && <tr key={c.id + "x"}><td colSpan={8} className="td bg-page"><PageStrip d={d} copyId={c.id} locked={locked} /></td></tr>,
          ];
        })}
      </Table>
      {set.length > 0 && <Notice title={`${set.length} page(s) set aside (kept, not evaluated)`}>{set.map((p) => `page ${p.pageNo}: ${p.excluded}`).join(" · ")}</Notice>}
    </div>
  );
}

function PageStrip({ d, copyId, locked }: { d: WizardData; copyId: string; locked: boolean }) {
  const c = d.copies.find((x) => x.id === copyId)!;
  const pages = c.pageIds.map((id) => d.pages.find((p) => p.id === id)!);
  const run = async (step: Record<string, unknown>) => { try { await act("verify", { batchId: d.batch.id, step }); toast.success("Saved. The batch was checked again."); window.location.reload(); } catch (e) { toast.error((e as Error).message); } };
  const move = (k: number, dir: -1 | 1) => { const ids = [...c.pageIds]; [ids[k], ids[k + dir]] = [ids[k + dir], ids[k]]; run({ action: "reorder", copyId, pageIds: ids }); };
  return (
    <div className="flex gap-3 overflow-x-auto pb-1">
      {pages.map((p, k) => (
        <div key={p.id} className="w-36 shrink-0 rounded border border-line bg-white p-1.5 text-[12px]">
          {p.img && <a href={p.img} target="_blank"><img src={p.img} alt={`Scanned page ${p.pageNo}`} className="h-44 w-full rounded object-cover object-top" /></a>}
          <div className="mt-1 flex items-center justify-between"><span className="font-medium">Page {p.pageNo}</span>{p.cover ? <Badge tone="blue">Cover</Badge> : p.possible ? <Badge tone="amber">Cover?</Badge> : p.label ? <span className="text-ink-muted">p.{p.label}</span> : null}</div>
          {!locked && (
            <div className="mt-1 flex flex-wrap gap-1">
              <button className="rounded border border-line px-1.5 hover:bg-page disabled:opacity-40" disabled={k === 0} onClick={() => move(k, -1)} aria-label="Move earlier"><ChevronUp className="h-3.5 w-3.5 -rotate-90" /></button>
              <button className="rounded border border-line px-1.5 hover:bg-page disabled:opacity-40" disabled={k === pages.length - 1} onClick={() => move(k, 1)} aria-label="Move later"><ChevronDown className="h-3.5 w-3.5 -rotate-90" /></button>
              {k > 0 && <button className="rounded border border-line px-1.5 hover:bg-page" onClick={() => run({ action: "split", copyId, atPageNo: p.pageNo })}>Split here</button>}
              <select className="w-full rounded border border-line text-[11px]" value="" onChange={(e) => e.target.value === "__aside" ? run({ action: "excludePage", pageId: p.id, reason: "Set aside by uploader (blank or duplicate page)" }) : e.target.value && run({ action: "movePage", pageId: p.id, toCopyId: e.target.value })}>
                <option value="">Move page…</option>
                {d.copies.filter((x) => x.id !== copyId).map((x) => <option key={x.id} value={x.id}>to sheet {x.seq}</option>)}
                <option value="__aside">Set aside (keep, don't evaluate)</option>
              </select>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// ───────────────────────── Steps 7–8 ─────────────────────────

function MaskStep({ d, locked }: { d: WizardData; locked: boolean }) {
  const s = d.batch.status;
  const open = d.issues.filter((i) => i.status === "OPEN").length;
  const [edit, setEdit] = useState<string | null>(null);
  return (
    <Card title="Step 7 · Masking and anonymous IDs" sub="Name, roll number, enrolment number, copy number, signature and barcode are permanently blacked out in a separate evaluation copy (images only — nothing can be recovered). The original is kept securely. Evaluators see only the anonymous ID.">
      {s === "VERIFICATION" && (open ? <Notice tone="amber">Resolve the {open} open verification request(s) first.</Notice> : d.canEdit && <ActionButton action="startMasking" payload={{ batchId: d.batch.id }} label="Start masking" variant="primary" size="md" />)}
      {s === "MASKING" && <div className="space-y-2"><Progress value={d.job?.progress ?? 0} /><p className="text-sm text-ink-muted">{d.job?.message ?? "Waiting to start"}</p></div>}
      {ORDER.indexOf(s) >= 4 && (
        <>
          {d.copies.some((c) => c.maskStatus === "STALE") && <Notice tone="amber">Some sheets changed after masking. Mask again before completing.</Notice>}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
            {d.copies.filter((c) => c.masked).map((c) => (
              <div key={c.id} className="rounded border border-line bg-white p-2 text-[12px]">
                <img src={`${c.masked}?page=1&dpi=60`} alt={`Masked first page of ${c.anonymousId}`} className="h-52 w-full rounded border border-line object-cover object-top" loading="lazy" />
                <p className="mt-1 font-semibold">{c.anonymousId}</p>
                <p className="text-ink-muted">{c.pages.length} pages</p>
                <div className="mt-1 flex gap-2"><a className="link" href={c.masked!} target="_blank">Open <ExternalLink className="inline h-3 w-3" /></a>{s === "READY" && !locked && <button className="link" onClick={() => setEdit(c.id)}>Adjust</button>}</div>
              </div>
            ))}
          </div>
          {s === "READY" && d.canEdit && d.copies.some((c) => c.maskStatus === "STALE") && <div className="mt-3"><ActionButton action="startMasking" payload={{ batchId: d.batch.id }} label="Mask again" variant="primary" /></div>}
          {edit && <MaskEditor d={d} copyId={edit} onClose={() => setEdit(null)} />}
        </>
      )}
      {ORDER.indexOf(s) < 2 && <Notice tone="amber">Masking happens after verification.</Notice>}
    </Card>
  );
}

function ReviewStats({ d }: { d: WizardData }) {
  const s = d.summary;
  const items: [string, React.ReactNode, ("red" | "green" | "amber" | "blue")?][] = [
    ["Total pages", s.totalPages], ["Detected answer sheets", s.detectedCopies], ["Registered students", s.registeredStudents], ["Matched", s.matched, "green"],
    ["Unmatched", s.unmatched, s.unmatched ? "red" : undefined], ["Duplicates", s.duplicates, s.duplicates ? "red" : undefined], ["Absent", s.absent], ["OCR errors", s.ocrErrors, s.ocrErrors ? "amber" : undefined],
    ["Masking", s.maskingStatus, s.maskingStatus === "Complete" ? "green" : "amber"], ["Question paper", humanize(s.paperStatus), s.paperStatus === "VERIFIED" ? "green" : "amber"], ["Open verification requests", s.openIssues, s.openIssues ? "amber" : "green"], ["Pages set aside", s.excludedPages],
  ];
  return <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">{items.map(([l, v, t]) => <Stat key={l} label={l} value={v} tone={t} />)}</div>;
}
function ReviewStep({ d }: { d: WizardData }) {
  return (
    <Card title="Step 8 · Review" sub="Completion summary for this batch.">
      <ReviewStats d={d} />
      <div className="mt-4"><StudentsWithoutCopy d={d} /></div>
    </Card>
  );
}

/**
 * Registered students (from the student list / copy register) who have no answer sheet in this upload:
 * shown by roll number with the reason, so the uploader sees exactly whose copy did not come.
 */
function StudentsWithoutCopy({ d, compact }: { d: WizardData; compact?: boolean }) {
  const linked = new Set(d.copies.filter((c) => !c.confirmations.excluded && c.studentId).map((c) => c.studentId));
  const absent = new Map(d.absentees.map((a) => [a.studentId, a]));
  const reg = new Map(d.mapping.filter((m) => m.studentId).map((m) => [m.studentId!, m]));
  const rows = d.students.filter((s) => !linked.has(s.id)).map((s) => {
    const a = absent.get(s.id), m = reg.get(s.id);
    return { s, absent: a, regCopy: m?.copyNo ?? null, regAbsent: m?.attendance === "ABSENT", inRegister: !!m };
  });
  const missing = rows.filter((r) => !r.absent);
  const absentRows = rows.filter((r) => r.absent);
  const present = d.students.length - rows.length;
  if (!rows.length) return <Notice tone="green" title="Every registered student has an answer sheet">{present} of {d.students.length} students' answer sheets were found in this upload.</Notice>;
  return (
    <div className="space-y-3">
      <p className="text-sm"><b className="num">{present}</b> of <b className="num">{d.students.length}</b> registered students have an answer sheet in this upload.
        {absentRows.length > 0 && <> <b className="num">{absentRows.length}</b> marked absent.</>}
        {missing.length > 0 && <> <b className="num text-bad">{missing.length}</b> copy not received.</>}</p>
      {missing.length > 0 && (
        <div className="rounded border border-bad/25">
          <p className="border-b border-bad/20 bg-bad-bg px-3 py-2 text-sm font-semibold text-bad">Copy not received — {missing.length} student{missing.length > 1 ? "s" : ""}</p>
          <ul className="divide-y divide-line">
            {missing.map((r) => (
              <li key={r.s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{r.s.name} <span className="num font-normal text-ink-muted">· {r.s.rollNo}</span></p>
                  <p className="text-xs text-ink-muted">Enrollment <span className="num">{r.s.enrollmentNo}</span> · {!r.inRegister ? "Not in copy register" : r.regAbsent ? "Register: absent" : r.regCopy ? <>Register: present, copy no <span className="num">{r.regCopy}</span></> : "Register: present"}</p>
                </div>
                {!compact && d.canEdit && ["VERIFICATION", "READY"].includes(d.batch.status) && <div className="flex shrink-0 flex-wrap gap-2"><UploadStudentCopy d={d} studentId={r.s.id} label="Upload copy" /><MarkAbsentInline d={d} studentId={r.s.id} /></div>}
              </li>
            ))}
          </ul>
          <p className="px-3 py-2 text-xs text-ink-muted">If the student wrote the exam, find the sheet under “Answer sheets” and link it, or re-upload the missing pages. Otherwise mark the student absent. The batch cannot be completed until every student is accounted for.</p>
        </div>
      )}
      {absentRows.length > 0 && (
        <div className="rounded border border-line">
          <p className="border-b border-line bg-page px-3 py-2 text-sm font-semibold">Absent — {absentRows.length} student{absentRows.length > 1 ? "s" : ""}</p>
          <ul className="divide-y divide-line">
            {absentRows.map((r) => (
              <li key={r.s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{r.s.name} <span className="num font-normal text-ink-muted">· {r.s.rollNo}</span></p>
                  <p className="text-xs text-ink-muted">{r.absent!.reason} · marked by {r.absent!.markedBy === "SYSTEM" ? "copy register" : r.absent!.markedBy}</p>
                </div>
                {!compact && d.canEdit && ["VERIFICATION", "READY"].includes(d.batch.status) && <ActionButton action="verify" payload={{ batchId: d.batch.id, step: { action: "unmarkAbsent", studentId: r.s.id } }} label="Remove absent" variant="secondary" refresh={false} onDone={() => window.location.reload()} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function MarkAbsentInline({ d, studentId }: { d: WizardData; studentId: string }) {
  return <StepForm label="Student was absent" fields={[{ name: "reason", label: "Reason", required: true, defaultValue: "Absent in the examination" }]} onSubmit={async (v) => { try { await act("verify", { batchId: d.batch.id, step: { action: "markAbsent", studentId, reason: v.reason } }); toast.success("Marked absent"); window.location.reload(); } catch (e) { toast.error((e as Error).message); } }} />;
}

function History({ d }: { d: WizardData }) {
  if (!d.history.length) return null;
  return (
    <Card title="Audit history" sub="Every correction with the original OCR reading, the change, who made it and when." pad={false}>
      <ul className="max-h-80 divide-y divide-line overflow-y-auto">
        {d.history.map((h) => {
          const m = h.metadata as { before?: unknown; after?: unknown } | null;
          return (
            <li key={h.id} className="px-4 py-2 text-[13px]">
              <div className="flex flex-wrap justify-between gap-2"><span className="font-medium">{h.summary ?? humanize(h.action)}</span><span className="text-ink-muted">{h.actor} · {fmtDateTime(h.at)}</span></div>
              {m?.before != null && <details className="mt-1 text-xs text-ink-muted"><summary className="cursor-pointer">Original OCR / previous value</summary><pre className="mt-1 overflow-x-auto whitespace-pre-wrap rounded bg-page p-2">{JSON.stringify({ before: m.before, after: m.after }, null, 1).slice(0, 1500)}</pre></details>}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Shown while a question paper is being read: a paper being scanned, and what is being worked out right now. */
const PAPER_STAGES = ["Reading the page", "Separating instructions from questions", "Finding questions and parts (a), (b)…", "Reading the marks of each question", "Checking choices like \u201cattempt any two\u201d", "Checking the marks add up to the maximum"];
export function PaperReading() {
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI((x) => Math.min(x + 1, PAPER_STAGES.length - 1)), 4000); return () => clearInterval(t); }, []);
  return (
    <div className="mb-4 flex flex-wrap items-center gap-6 rounded-md border border-line bg-white p-4" role="status" aria-live="polite">
      <div className="bu-qp" aria-hidden>
        <div className="bu-qp-head" />
        <div className="bu-qp-line w-3/5" /><div className="bu-qp-line w-2/5" />
        {[0, 1, 2].map((q) => (
          <div key={q} className={`bu-qp-q ${i >= 2 && q <= i - 2 ? "bu-qp-found" : ""}`}>
            <div className="flex items-center gap-1"><div className="bu-qp-line w-4/5" /><span className={`bu-qp-mark ${i >= 3 ? "bu-qp-mark-on" : ""}`} /></div>
            <div className="bu-qp-line ml-2 w-3/5" /><div className="bu-qp-line ml-2 w-1/2" />
          </div>
        ))}
        <span className="bu-qp-scan" />
      </div>
      <div className="min-w-[200px] flex-1">
        <p className="text-sm font-semibold text-ink">Reading the question paper…</p>
        <ul className="mt-2 space-y-1.5 text-[13px]">
          {PAPER_STAGES.map((t, k) => (
            <li key={t} className={`flex items-center gap-2 ${k < i ? "text-ink-muted" : k === i ? "font-medium text-ink bu-log-new" : "text-ink-soft"}`}>
              <span className={`inline-flex h-4 w-4 flex-none items-center justify-center rounded-full text-[10px] ${k < i ? "bg-green-600 text-white" : k === i ? "bu-qp-dot" : "border border-line"}`}>{k < i ? "✓" : ""}</span>
              {t}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
