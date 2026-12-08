import "server-only";
import { prisma, type Db } from "@/lib/db";

/**
 * Background jobs stored in MongoDB. A worker claims one job at a time atomically, so several
 * workers (or the in-app runner plus `npm run worker`) never process the same job twice.
 * Failed jobs are retried with backoff up to maxAttempts.
 */
export type JobHandler = (job: { id: string; payload: Record<string, unknown>; batchId: string | null }, progress: (pct: number, message?: string) => Promise<void>) => Promise<void>;
const handlers = new Map<string, JobHandler>();
export const registerJob = (type: string, h: JobHandler) => handlers.set(type, h);

export async function enqueue(db: Db, type: string, payload: Record<string, unknown>, batchId?: string | null) {
  return db.job.create({ data: { type, payload: payload as never, batchId: batchId ?? null, message: "Waiting to start" } });
}

type Lane = { only?: string[]; except?: string[] };
async function claim(lane: Lane = {}) {
  // A running job refreshes lockedAt every 30 s (heartbeat). If the server was stopped mid-job
  // (Ctrl + C, restart), its job is picked up again after 2 minutes instead of looking stuck.
  const stale = new Date(Date.now() - 2 * 60_000);
  const candidates = await prisma.job.findMany({
    where: { OR: [{ status: "QUEUED", runAfter: { lte: new Date() } }, { status: "RUNNING", lockedAt: { lt: stale } }], ...(lane.only ? { type: { in: lane.only } } : lane.except ? { type: { notIn: lane.except } } : {}) },
    orderBy: { createdAt: "asc" }, take: 5,
  });
  for (const c of candidates) {
    const r = await prisma.job.updateMany({ where: { id: c.id, status: c.status, attempts: c.attempts }, data: { status: "RUNNING", lockedAt: new Date(), attempts: { increment: 1 }, message: "Started" } });
    if (r.count) return prisma.job.findUnique({ where: { id: c.id } });
  }
  return null;
}

/** Runs queued jobs until none are left. Returns how many ran. */
export async function runPendingJobs(limit = 50, lane: Lane = {}): Promise<number> {
  let n = 0;
  for (; n < limit; n++) {
    const job = await claim(lane);
    if (!job) break;
    const h = handlers.get(job.type);
    const progress = async (pct: number, message?: string) => { await prisma.job.update({ where: { id: job.id }, data: { progress: Math.round(pct), message: message ?? undefined, lockedAt: new Date() } }); };
    const beat = setInterval(() => { prisma.job.update({ where: { id: job.id }, data: { lockedAt: new Date() } }).catch(() => undefined); }, 30_000);
    try {
      if (!h) throw new Error(`No handler for job type ${job.type}`);
      await h({ id: job.id, payload: job.payload as Record<string, unknown>, batchId: job.batchId }, progress);
      await prisma.job.update({ where: { id: job.id }, data: { status: "DONE", progress: 100, finishedAt: new Date(), error: null } });
    } catch (e) {
      const msg = (e as Error).message ?? String(e);
      console.error(`[job ${job.type}]`, e);
      const retry = job.attempts < job.maxAttempts;
      await prisma.job.update({ where: { id: job.id }, data: retry ? { status: "QUEUED", runAfter: new Date(Date.now() + 30_000 * job.attempts), error: msg, message: `Retrying after an error: ${msg}` } : { status: "FAILED", error: msg, message: msg, finishedAt: new Date() } });
    } finally {
      clearInterval(beat);
    }
  }
  return n;
}

let started = false;
/** Polls for jobs every few seconds inside this process (used by the app server and `npm run worker`). */
export function startJobLoop(intervalMs = 3000) {
  if (started) return;
  started = true;
  // Two lanes: question papers are read beside answer sheets, so a slow paper (e.g. Gemini waiting on its rate
  // limit) never holds up separating and identifying the answer sheets.
  for (const lane of [{ only: ["PROCESS_PAPER"] }, { except: ["PROCESS_PAPER"] }] as Lane[]) {
    let busy = false;
    setInterval(async () => {
      if (busy) return;
      busy = true;
      try { await runPendingJobs(50, lane); } catch (e) { console.error("[jobs]", e); } finally { busy = false; }
    }, intervalMs).unref?.();
  }
}
