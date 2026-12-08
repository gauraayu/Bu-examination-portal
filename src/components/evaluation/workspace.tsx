"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  MousePointer2, Pen, Highlighter, Check, X, Underline, Circle, Square, Type, MessageSquare, Stamp, Eraser, Undo2, Redo2, ZoomIn, ZoomOut, RotateCw,
  ChevronLeft, ChevronRight, PanelLeftClose, PanelLeftOpen, Save, Send, Maximize2, Minimize2, PanelRight, PictureInPicture2, GripHorizontal, MoveUpRight,
} from "lucide-react";
import { act, Dialog } from "../client";
import { Badge, btnClass } from "../ui";
import { cn } from "@/lib/utils";
import { computeTotal, validateMark, type SchemeQ } from "@/lib/marking";

type Q = SchemeQ & { text: string | null; section: string | null };
type Mark = { questionId: string; marks: number | null; notAttempted: boolean; remarks: string };
type Ann = { clientId: string; page: number; type: string; data: Record<string, unknown> };
type Tool = "select" | "pen" | "bluepen" | "highlight" | "tick" | "cross" | "underline" | "arrow" | "circle" | "rect" | "text" | "comment" | "stamp" | "eraser";

const TOOLS: { id: Tool; label: string; icon: React.ComponentType<{ className?: string }>; color?: string }[] = [
  { id: "select", label: "Scroll / select", icon: MousePointer2 },
  { id: "pen", label: "Red pen", icon: Pen, color: "text-[#c81e1e]" },
  { id: "bluepen", label: "Blue pen", icon: Pen, color: "text-[#1d4ed8]" },
  { id: "tick", label: "Tick (stays on)", icon: Check, color: "text-[#c81e1e]" },
  { id: "cross", label: "Cross (stays on)", icon: X, color: "text-[#c81e1e]" },
  { id: "highlight", label: "Highlight", icon: Highlighter, color: "text-[#ca8a04]" },
  { id: "underline", label: "Underline", icon: Underline },
  { id: "arrow", label: "Arrow", icon: MoveUpRight },
  { id: "circle", label: "Circle", icon: Circle },
  { id: "rect", label: "Rectangle", icon: Square },
  { id: "text", label: "Text", icon: Type },
  { id: "comment", label: "Comment", icon: MessageSquare },
  { id: "stamp", label: "Marks stamp", icon: Stamp },
  { id: "eraser", label: "Eraser (click a mark)", icon: Eraser },
];
const VB = 1000; // SVG width units; height = VB * aspect

export function Workspace(p: {
  evaluation: { id: string; status: string; kind: string; overallRemarks: string; updatedAt: string };
  copy: { anonymousId: string; pages: number; url: string };
  paper: { url: string; pages: number; isPdf: boolean; modelAnswer: string | null };
  subject: string; maxMarks: number; step: number; questions: Q[]; marks: Mark[]; annotations: Ann[]; queue: { id: string; status: string; anonymousId: string }[];
}) {
  const readOnly = p.evaluation.status === "SUBMITTED";
  const leaves = useMemo(() => p.questions.filter((q) => !p.questions.some((k) => k.parentId === q.id)), [p.questions]);
  const [marks, setMarks] = useState<Record<string, Mark>>(() => Object.fromEntries(leaves.map((q) => [q.id, p.marks.find((m) => m.questionId === q.id) ?? { questionId: q.id, marks: null, notAttempted: false, remarks: "" }])));
  const [anns, setAnns] = useState<Ann[]>(p.annotations);
  const [undo, setUndo] = useState<Ann[][]>([]);
  const [redo, setRedo] = useState<Ann[][]>([]);
  const [remarks, setRemarks] = useState(p.evaluation.overallRemarks);
  const [tool, setTool] = useState<Tool>("select");
  const [zoom, setZoom] = useState(1);
  const [rot, setRot] = useState(0);
  const [qpOpen, setQpOpen] = useState(true);
  const [base, setBase] = useState(760);
  const centre = useRef<HTMLDivElement>(null);
  useEffect(() => { const fit = () => { const w = centre.current?.clientWidth ?? 800; setBase(Math.max(360, Math.min(1000, w - 64))); }; fit(); window.addEventListener("resize", fit); return () => window.removeEventListener("resize", fit); }, [qpOpen]);
  const [sel, setSel] = useState<string | null>(leaves[0]?.id ?? null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<null | "submit" | "next">(null);
  const [textAt, setTextAt] = useState<null | { page: number; x: number; y: number; type: "text" | "comment" }>(null);
  const [textVal, setTextVal] = useState("");
  const [restore, setRestore] = useState<null | { marks: Record<string, Mark>; anns: Ann[]; remarks: string }>(null);

  const idx = p.queue.findIndex((q) => q.id === p.evaluation.id);
  const nextPending = p.queue.slice(idx + 1).concat(p.queue.slice(0, idx)).find((q) => q.status !== "SUBMITTED");
  const lsKey = `bu-eval-draft:${p.evaluation.id}`;

  // ── totals & validation (same rules as the server)
  const errors = leaves.map((q) => validateMark(q, marks[q.id], p.step)).filter(Boolean) as string[];
  // A mark that breaks a rule (above the maximum, negative, wrong step) is left out of the live total until it is fixed.
  const invalid = new Set(leaves.filter((q) => validateMark(q, marks[q.id], p.step)).map((q) => q.id));
  const markList = Object.values(marks).map((m) => ({ questionId: m.questionId, marks: invalid.has(m.questionId) ? null : m.marks, notAttempted: m.notAttempted }));
  const t = computeTotal(p.questions, markList);
  const counted = new Set(t.counted);
  const groupOf = useCallback((q: Q): Q => (q.parentId ? groupOf(p.questions.find((x) => x.id === q.parentId) as Q) : q), [p.questions]);
  const missing = leaves.filter((q) => { const m = marks[q.id]; return (m.marks == null && !m.notAttempted) && !groupOf(q).choiceGroup; });
  // Choice groups ("attempt any N"): how many alternatives still need marks or NA.
  const choiceShort = [...new Set(p.questions.filter((q) => !q.parentId && q.choiceGroup).map((q) => q.choiceGroup!))].map((g) => {
    const tops = p.questions.filter((q) => !q.parentId && q.choiceGroup === g);
    const done = tops.filter((t) => leaves.filter((l) => l.id === t.id || l.parentId === t.id).some((l) => marks[l.id]?.marks != null || marks[l.id]?.notAttempted)).length;
    return { label: tops.map((t) => t.number).join("/"), left: Math.max(0, (tops[0].choiceCount ?? 1) - done) };
  }).filter((x) => x.left > 0);

  // ── annotation editing with undo/redo
  const commit = (next: Ann[]) => { setUndo((u) => [...u.slice(-50), anns]); setRedo([]); setAnns(next); setDirty(true); };
  const doUndo = () => { if (!undo.length) return; setRedo((r) => [...r, anns]); setAnns(undo[undo.length - 1]); setUndo(undo.slice(0, -1)); setDirty(true); };
  const doRedo = () => { if (!redo.length) return; setUndo((u) => [...u, anns]); setAnns(redo[redo.length - 1]); setRedo(redo.slice(0, -1)); setDirty(true); };
  const add = (a: Omit<Ann, "clientId">) => commit([...anns, { ...a, clientId: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }]);

  // ── save / autosave / restore
  const payload = (submit: boolean) => ({ evaluationId: p.evaluation.id, submit, overallRemarks: remarks, annotations: anns, marks: Object.values(marks).filter((m) => m.marks != null || m.notAttempted || m.remarks).map((m) => ({ questionId: m.questionId, marks: m.notAttempted ? null : m.marks, notAttempted: m.notAttempted, remarks: m.remarks || null })) });
  const save = useCallback(async (submit = false, quiet = false) => {
    if (readOnly) return true;
    setSaving(true);
    try {
      await act("saveEvaluation", payload(submit));
      setDirty(false); setSavedAt(new Date().toLocaleTimeString("en-IN")); localStorage.removeItem(lsKey);
      if (!quiet) toast.success(submit ? "Submitted" : "Draft saved");
      return true;
    } catch (e) { toast.error((e as Error).message); return false; } finally { setSaving(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marks, anns, remarks, readOnly]);
  useEffect(() => { if (!dirty || readOnly) return; localStorage.setItem(lsKey, JSON.stringify({ at: Date.now(), marks, anns, remarks })); const h = setTimeout(() => save(false, true), 20000); return () => clearTimeout(h); }, [dirty, marks, anns, remarks, save, readOnly, lsKey]);
  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem(lsKey) ?? "null"); if (s && !readOnly && s.at > new Date(p.evaluation.updatedAt).getTime()) setRestore(s); } catch { /* ignore */ }
    const warn = (e: BeforeUnloadEvent) => { if (dirtyRef.current) e.preventDefault(); };
    window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const dirtyRef = useRef(dirty); dirtyRef.current = dirty;
  const go = async (id: string | undefined) => { if (!id) return; if (dirty && !readOnly && !(await save(false, true))) return; window.location.href = `/evaluate/${id}`; };

  // keyboard shortcuts
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input,textarea,select")) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); }
      else if (e.key === "t") setTool("tick"); else if (e.key === "x") setTool("cross"); else if (e.key === "p") setTool("pen"); else if (e.key === "Escape") setTool("select");
    };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  });

  const setMark = (id: string, patch: Partial<Mark>) => {
    // "Attempt any N": marks can be given in only N questions of the group; the (N+1)-th is refused with a message.
    if (patch.marks != null) {
      const q = leaves.find((x) => x.id === id);
      const top = q ? groupOf(q) : null;
      if (top?.choiceGroup && top.choiceCount) {
        const tops = p.questions.filter((x) => !x.parentId && x.choiceGroup === top.choiceGroup);
        const used = tops.filter((t) => t.id !== top.id && leaves.some((l) => groupOf(l).id === t.id && marks[l.id]?.marks != null && !marks[l.id]?.notAttempted));
        if (used.length >= top.choiceCount) {
          toast.error(`${top.section ? `${top.section.replace(/\s+—.*$/, "")}: ` : ""}only ${top.choiceCount} question${top.choiceCount === 1 ? "" : "s"} can be marked (attempt any ${top.choiceCount}). Already marked: ${used.map((t) => t.number).join(", ")}. Clear one of them first.`);
          return;
        }
      }
    }
    setMarks((m) => ({ ...m, [id]: { ...m[id], ...patch } })); setDirty(true);
  };
  const selQ = leaves.find((q) => q.id === sel);

  // Full screen + floating marks panel.
  const rootRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [floatMarks, setFloatMarks] = useState(false);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  useEffect(() => {
    try { const s = JSON.parse(localStorage.getItem("eval-marks-pos") ?? "null"); if (s && typeof s.x === "number") { setPos(s); return; } } catch { /* ignore */ }
    setPos({ x: Math.max(8, window.innerWidth - 360), y: 120 });
  }, []);
  useEffect(() => {
    const h = () => { if (!document.fullscreenElement) setFull(false); };
    document.addEventListener("fullscreenchange", h); return () => document.removeEventListener("fullscreenchange", h);
  }, []);
  const toggleFull = () => {
    if (full) { setFull(false); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); return; }
    setFull(true); setFloatMarks(true);
    document.documentElement.requestFullscreen?.().catch(() => { /* the page still fills the window */ });
  };
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const ox = e.clientX - pos.x, oy = e.clientY - pos.y;
    let last = pos;
    const move = (ev: PointerEvent) => { last = { x: Math.min(Math.max(0, ev.clientX - ox), window.innerWidth - 120), y: Math.min(Math.max(0, ev.clientY - oy), window.innerHeight - 40) }; setPos(last); };
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); try { localStorage.setItem("eval-marks-pos", JSON.stringify(last)); } catch { /* ignore */ } };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  };

  const marksPanel = (
    <>
          <div className="border-b border-line px-3 py-2">
            <div className="flex items-baseline justify-between"><span className="text-sm font-semibold">Marks</span><span className={cn("num text-2xl font-semibold", errors.length ? "text-ink-muted" : "text-burgundy-700")} title={errors.length ? "Fix the marks shown in red — they are not counted yet" : undefined}>{t.total}<span className="text-base font-normal text-ink-muted"> / {t.maxTotal}</span></span></div>
            <p className="text-[11px] text-ink-muted">Marks in steps of {p.step}. Only the best answers count in a choice group.</p>
          </div>
          <div className="flex-1 overflow-y-auto">
            {p.questions.filter((q) => !q.parentId).map((top, ti, tops) => {
              const kids = p.questions.filter((q) => q.parentId === top.id);
              const items = kids.length ? kids : [top];
              const newSection = top.section && top.section !== tops[ti - 1]?.section;
              const newGroup = top.choiceGroup && top.choiceGroup !== tops[ti - 1]?.choiceGroup;
              return (
                <div key={top.id}>
                  {newSection && <div className="bg-page px-3 py-1 text-xs font-semibold text-ink-muted">{top.section}</div>}
                  {newGroup && <div className="bg-navy-50 px-3 py-1 text-xs text-navy-700">Choice: attempt {top.choiceCount ?? 1} of {tops.filter((x) => x.choiceGroup === top.choiceGroup).map((x) => x.number).join(", ")}</div>}
                  <div className={cn("border-b border-line px-3 py-2", top.choiceGroup && !counted.has(top.id) && items.some((i) => marks[i.id]?.marks != null) && "bg-page")}>
                    {kids.length > 0 && <p className="mb-1 text-[13px] font-medium">{top.number} <span className="text-ink-muted">[{top.maxMarks}]</span></p>}
                    {items.map((q) => {
                      const m = marks[q.id]; const err = validateMark(q, m, p.step);
                      return (
                        <div key={q.id} className={cn("mb-1 rounded px-1 py-1", sel === q.id && "bg-navy-50/60")} onClick={() => setSel(q.id)}>
                          <div className="flex items-center gap-2">
                            <span className="w-16 shrink-0 text-[13px] font-medium">{q.number}</span>
                            <input aria-label={`Marks for ${q.number}`} type="number" inputMode="decimal" min={0} max={q.maxMarks} step={p.step} disabled={readOnly || m.notAttempted}
                              className={cn("field num h-8 w-20 px-2", err && "border-bad focus:border-bad focus:ring-bad-bg")} value={m.marks ?? ""}
                              onChange={(e) => setMark(q.id, { marks: e.target.value === "" ? null : Number(e.target.value) })} />
                            <span className="text-[13px] text-ink-muted">/ {q.maxMarks}</span>
                            <label className="ml-auto flex items-center gap-1 text-[11px] text-ink-muted" title="Not attempted"><input type="checkbox" className="accent-burgundy-600" disabled={readOnly} checked={m.notAttempted} onChange={(e) => setMark(q.id, { notAttempted: e.target.checked, marks: e.target.checked ? null : m.marks })} />NA</label>
                          </div>
                          {err && <p className="mt-0.5 text-[11px] text-bad">{err}</p>}
                          {(sel === q.id || m.remarks) && <input aria-label={`Remark for ${q.number}`} placeholder="Remark (optional)" disabled={readOnly} className="field mt-1 h-7 px-2 text-xs" value={m.remarks} onChange={(e) => setMark(q.id, { remarks: e.target.value })} />}
                        </div>
                      );
                    })}
                    {top.choiceGroup && items.some((i) => marks[i.id]?.marks != null) && !counted.has(top.id) && <p className="text-[11px] text-ink-muted">Not counted: a better answer in this choice group counts instead.</p>}
                  </div>
                </div>
              );
            })}
            <div className="px-3 py-3">
              <label className="label" htmlFor="overall">Overall remarks</label>
              <textarea id="overall" className="field min-h-[70px] text-sm" disabled={readOnly} value={remarks} onChange={(e) => { setRemarks(e.target.value); setDirty(true); }} />
            </div>
          </div>
          <div className="border-t border-line px-3 py-2 text-[12px] text-ink-muted">{missing.length ? `${missing.length} question(s) without marks or NA` : choiceShort.length ? choiceShort.map((c) => `${c.label}: mark ${c.left} more (or NA)`).join(" · ") : "All questions marked"}{errors.length ? ` · ${errors.length} error(s)` : ""}</div>
    </>
  );

  return (
    <div ref={rootRef} className={cn("flex flex-col", full ? "fixed inset-0 z-50 h-screen bg-page" : "-mx-4 -my-6 h-[calc(100vh-59px)] lg:-mx-6")}>
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-white px-3 py-2">
        <div className="mr-2 min-w-0">
          <p className="text-[13px] text-ink-muted">{p.evaluation.kind === "REEVAL" ? "Re-evaluation" : "Evaluation"} · {p.subject}</p>
          <p className="font-semibold">Evaluating Copy {idx + 1} of {p.queue.length} <span className="ml-1 rounded bg-navy-50 px-1.5 py-0.5 text-[13px] text-navy-700">{p.copy.anonymousId}</span> {readOnly && <Badge tone="green">Submitted</Badge>}</p>
        </div>
        <div className="hidden h-1.5 w-40 overflow-hidden rounded-full bg-line md:block"><div className="h-full bg-ok" style={{ width: `${(p.queue.filter((q) => q.status === "SUBMITTED").length / p.queue.length) * 100}%` }} /></div>
        <span className="hidden text-xs text-ink-muted md:inline">{p.queue.filter((q) => q.status === "SUBMITTED").length} submitted</span>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-ink-muted">{saving ? "Saving…" : dirty ? "Unsaved changes" : savedAt ? `Saved ${savedAt}` : ""}</span>
          <button className={btnClass("secondary", "sm")} disabled={idx <= 0} onClick={() => go(p.queue[idx - 1]?.id)}><ChevronLeft className="h-4 w-4" />Previous</button>
          {!readOnly && <button className={btnClass("secondary", "sm")} onClick={() => save()} disabled={saving}><Save className="h-4 w-4" />Save draft</button>}
          {!readOnly && <button className={btnClass("blue", "sm")} onClick={() => setConfirm("submit")}><Send className="h-4 w-4" />Submit</button>}
          {!readOnly && <button className={btnClass("primary", "sm")} onClick={() => setConfirm("next")}>Submit &amp; Next</button>}
          <button className={btnClass("secondary", "sm")} disabled={idx >= p.queue.length - 1} onClick={() => go(p.queue[idx + 1]?.id)}>Next<ChevronRight className="h-4 w-4" /></button>
          <button className={btnClass("secondary", "sm")} disabled={!nextPending} onClick={() => go(nextPending?.id)}>Next pending</button>
          <button className={btnClass("secondary", "sm")} onClick={() => setFloatMarks((v) => !v)} title={floatMarks ? "Put the marks panel back on the right" : "Show marks as a box you can drag anywhere"}>{floatMarks ? <PanelRight className="h-4 w-4" /> : <PictureInPicture2 className="h-4 w-4" />}{floatMarks ? "Dock marks" : "Pop out marks"}</button>
          <button className={btnClass(full ? "primary" : "secondary", "sm")} onClick={toggleFull} title={full ? "Exit full screen (Esc)" : "Full screen"}>{full ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}{full ? "Exit full screen" : "Full screen"}</button>
        </div>
      </div>
      {restore && (
        <div className="flex items-center gap-3 border-b border-warn/30 bg-warn-bg px-3 py-2 text-sm">
          Unsaved work from an earlier session was found on this computer.
          <button className={btnClass("secondary", "sm")} onClick={() => { setMarks(restore.marks); setAnns(restore.anns); setRemarks(restore.remarks); setDirty(true); setRestore(null); }}>Restore it</button>
          <button className="link text-sm" onClick={() => { localStorage.removeItem(lsKey); setRestore(null); }}>Discard</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* left: question paper */}
        {qpOpen ? (
          <aside className="flex w-[300px] shrink-0 flex-col border-r border-line bg-white xl:w-[340px]">
            <div className="flex items-center justify-between border-b border-line px-3 py-2"><span className="text-sm font-semibold">Question paper</span><button onClick={() => setQpOpen(false)} className="rounded p-1 hover:bg-page" aria-label="Collapse question paper"><PanelLeftClose className="h-4 w-4" /></button></div>
            <div className="max-h-[38%] overflow-y-auto border-b border-line">
              {p.questions.filter((q) => !q.parentId).map((q) => (
                <div key={q.id} className="border-b border-line/60 px-3 py-1.5 text-[13px] last:border-0">
                  <button className={cn("w-full text-left", sel === q.id && "font-semibold text-navy-700")} onClick={() => setSel(leaves.find((l) => l.id === q.id || l.parentId === q.id)?.id ?? null)}>
                    <span className="font-medium">{q.number}</span> {q.text} <span className="text-ink-muted">[{q.maxMarks}]</span>{q.choiceGroup && <Badge tone="blue" className="ml-1">choice {q.choiceGroup}</Badge>}
                  </button>
                </div>
              ))}
            </div>
            <div className="flex-1 space-y-2 overflow-y-auto bg-page p-2">
              {p.paper.isPdf ? Array.from({ length: p.paper.pages }, (_, k) => <img key={k} src={`${p.paper.url}?page=${k + 1}&dpi=110`} alt={`Question paper page ${k + 1}`} className="w-full border border-line bg-white" loading={k ? "lazy" : "eager"} />) : <img src={p.paper.url} alt="Question paper" className="w-full border border-line" />}
              {p.paper.modelAnswer && <a href={p.paper.modelAnswer} target="_blank" className="link block text-sm">Open model answer</a>}
            </div>
          </aside>
        ) : <button onClick={() => setQpOpen(true)} className="w-9 shrink-0 border-r border-line bg-white hover:bg-page" aria-label="Show question paper"><PanelLeftOpen className="mx-auto h-4 w-4" /></button>}

        {/* centre: answer sheet */}
        <section className="flex min-w-0 flex-1 flex-col bg-[#E9ECEF]">
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-0.5 border-b border-line bg-white px-2 py-1" role="toolbar" aria-label="Annotation tools">
              {TOOLS.map((tl) => <button key={tl.id} title={tl.label} aria-label={tl.label} aria-pressed={tool === tl.id} onClick={() => setTool(tl.id)} className={cn("rounded p-1.5", tool === tl.id ? "bg-navy-600 text-white" : cn("hover:bg-page", tl.color))}><tl.icon className="h-[18px] w-[18px]" /></button>)}
              <span className="mx-1 h-5 w-px bg-line" />
              <button title="Undo (Ctrl+Z)" aria-label="Undo" onClick={doUndo} disabled={!undo.length} className="rounded p-1.5 hover:bg-page disabled:opacity-30"><Undo2 className="h-[18px] w-[18px]" /></button>
              <button title="Redo" aria-label="Redo" onClick={doRedo} disabled={!redo.length} className="rounded p-1.5 hover:bg-page disabled:opacity-30"><Redo2 className="h-[18px] w-[18px]" /></button>
              <span className="mx-1 h-5 w-px bg-line" />
              <button title="Zoom out" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.15).toFixed(2)))} className="rounded p-1.5 hover:bg-page"><ZoomOut className="h-[18px] w-[18px]" /></button>
              <span className="num w-10 text-center text-xs">{Math.round(zoom * 100)}%</span>
              <button title="Zoom in" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(3, +(z + 0.15).toFixed(2)))} className="rounded p-1.5 hover:bg-page"><ZoomIn className="h-[18px] w-[18px]" /></button>
              <button title="Rotate" aria-label="Rotate" onClick={() => setRot((r) => (r + 90) % 360)} className="rounded p-1.5 hover:bg-page"><RotateCw className="h-[18px] w-[18px]" /></button>
              {(tool === "tick" || tool === "cross") && <span className="ml-2 text-xs text-ink-muted">{tool === "tick" ? "Tick" : "Cross"} stays on — click each place. Ticks and crosses never change marks.</span>}
            </div>
          )}
          <div ref={centre} className="flex-1 overflow-auto p-4">
            <div className="flex w-max min-w-full flex-col items-center gap-4">
              {Array.from({ length: p.copy.pages }, (_, k) => (
                <Page key={k} n={k + 1} src={`${p.copy.url}?page=${k + 1}&dpi=130`} zoom={zoom} base={base} rot={rot} tool={readOnly ? "select" : tool}
                  anns={anns.filter((a) => a.page === k + 1)}
                  onAdd={(a) => {
                    if (a.type === "text" || a.type === "comment") { setTextAt({ page: k + 1, x: a.data.x as number, y: a.data.y as number, type: a.type }); setTextVal(""); return; }
                    if (a.type === "stamp") { const q = selQ; const m = q ? marks[q.id] : null; add({ ...a, data: { ...a.data, text: q ? `${q.number}: ${m?.notAttempted ? "NA" : m?.marks ?? "—"}/${q.maxMarks}` : `Total ${t.total}` } }); return; }
                    add(a);
                  }}
                  onErase={(id) => commit(anns.filter((a) => a.clientId !== id))}
                />
              ))}
            </div>
          </div>
        </section>

        {/* right: marks (docked) — or a floating, draggable panel */}
        {!floatMarks && <aside className="flex w-[320px] shrink-0 flex-col border-l border-line bg-white xl:w-[360px]">{marksPanel}</aside>}
      </div>

      {floatMarks && (
        <div className="fixed z-[60] flex max-h-[80vh] w-[340px] flex-col overflow-hidden rounded-lg border border-line-strong bg-white shadow-2xl" style={{ left: pos.x, top: pos.y }} role="dialog" aria-label="Marks">
          <div className="flex cursor-move select-none items-center gap-2 border-b border-line bg-burgundy-700 px-3 py-1.5 text-white" onPointerDown={startDrag} title="Drag to move">
            <GripHorizontal className="h-4 w-4 opacity-80" aria-hidden /><span className="text-[13px] font-semibold">Marks — drag to move</span>
            <button className="ml-auto rounded p-0.5 hover:bg-white/15" onPointerDown={(e) => e.stopPropagation()} onClick={() => setFloatMarks(false)} aria-label="Dock the marks panel"><PanelRight className="h-4 w-4" /></button>
          </div>
          {marksPanel}
        </div>
      )}

      <Dialog open={!!confirm} onClose={() => setConfirm(null)} title="Submit this answer sheet?">
        <p className="text-sm">Total marks: <b className="num text-lg">{t.total}</b> / {t.maxTotal}</p>
        {missing.length > 0 && <p className="mt-2 text-sm text-bad">Enter marks or tick NA for: {missing.map((q) => q.number).join(", ")}</p>}
        {errors.length > 0 && <p className="mt-2 text-sm text-bad">{errors.join(" ")}</p>}
        <p className="mt-2 text-sm text-ink-muted">After submission the marks cannot be changed by you.</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className={btnClass("secondary")} onClick={() => setConfirm(null)}>Keep checking</button>
          <button className={btnClass("primary")} disabled={saving || missing.length > 0 || errors.length > 0} onClick={async () => {
            const nextId = confirm === "next" ? nextPending?.id : undefined;
            if (await save(true)) window.location.href = nextId ? `/evaluate/${nextId}` : `/evaluate/${p.evaluation.id}`;
          }}>{confirm === "next" ? "Submit & open next" : "Submit"}</button>
        </div>
      </Dialog>
      <Dialog open={!!textAt} onClose={() => setTextAt(null)} title={textAt?.type === "comment" ? "Add comment" : "Add text"}>
        <form onSubmit={(e) => { e.preventDefault(); if (textAt && textVal.trim()) add({ page: textAt.page, type: textAt.type, data: { x: textAt.x, y: textAt.y, text: textVal.trim().slice(0, 300) } }); setTextAt(null); }}>
          <input autoFocus className="field" value={textVal} onChange={(e) => setTextVal(e.target.value)} maxLength={300} />
          <div className="mt-3 flex justify-end"><button className={btnClass("primary")}>Add</button></div>
        </form>
      </Dialog>
    </div>
  );
}

/** One masked page with its annotation layer. Annotations are stored in page-relative (0..1) coordinates, so they stay in place at any zoom, size or rotation. */
function Page({ n, src, zoom, base, rot, tool, anns, onAdd, onErase }: { n: number; src: string; zoom: number; base: number; rot: number; tool: Tool; anns: Ann[]; onAdd: (a: Omit<Ann, "clientId">) => void; onErase: (id: string) => void }) {
  const [aspect, setAspect] = useState(1.414);
  const [draft, setDraft] = useState<null | { type: Tool; pts: number[]; x0: number; y0: number; x1: number; y1: number }>(null);
  const ref = useRef<HTMLDivElement>(null);
  const width = base * zoom;
  const H = VB * aspect;
  const toPage = (e: React.PointerEvent) => {
    const el = ref.current!; const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const a = (-rot * Math.PI) / 180; const dx = e.clientX - cx, dy = e.clientY - cy;
    const ux = dx * Math.cos(a) - dy * Math.sin(a), uy = dx * Math.sin(a) + dy * Math.cos(a);
    return { x: Math.min(1, Math.max(0, (ux + el.offsetWidth / 2) / el.offsetWidth)), y: Math.min(1, Math.max(0, (uy + el.offsetHeight / 2) / el.offsetHeight)) };
  };
  const drawing = tool !== "select" && tool !== "eraser";
  const down = (e: React.PointerEvent) => {
    if (!drawing) return;
    const p = toPage(e);
    if (["tick", "cross"].includes(tool)) return onAdd({ page: n, type: tool, data: { x: p.x, y: p.y, size: 0.035 } });
    if (["text", "comment", "stamp"].includes(tool)) return onAdd({ page: n, type: tool, data: { x: p.x, y: p.y } });
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setDraft({ type: tool, pts: [p.x, p.y], x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const move = (e: React.PointerEvent) => { if (!draft) return; const p = toPage(e); setDraft({ ...draft, pts: [...draft.pts, p.x, p.y], x1: p.x, y1: p.y }); };
  const up = () => {
    if (!draft) return;
    const { type, pts, x0, y0, x1, y1 } = draft; setDraft(null);
    if (["pen", "bluepen", "highlight"].includes(type) && pts.length >= 4) onAdd({ page: n, type, data: { points: pts.map((v) => Math.round(v * 10000) / 10000) } });
    else if ((type === "underline" && Math.abs(x1 - x0) > 0.01) || (type === "arrow" && Math.hypot(x1 - x0, y1 - y0) > 0.015)) onAdd({ page: n, type, data: { x1: x0, y1: y0, x2: x1, y2: y1 } });
    else if ((type === "rect" || type === "circle") && Math.abs(x1 - x0) > 0.01) onAdd({ page: n, type, data: { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) } });
  };
  const sideways = rot % 180 !== 0;
  return (
    <div style={{ width: sideways ? width * aspect : width, height: sideways ? width : width * aspect }} className="relative flex shrink-0 items-center justify-center">
      <div ref={ref} style={{ width, height: width * aspect, transform: `rotate(${rot}deg)` }} className={cn("relative shrink-0 bg-white shadow", drawing && "touch-none", tool === "eraser" && "cursor-pointer", drawing && "cursor-crosshair")}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => setDraft(null)}>
        <img src={src} alt={`Answer sheet page ${n}`} className="pointer-events-none h-full w-full select-none" draggable={false} onLoad={(e) => { const i = e.currentTarget; if (i.naturalWidth) setAspect(i.naturalHeight / i.naturalWidth); }} />
        <svg viewBox={`0 0 ${VB} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
          {[...anns, ...(draft ? [{ clientId: "draft", page: n, type: draft.type, data: ["pen", "bluepen", "highlight"].includes(draft.type) ? { points: draft.pts } : draft.type === "underline" || draft.type === "arrow" ? { x1: draft.x0, y1: draft.y0, x2: draft.x1, y2: draft.y1 } : { x: Math.min(draft.x0, draft.x1), y: Math.min(draft.y0, draft.y1), w: Math.abs(draft.x1 - draft.x0), h: Math.abs(draft.y1 - draft.y0) } }] : [])].map((a) => (
            <g key={a.clientId} onPointerDown={(e) => { if (tool === "eraser" && a.clientId !== "draft") { e.stopPropagation(); onErase(a.clientId); } }} style={{ pointerEvents: tool === "eraser" ? "all" : "none" }}>{shape(a, H)}</g>
          ))}
        </svg>
        <span className="absolute -left-9 top-0 text-xs text-ink-muted">{n}</span>
      </div>
    </div>
  );
}

function shape(a: Ann, H: number) {
  const d = a.data as Record<string, number & string & number[]>;
  const X = (v: number) => v * VB, Y = (v: number) => v * H;
  const red = "#c81e1e";
  switch (a.type) {
    case "pen": case "bluepen": case "highlight": {
      const p = (d.points as unknown as number[]) ?? []; let s = "";
      for (let i = 0; i < p.length; i += 2) s += `${i ? "L" : "M"}${X(p[i]).toFixed(1)} ${Y(p[i + 1]).toFixed(1)}`;
      return <path d={s} fill="none" stroke={a.type === "bluepen" ? "#1d4ed8" : a.type === "highlight" ? "rgba(250,204,21,0.4)" : red} strokeWidth={a.type === "highlight" ? 16 : 2.5} strokeLinecap="round" strokeLinejoin="round" />;
    }
    case "tick": { const x = X(d.x), y = Y(d.y), s = (d.size ?? 0.035) * VB; return <path d={`M${x - s * 0.5} ${y} L${x - s * 0.1} ${y + s * 0.45} L${x + s * 0.6} ${y - s * 0.55}`} fill="none" stroke={red} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round" />; }
    case "cross": { const x = X(d.x), y = Y(d.y), s = ((d.size ?? 0.035) * VB) / 2; return <path d={`M${x - s} ${y - s} L${x + s} ${y + s} M${x + s} ${y - s} L${x - s} ${y + s}`} stroke={red} strokeWidth={4} strokeLinecap="round" />; }
    case "underline": return <line x1={X(d.x1)} y1={Y(d.y1)} x2={X(d.x2)} y2={Y(d.y2)} stroke={red} strokeWidth={2.5} />;
    case "arrow": {
      const x1 = X(d.x1), y1 = Y(d.y1), x2 = X(d.x2), y2 = Y(d.y2), ang = Math.atan2(y2 - y1, x2 - x1), h = 16;
      return <g stroke={red} strokeWidth={2.5} strokeLinecap="round" fill="none"><line x1={x1} y1={y1} x2={x2} y2={y2} /><path d={`M${x2 - h * Math.cos(ang - 0.45)} ${y2 - h * Math.sin(ang - 0.45)} L${x2} ${y2} L${x2 - h * Math.cos(ang + 0.45)} ${y2 - h * Math.sin(ang + 0.45)}`} /></g>;
    }
    case "rect": return <rect x={X(d.x)} y={Y(d.y)} width={X(d.w)} height={Y(d.h)} fill="none" stroke={red} strokeWidth={2.5} />;
    case "circle": return <ellipse cx={X(d.x + d.w / 2)} cy={Y(d.y + d.h / 2)} rx={X(d.w) / 2} ry={Y(d.h) / 2} fill="none" stroke={red} strokeWidth={2.5} />;
    case "text": return <text x={X(d.x)} y={Y(d.y)} fill={red} fontSize={20} fontFamily="sans-serif">{String(d.text ?? "")}</text>;
    case "comment": { const t = String(d.text ?? ""); return <g><rect x={X(d.x) - 4} y={Y(d.y) - 20} width={t.length * 9.5 + 14} height={28} rx={3} fill="#FEF3C7" stroke="#B7791F" /><text x={X(d.x) + 3} y={Y(d.y)} fill="#92400e" fontSize={16} fontFamily="sans-serif">{t}</text></g>; }
    case "stamp": { const t = String(d.text ?? ""); return <g><rect x={X(d.x) - 8} y={Y(d.y) - 26} width={t.length * 13 + 16} height={36} fill="none" stroke={red} strokeWidth={2.5} /><text x={X(d.x)} y={Y(d.y)} fill={red} fontSize={22} fontWeight={700} fontFamily="sans-serif">{t}</text></g>; }
    default: return null;
  }
}
