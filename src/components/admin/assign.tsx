"use client";
import { useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { Shuffle } from "lucide-react";
import { act, Dialog } from "../client";
import { Badge, Card, Notice, Table, btnClass } from "../ui";

type B = { id: string; code: string; subject: string; section: string; owner: string; uploader: string; copies: number; exam: string };
type PlanRow = { batchId: string; code: string; subject: string; copies: number; facultyId: string | null; facultyName: string | null; reason: string | null };
type Cand = { facultyId: string; name: string; employeeId: string; load: number; capacity: number; eligible: boolean; reasons: string[] };

/** Whole-batch assignment: automatic shuffle with preview, or manual choice among eligible teachers. */
export function AssignBoard({ batches, collegeId }: { batches: B[]; collegeId?: string }) {
  const router = useRouter();
  const [plan, setPlan] = useState<PlanRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [manual, setManual] = useState<B | null>(null);
  const [cands, setCands] = useState<Cand[] | null>(null);
  const preview = async () => { setBusy(true); try { setPlan((await act<{ plan: PlanRow[] }>("autoPlan", { collegeId })).plan); } catch (e) { toast.error((e as Error).message); } setBusy(false); };
  const apply = async () => {
    if (!plan) return; setBusy(true);
    try {
      const r = await act<{ done: string[]; failed: { batchId: string; reason: string }[] }>("applyPlan", { rows: plan.filter((p) => p.facultyId).map((p) => ({ batchId: p.batchId, facultyId: p.facultyId! })) });
      toast.success(`${r.done.length} batch(es) assigned`); r.failed.forEach((f) => toast.error(f.reason)); setPlan(null); router.refresh();
    } catch (e) { toast.error((e as Error).message); } setBusy(false);
  };
  const openManual = async (b: B) => { setManual(b); setCands(null); try { setCands((await act<{ candidates: Cand[] }>("candidates", { batchId: b.id })).candidates); } catch (e) { toast.error((e as Error).message); } };
  return (
    <Card title={`Submitted batches waiting for assignment (${batches.length})`} sub="A batch is always assigned whole to one teacher of the same or an equivalent subject, never to its owner or uploader, within the teacher's workload." actions={<button className={btnClass("primary")} disabled={!batches.length || busy} onClick={preview}><Shuffle className="h-4 w-4" />Automatic shuffle</button>} pad={false}>
      <Table head={["Batch", "Subject", "Section", "Owner", "Uploaded by", "Answer sheets", ""]} empty="No submitted batch is waiting.">
        {batches.map((b) => <tr key={b.id}><td className="td">{b.code}</td><td className="td">{b.subject}<div className="text-xs text-ink-muted">{b.exam}</div></td><td className="td">{b.section}</td><td className="td">{b.owner}</td><td className="td">{b.uploader}</td><td className="td num">{b.copies}</td><td className="td text-right"><button className={btnClass("secondary", "sm")} onClick={() => openManual(b)}>Assign manually</button></td></tr>)}
      </Table>
      <Dialog open={!!plan} onClose={() => setPlan(null)} title="Automatic shuffle — preview" wide>
        <p className="mb-3 text-sm text-ink-muted">Nothing is assigned until you confirm. Batches that cannot be assigned stay unassigned with the reason.</p>
        <Table head={["Batch", "Subject", "Copies", "Evaluator"]}>
          {plan?.map((p) => <tr key={p.batchId}><td className="td">{p.code}</td><td className="td">{p.subject}</td><td className="td num">{p.copies}</td><td className="td">{p.facultyName ?? <span className="text-bad">Not assigned: {p.reason}</span>}</td></tr>)}
        </Table>
        <div className="mt-4 flex justify-end gap-2"><button className={btnClass("secondary")} onClick={preview} disabled={busy}>Shuffle again</button><button className={btnClass("primary")} onClick={apply} disabled={busy || !plan?.some((p) => p.facultyId)}>Confirm assignment</button></div>
      </Dialog>
      <Dialog open={!!manual} onClose={() => setManual(null)} title={`Assign ${manual?.code} — ${manual?.subject}`} wide>
        {!cands ? <p className="text-sm text-ink-muted">Checking who is eligible…</p> : (
          <>
            {!cands.some((c) => c.eligible) && <Notice tone="amber">No teacher is eligible right now. The batch stays unassigned.</Notice>}
            <Table head={["Teacher", "Workload", "Eligibility", ""]}>
              {cands.map((c) => <tr key={c.facultyId} className={c.eligible ? "" : "text-ink-muted"}><td className="td">{c.name}<div className="text-xs">{c.employeeId}</div></td><td className="td num">{c.load} / {c.capacity}</td><td className="td">{c.eligible ? <Badge tone="green">Eligible</Badge> : <span className="text-[13px]">{c.reasons.join(", ")}</span>}</td>
                <td className="td text-right">{c.eligible && <button className={btnClass("primary", "sm")} disabled={busy} onClick={async () => { setBusy(true); try { await act("assignBatch", { batchId: manual!.id, facultyId: c.facultyId }); toast.success(`Assigned to ${c.name}`); setManual(null); router.refresh(); } catch (e) { toast.error((e as Error).message); } setBusy(false); }}>Assign</button>}</td></tr>)}
            </Table>
          </>
        )}
      </Dialog>
    </Card>
  );
}
