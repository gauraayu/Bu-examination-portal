import "server-only";
import crypto from "node:crypto";
import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { googleConfigured, googleProvider } from "./google";
import { simulationProvider } from "./simulation";
import { alertAdmins } from "../alerts";
import { tesseractProvider } from "./tesseract";
import type { OcrInput, OcrPage, OcrProvider } from "./types";

export * from "./types";

/** Provider abstraction: Google Vision when credentials are configured, otherwise the labelled simulation. */
export function ocrProvider(): OcrProvider {
  if (process.env.OCR_PROVIDER === "simulation") return simulationProvider;
  if (process.env.OCR_PROVIDER === "tesseract") return tesseractProvider;
  return googleConfigured() ? googleProvider : simulationProvider;
}

export type OcrContext = { collegeId?: string | null; examId?: string | null; batchId?: string | null; kind: "ANSWER_SHEET" | "QUESTION_PAPER" | "MAPPING_SHEET" };

/** Pages billed to Google this calendar month (simulated and cached pages are free). */
export async function billablePagesThisMonth() {
  const start = new Date(); start.setDate(1); start.setHours(0, 0, 0, 0);
  const rows = await prisma.ocrUsage.findMany({ where: { simulated: false, createdAt: { gte: start }, provider: { not: "Tesseract (offline)" } }, select: { pages: true } });
  return rows.reduce((s, r) => s + r.pages, 0);
}

export async function estimatedCostUsd(pages: number, alreadyThisMonth = 0) {
  const free = await getSetting("ocrFreePagesPerMonth");
  const rate = await getSetting("ocrUsdPer1000");
  const paid = Math.max(0, alreadyThisMonth + pages - Math.max(free, alreadyThisMonth));
  return (paid / 1000) * rate;
}

/**
 * Reads pages with caching (identical page images are never sent twice), retries, monthly budget
 * enforcement and usage recording. Returns one OcrPage per input, in order.
 */
export async function ocrPages(inputs: OcrInput[], ctx: OcrContext): Promise<{ pages: OcrPage[]; simulated: boolean; provider: string }> {
  const provider = ocrProvider();
  // Readings are cached per engine: a page read by the free offline engine is not reused when Google Vision is on.
  // (Google Vision's key stays as before, so pages already paid for are never read again.)
  const engineTag = provider.simulated || provider.name.startsWith("Google") ? "" : `|${provider.name}|v2${ctx.kind === "MAPPING_SHEET" ? "|table" : ctx.kind === "QUESTION_PAPER" ? "|osd-cols" : ""}`;
  const hashes = inputs.map((p) => crypto.createHash("sha256").update(p.png).update(provider.simulated ? JSON.stringify(p.textLayer ?? []) : "").update(engineTag).digest("hex"));
  const cached = await prisma.ocrCache.findMany({ where: { provider: provider.name, hash: { in: hashes } } });
  const byHash = new Map(cached.map((c) => [c.hash, c.result as unknown as OcrPage]));
  const todo = inputs.map((p, i) => ({ p, i })).filter(({ i }) => !byHash.has(hashes[i]));

  if (!provider.simulated && !provider.free && todo.length) {
    const budget = await getSetting("ocrMonthlyBudgetUsd", ctx.collegeId);
    const month = await billablePagesThisMonth();
    const projected = await estimatedCostUsd(todo.length, month) + (await estimatedCostUsd(month, 0));
    if (projected > budget) {
      await alertAdmins(ctx.collegeId, "OCR budget used up — scanning has stopped", `This month's Google OCR budget (USD ${budget}) is reached, so new answer sheets and question papers are not being read. The Super Admin can raise the budget in System Settings.`);
      throw new Error(`The monthly OCR budget (USD ${budget}) would be exceeded. Ask the Super Admin to raise the budget in System Settings, or wait until next month.`);
    }
    if (projected > budget * 0.8) await alertAdmins(ctx.collegeId, "80% of the OCR budget is used", `Google OCR has used about USD ${projected.toFixed(2)} of this month's USD ${budget} budget. When it is used up, scanning stops until the budget is raised.`);
  }

  const retryLimit = await getSetting("ocrRetryLimit", ctx.collegeId);
  let retried = 0, failed = 0;
  const results: OcrPage[] = new Array(inputs.length);
  for (let k = 0; k < todo.length; k += 16) {
    const chunk = todo.slice(k, k + 16);
    let attempt = 0;
    for (;;) {
      try {
        const res = await provider.recognize(chunk.map((c) => c.p), { kind: ctx.kind });
        chunk.forEach((c, j) => { results[c.i] = res[j]; });
        await prisma.ocrCache.createMany({ data: chunk.map((c, j) => ({ hash: hashes[c.i], provider: provider.name, result: res[j] as never })) }).catch(() => undefined);
        break;
      } catch (e) {
        attempt++;
        const msg = (e as Error).message;
        // Permanent refusals (quota used up, key or billing problem) are not retried, and the admins are told.
        const quota = /\b429\b|quota|RESOURCE_EXHAUSTED|rate limit/i.test(msg), denied = /\b40[13]\b|PERMISSION_DENIED|API key not valid|billing/i.test(msg);
        if (quota || denied) {
          await alertAdmins(ctx.collegeId, quota ? "Google OCR quota reached — scanning has stopped" : "Google OCR refused the key — scanning has stopped",
            quota ? "Google Vision answered that the quota is used up. Batches will fail until the quota resets (usually daily or per minute) or is raised in Google Cloud." : `Google Vision refused the request: ${msg.slice(0, 160)}. Check the key, billing and that the Cloud Vision API is enabled.`);
          if (denied || attempt > retryLimit) { failed += chunk.length; throw e; }
        }
        if (attempt > retryLimit) { failed += chunk.length; throw e; }
        retried += chunk.length;
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      }
    }
  }
  inputs.forEach((_, i) => { if (!results[i]) results[i] = byHash.get(hashes[i])!; });
  await prisma.ocrUsage.create({ data: { collegeId: ctx.collegeId ?? null, examId: ctx.examId ?? null, batchId: ctx.batchId ?? null, provider: provider.name, simulated: provider.simulated, kind: ctx.kind, pages: todo.length, cached: inputs.length - todo.length, retried, failed } });
  return { pages: results, simulated: provider.simulated, provider: provider.name };
}
