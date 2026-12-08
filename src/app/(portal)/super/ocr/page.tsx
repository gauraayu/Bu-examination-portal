import { redirect } from "next/navigation";
import { SHOW_OCR_COST } from "@/components/shell/nav";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { getSetting } from "@/lib/settings";
import { ocrProvider } from "@/lib/ocr";
import { Card, Notice, PageHeader, Progress, Stat, Table } from "@/components/ui";
import { SettingRow } from "@/components/admin/setting-row";
import { round2 } from "@/lib/utils";
import { OcrCost } from "@/components/admin/ocr-cost";

export const dynamic = "force-dynamic";
export default async function Page() {
  await requireUser(["SUPER_ADMIN"]);
  if (!SHOW_OCR_COST) redirect("/super"); // hidden unless NEXT_PUBLIC_SHOW_OCR_COST=1
  const p = ocrProvider();
  const [budget, warn, maxPages, retry, free, rate, inr, gin, gout] = await Promise.all(["ocrMonthlyBudgetUsd", "ocrBudgetWarnPercent", "ocrMaxBatchPages", "ocrRetryLimit", "ocrFreePagesPerMonth", "ocrUsdPer1000", "usdToInr", "geminiUsdPer1MInput", "geminiUsdPer1MOutput"].map((k) => getSetting(k as "ocrRetryLimit")));
  const start = new Date(); start.setDate(1); start.setHours(0, 0, 0, 0);
  const all = await prisma.ocrUsage.findMany({ orderBy: { createdAt: "desc" } });
  const month = all.filter((u) => u.createdAt >= start);
  const billable = month.filter((u) => !u.simulated).reduce((a, u) => a + u.pages, 0);
  const paid = Math.max(0, billable - free);
  const usd = round2((paid / 1000) * rate);
  const sum = (rows: typeof all, f: (u: (typeof all)[number]) => number) => rows.reduce((a, u) => a + f(u), 0);
  const group = (key: (u: (typeof all)[number]) => string) => { const m = new Map<string, typeof all>(); for (const u of all) m.set(key(u), [...(m.get(key(u)) ?? []), u]); return [...m.entries()]; };
  const colleges = new Map((await prisma.college.findMany()).map((c) => [c.id, c.code]));
  const exams = new Map((await prisma.examination.findMany()).map((e) => [e.id, e.name]));
  const row = (label: string, rows: typeof all) => { const real = sum(rows.filter((u) => !u.simulated), (u) => u.pages); return <tr key={label}><td className="td">{label}</td><td className="td num">{sum(rows, (u) => u.pages)}</td><td className="td num">{sum(rows.filter((u) => u.kind === "ANSWER_SHEET"), (u) => u.pages)}</td><td className="td num">{sum(rows.filter((u) => u.kind === "QUESTION_PAPER"), (u) => u.pages)}</td><td className="td num">{sum(rows.filter((u) => u.kind === "MAPPING_SHEET"), (u) => u.pages)}</td><td className="td num">{sum(rows, (u) => u.cached)}</td><td className="td num">{sum(rows, (u) => u.failed)}</td><td className="td num">{sum(rows, (u) => u.retried)}</td><td className="td num">{real}</td><td className="td num">${round2((real / 1000) * rate)}</td></tr>; };
  const head = ["", "Pages", "Answer sheets", "Question papers", "Registers", "Cached (free)", "Failed", "Retried", "Sent to Google", "Est. USD (before free tier)"];
  return (
    <>
      <PageHeader title="OCR usage & cost" sub="Pages read by Google OCR and what they cost — university-wide. Figures are estimates; the actual charge is on the Google Cloud bill." />
      <OcrCost collegeId={null} />
      <h2 className="mb-3 mt-8 text-[17px] font-semibold">Budget and detailed usage</h2>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Pages this month" value={sum(month, (u) => u.pages)} hint={`${sum(month.filter((u) => u.simulated), (u) => u.pages)} simulated`} />
        <Stat label="Billable pages" value={billable} hint={`free tier ${free}/month`} />
        <Stat label="Free tier left" value={Math.max(0, free - billable)} tone="green" />
        <Stat label="Paid pages" value={paid} tone={paid ? "amber" : undefined} />
        <Stat label="Estimated cost" value={`$${usd}`} hint={`≈ ₹${Math.round(usd * inr)}`} tone="blue" />
        <Stat label="Budget used" value={`${budget ? Math.round((usd / budget) * 100) : 0}%`} hint={`of $${budget}`} tone={usd >= (budget * warn) / 100 ? "red" : undefined} />
      </div>
      <Card className="mb-4"><Progress value={budget ? (usd / budget) * 100 : 0} tone={usd >= (budget * warn) / 100 ? "red" : "blue"} /><p className="mt-1 text-xs text-ink-muted">An alert shows at {warn}% of the monthly budget. At 100% new OCR is refused with a clear message until the budget is raised or the month ends. Results are cached by page, and answer sheets are never read again during evaluation.</p></Card>
      <div className="grid grid-cols-1 gap-4">
        <Card title="Monthly" pad={false}><Table head={head}>{group((u) => u.createdAt.toISOString().slice(0, 7)).map(([k, r]) => row(k, r))}</Table></Card>
        <Card title="Daily (last 30 days)" pad={false}><Table head={head}>{group((u) => u.createdAt.toISOString().slice(0, 10)).slice(0, 30).map(([k, r]) => row(k, r))}</Table></Card>
        <Card title="By college" pad={false}><Table head={head}>{group((u) => colleges.get(u.collegeId ?? "") ?? "—").map(([k, r]) => row(k, r))}</Table></Card>
        <Card title="By examination" pad={false}><Table head={head}>{group((u) => exams.get(u.examId ?? "") ?? "—").map(([k, r]) => row(k, r))}</Table></Card>
        <Card title="Limits and pricing" sub="Pricing changes over time; check the current Google Cloud Vision price list.">
          <SettingRow k="ocrMonthlyBudgetUsd" label="Monthly budget (USD)" value={budget} />
          <SettingRow k="ocrBudgetWarnPercent" label="Warning threshold (%)" value={warn} />
          <SettingRow k="ocrMaxBatchPages" label="Maximum pages per batch" value={maxPages} step="1" />
          <SettingRow k="ocrRetryLimit" label="Retry limit per request" value={retry} step="1" />
          <SettingRow k="ocrFreePagesPerMonth" label="Free pages per month" value={free} step="1" />
          <SettingRow k="ocrUsdPer1000" label="USD per 1,000 pages after free tier" value={rate} />
          <SettingRow k="usdToInr" label="USD → INR rate (for display)" value={inr} />
          <SettingRow k="geminiUsdPer1MInput" label="Gemini: USD per 1M input tokens" value={gin} />
          <SettingRow k="geminiUsdPer1MOutput" label="Gemini: USD per 1M output tokens" value={gout} />
        </Card>
      </div>
    </>
  );
}
