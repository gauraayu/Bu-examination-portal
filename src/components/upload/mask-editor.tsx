"use client";
import { useRef, useState } from "react";
import { toast } from "sonner";
import type { WizardData } from "@/server/batch-view";
import { Dialog, act } from "../client";
import { btnClass } from "../ui";

type Box = { x: number; y: number; w: number; h: number };

/** Lets the uploader add or remove black-out areas on a page; the masked copy is then rebuilt. */
export function MaskEditor({ d, copyId, onClose }: { d: WizardData; copyId: string; onClose: () => void }) {
  const c = d.copies.find((x) => x.id === copyId)!;
  const [page, setPage] = useState(1);
  const [regions, setRegions] = useState<Record<number, Box[]>>(() => Object.fromEntries(Object.entries(c.maskRegions).map(([k, v]) => [Number(k), v])));
  const [draft, setDraft] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const img = d.pages.find((p) => p.id === c.pageIds[page - 1])?.img;
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) }; };
  const start = useRef<{ x: number; y: number } | null>(null);
  const cur = regions[page] ?? [];
  return (
    <Dialog open onClose={onClose} title={`Adjust masking — ${c.anonymousId}`} wide>
      <p className="mb-2 text-sm text-ink-muted">Drag on the page to add a black-out area. Click an area to remove it. The evaluation copy is rebuilt when you save.</p>
      <div className="mb-2 flex items-center gap-2 text-sm">
        <span>Page</span>
        {c.pages.map((_, k) => <button key={k} className={btnClass(page === k + 1 ? "blue" : "secondary", "sm")} onClick={() => setPage(k + 1)}>{k + 1}</button>)}
      </div>
      <div ref={ref} className="relative mx-auto max-w-lg touch-none select-none border border-line"
        onPointerDown={(e) => { if ((e.target as HTMLElement).dataset.box) return; start.current = pos(e); (e.target as HTMLElement).setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (!start.current) return; const p = pos(e); setDraft({ x: Math.min(p.x, start.current.x), y: Math.min(p.y, start.current.y), w: Math.abs(p.x - start.current.x), h: Math.abs(p.y - start.current.y) }); }}
        onPointerUp={() => { if (draft && draft.w > 0.01 && draft.h > 0.005) setRegions({ ...regions, [page]: [...cur, draft] }); setDraft(null); start.current = null; }}>
        {img && <img src={img} alt={`Original page ${page}`} className="w-full" draggable={false} />}
        {[...cur, ...(draft ? [draft] : [])].map((b, k) => (
          <div key={k} data-box="1" title="Click to remove" onClick={() => setRegions({ ...regions, [page]: cur.filter((_, j) => j !== k) })} className="absolute cursor-pointer bg-black/85 outline outline-1 outline-burgundy-500" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />
        ))}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button className={btnClass("secondary")} onClick={onClose}>Cancel</button>
        <button className={btnClass("primary")} disabled={busy} onClick={async () => {
          setBusy(true);
          try { await act("adjustMask", { batchId: d.batch.id, copyId, page, regions: cur }); toast.success("Masking updated"); window.location.reload(); } catch (e) { toast.error((e as Error).message); setBusy(false); }
        }}>{busy ? "Rebuilding…" : `Save page ${page}`}</button>
      </div>
    </Dialog>
  );
}
