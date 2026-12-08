import Link from "next/link";
import { ScanText, FileStack, Calculator, IndianRupee, Sparkles } from "lucide-react";
import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { ocrProvider } from "@/lib/ocr";
import { names } from "@/server/lookup";
import { Notice, Table } from "../ui";
import { Kpi, KpiRow, Panel, BarList } from "../dash";
import { OcrEstimator } from "./ocr-estimator";
import { geminiStatus } from "@/lib/ai/gemini";

// Small amounts keep paise (₹0.45), large ones are rounded (₹2,394).
const inrFmt = (n: number) => (n > 0 && n < 100 ? `₹${n.toFixed(2)}` : `₹${Math.round(n).toLocaleString("en-IN")}`);

/**
 * OCR spend explained in plain numbers: pages read, answer sheets, cost per page / per sheet,
 * exam-wise and batch-wise cost, and an estimator. collegeId = null → whole university.
 */
export async function OcrCost({ collegeId }: { collegeId: string | null }) {
  const [rate, inr, free, budget] = await Promise.all([getSetting("ocrUsdPer1000"), getSetting("usdToInr"), getSetting("ocrFreePagesPerMonth"), getSetting("ocrMonthlyBudgetUsd")]);
  const perPage = (rate / 1000) * inr; // INR per page at the paid rate
  const scope = collegeId ? { collegeId } : {};
  const usage = await prisma.ocrUsage.findMany({ where: scope });
  const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
  const month = usage.filter((u) => u.createdAt >= monthStart);
  const billed = (u: { simulated: boolean; provider: string }) => !u.simulated && u.provider !== "Tesseract (offline)"; // offline Tesseract costs nothing
  const sum = (rows: typeof usage, real?: boolean) => rows.filter((u) => (real ? billed(u) : true)).reduce((a, u) => a + u.pages, 0);
  const copies = await prisma.answerCopy.findMany({ where: { ...scope }, select: { batchId: true, pageCount: true, examSubjectId: true, confirmations: true } });
  const live = copies.filter((c) => !(c.confirmations as { excluded?: unknown } | null)?.excluded);
  const avgPages = live.length ? live.reduce((a, c) => a + c.pageCount, 0) / live.length : 0;
  const sheetPages = usage.filter((u) => u.kind === "ANSWER_SHEET").reduce((a, u) => a + u.pages, 0);
  const costPerSheet = live.length ? (sheetPages / live.length) * perPage : avgPages * perPage;
  const simulated = ocrProvider().simulated;
  const allReal = sum(usage, true);
  // University bill this month: real pages beyond the free tier.
  const uniReal = collegeId ? null : Math.max(0, sum(month, true) - free) * (rate / 1000);
  const n = await names(collegeId);

  // Exam-wise and batch-wise
  const byExam = new Map<string, { pages: number; real: number }>();
  const byBatch = new Map<string, { pages: number; real: number }>();
  for (const u of usage) {
    const e = byExam.get(u.examId ?? "-") ?? { pages: 0, real: 0 }; e.pages += u.pages; if (billed(u)) e.real += u.pages; byExam.set(u.examId ?? "-", e);
    if (u.batchId) { const b = byBatch.get(u.batchId) ?? { pages: 0, real: 0 }; b.pages += u.pages; if (billed(u)) b.real += u.pages; byBatch.set(u.batchId, b); }
  }
  const batches = await prisma.uploadBatch.findMany({ where: { id: { in: [...byBatch.keys()] } }, orderBy: { createdAt: "desc" } });
  const copiesPerBatch = new Map<string, number>();
  for (const c of live) copiesPerBatch.set(c.batchId, (copiesPerBatch.get(c.batchId) ?? 0) + 1);
  const copiesPerExam = new Map<string, number>();
  for (const b of batches) copiesPerExam.set(b.examinationId, (copiesPerExam.get(b.examinationId) ?? 0) + (copiesPerBatch.get(b.id) ?? 0));

  return (
    <div className="space-y-4">
      {simulated
        ? <Notice tone="amber" title="OCR is in simulation mode — no money is being spent">The amounts below show what these pages <b>would cost</b> with real Google OCR at the current rate ({inrFmt(perPage * 1000)} per 1,000 pages). After the Google key is added, real pages are counted separately.</Notice>
        : <Notice tone="green">Real Google Cloud Vision OCR is active. Figures are estimates from the portal's records; the actual charge is on the Google Cloud bill.</Notice>}
      <KpiRow>
        <Kpi icon={ScanText} label="Pages read by OCR" value={sum(usage).toLocaleString("en-IN")} hint={`${sum(month).toLocaleString("en-IN")} this month · ${allReal.toLocaleString("en-IN")} real (billable)`} />
        <Kpi icon={FileStack} label="Answer sheets processed" value={live.length.toLocaleString("en-IN")} accent="green" hint={`average ${avgPages ? avgPages.toFixed(1) : "—"} pages per sheet`} />
        <Kpi icon={Calculator} label="Cost per answer sheet" value={inrFmt(costPerSheet)} accent="amber" hint={`₹${perPage.toFixed(3)} per page · at paid rate`} />
        <Kpi icon={IndianRupee} label={collegeId ? "This college's OCR cost" : "Bill this month (est.)"} value={collegeId ? inrFmt(sum(usage) * perPage) : inrFmt((uniReal ?? 0) * inr)} accent="red"
          hint={collegeId ? `all time · at paid rate${simulated ? " · simulated" : ""}` : `real pages after ${free.toLocaleString("en-IN")} free · budget ${inrFmt(budget * inr)}`} />
      </KpiRow>

      <AiCost collegeId={collegeId} inr={inr} sheets={live.length} />

      <Panel title="How much will an exam cost?" sub="Change the numbers to estimate OCR cost before scanning starts.">
        <OcrEstimator usdPer1000={rate} inr={inr} free={free} avgPages={avgPages} />
      </Panel>

      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Cost by examination" flush>
          <Table head={["Examination", "Answer sheets", "Pages", "Cost", "Per sheet"]} empty="No OCR yet.">
            {[...byExam.entries()].map(([id, v]) => { const sheets = copiesPerExam.get(id) ?? 0; const cost = v.pages * perPage; return (
              <tr key={id}><td className="td">{n.exam.get(id)?.name ?? "Question papers / registers"}{!collegeId && n.exam.get(id) && <div className="text-xs text-ink-muted">{n.college.get(n.exam.get(id)!.collegeId)?.code}</div>}</td><td className="td num">{sheets || "—"}</td><td className="td num">{v.pages.toLocaleString("en-IN")}</td><td className="td num font-semibold">{inrFmt(cost)}</td><td className="td num">{sheets ? inrFmt(cost / sheets) : "—"}</td></tr>
            ); })}
          </Table>
        </Panel>
        <Panel title="Where the pages go" sub="Pages read by OCR, by type">
          <BarList rows={[["Answer sheets", "ANSWER_SHEET"], ["Question papers", "QUESTION_PAPER"], ["Copy registers", "MAPPING_SHEET"]].map(([label, k]) => ({ label, value: usage.filter((u) => u.kind === k).reduce((a, u) => a + u.pages, 0) }))} format={(v) => `${v.toLocaleString("en-IN")} · ${inrFmt(v * perPage)}`} />
          <p className="mt-3 text-xs text-ink-muted">Cached pages are never charged again: {usage.reduce((a, u) => a + u.cached, 0).toLocaleString("en-IN")} page(s) reused from cache.</p>
        </Panel>
      </div>

      <Panel title="Cost by upload batch" sub="Latest batches" flush>
        <Table head={["Batch", "Subject", "Section", ...(collegeId ? [] : ["College"]), "Answer sheets", "Pages", "Cost", "Per sheet"]} empty="No batches processed yet.">
          {batches.slice(0, 25).map((b) => { const v = byBatch.get(b.id)!; const sheets = copiesPerBatch.get(b.id) ?? 0; const cost = v.pages * perPage; return (
            <tr key={b.id}><td className="td whitespace-nowrap"><Link className="link" href={`/upload/${b.id}`}>{b.code}</Link></td><td className="td">{n.subject.get(n.examSubject.get(b.examSubjectId)?.subjectId ?? "")?.name}</td><td className="td">{n.section.get(b.sectionId)?.name}</td>{!collegeId && <td className="td">{n.college.get(b.collegeId)?.code}</td>}<td className="td num">{sheets}</td><td className="td num">{v.pages}</td><td className="td num font-semibold">{inrFmt(cost)}</td><td className="td num">{sheets ? inrFmt(cost / sheets) : "—"}</td></tr>
          ); })}
        </Table>
      </Panel>
    </div>
  );
}

/** Gemini (AI reading) — what it read and what it costs. */
async function AiCost({ collegeId, inr, sheets }: { collegeId: string | null; inr: number; sheets: number }) {
  const [rin, rout] = await Promise.all([getSetting("geminiUsdPer1MInput"), getSetting("geminiUsdPer1MOutput")]);
  const aiUsage = (prisma as unknown as { aiUsage?: typeof prisma.aiUsage }).aiUsage;
  if (!aiUsage) return (
    <Panel title="AI reading (Gemini)" sub="Cost tracking is not set up yet">
      <Notice tone="amber" title="Gemini costs cannot be shown yet">The database client was built from an older <code>prisma/schema.prisma</code>. Stop the portal, run <code>npx prisma generate</code> and <code>npm run db:push</code>, then start it again.</Notice>
    </Panel>
  );
  const rows = await aiUsage.findMany({ where: collegeId ? { collegeId } : {} });
  const on = !!process.env.GEMINI_API_KEY && process.env.AI_PROVIDER !== "off";
  const st = geminiStatus();
  if (!rows.length && !on) return (
    <Panel title="AI reading (Gemini)" sub="Not switched on">
      <p className="text-sm text-ink-muted">Add <code>GEMINI_API_KEY</code> to the server's <code>.env</code> to let Gemini read question papers and the handwritten details on answer-sheet covers. Its cost will show here.</p>
    </Panel>
  );
  const ok = rows.filter((r) => !r.failed);
  const usd = (r: { inputTokens: number; outputTokens: number }) => (r.inputTokens / 1e6) * rin + (r.outputTokens / 1e6) * rout;
  const total = ok.reduce((a, r) => a + usd(r), 0) * inr;
  const covers = ok.filter((r) => r.kind === "COVER"), papers = ok.filter((r) => r.kind === "QUESTION_PAPER");
  const coverCost = covers.reduce((a, r) => a + usd(r), 0) * inr;
  const perCall = covers.length ? coverCost / covers.length : 0;
  const tokens = ok.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0);
  return (
    <Panel title="AI reading (Gemini)" sub={`${on ? (st.paused ? "Paused" : "On") : "Off now"} · model ${st.inUse} · price $${rin} / $${rout} per 1M tokens (input / output) — change it in Settings`}>
      {on && st.paused && <div className="mb-3"><Notice tone="error" title="Gemini is paused — the OCR rules are being used">{st.paused}. Fix it in the server's <code>.env</code>, then run <code>npm run gemini:check</code> and restart the portal.</Notice></div>}
      {on && !st.paused && st.inUse !== st.configured && <div className="mb-3"><Notice tone="amber" title={`Model "${st.configured}" is not available to your key`}>The portal is using <b>{st.inUse}</b> instead. Put <code>GEMINI_MODEL={st.inUse}</code> in <code>.env</code> to make this permanent.</Notice></div>}
      <KpiRow>
        <Kpi icon={Sparkles} label="Pages read by Gemini" value={ok.reduce((a, r) => a + r.pages, 0).toLocaleString("en-IN")} hint={`${covers.length} cover page(s) · ${papers.length} question paper(s)${rows.length - ok.length ? ` · ${rows.length - ok.length} failed (OCR used instead)` : ""}`} accent="blue" />
        <Kpi icon={ScanText} label="Tokens used" value={tokens.toLocaleString("en-IN")} hint="input + output" accent="grey" />
        <Kpi icon={Calculator} label="Cost per answer sheet" value={inrFmt(perCall)} hint={`Gemini reads ~1 cover page per answer sheet · ${sheets.toLocaleString("en-IN")} sheets so far`} accent="amber" />
        <Kpi icon={IndianRupee} label="Gemini cost (at paid price)" value={inrFmt(total)} hint="A free-tier key is not charged — this is what a paid key would cost" accent="red" />
      </KpiRow>
    </Panel>
  );
}
