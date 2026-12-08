import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { PrismaClient, Prisma } from "@prisma/client";
import { withMongoNulls } from "./mongo-null";

function createClient() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured. Copy .env.example to .env and set it.");
  const base = new PrismaClient({ log: [{ emit: "stdout", level: "error" }, { emit: "event", level: "query" }] });
  // Slow database calls are logged (DB_SLOW_MS, default 500 ms; 0 turns it off) so a slow page can be traced to
  // the database (e.g. a far-away Atlas region) rather than to Next.js compiling. Only the model and action are
  // logged — never the values, so no student data reaches the log.
  const slow = Number(process.env.DB_SLOW_MS ?? 500);
  if (slow > 0) (base as unknown as { $on: (e: "query", cb: (ev: { duration: number; query: string }) => void) => void }).$on("query", (ev) => {
    if (ev.duration < slow) return;
    const what = (ev.query.match(/db\.(\w+)\.(\w+)\(/) ?? [])[0]?.replace(/\($/, "") ?? ev.query.slice(0, 40).replace(/[^\w.]/g, " ");
    console.warn(`[db] slow: ${ev.duration} ms ${what}`);
  });
  return withMongoNulls(base) as unknown as PrismaClient;
}
const g = globalThis as unknown as { prisma?: PrismaClient };
export const prisma = g.prisma ?? createClient();
if (process.env.NODE_ENV !== "production") g.prisma = prisma;

export type Tx = Prisma.TransactionClient;
export type Db = PrismaClient | Tx;
export { Prisma };

export const txContext = new AsyncLocalStorage<{ tx?: Tx }>();

function isTransient(e: unknown) {
  const err = e as { code?: string; message?: string };
  return err?.code === "P2034" || /WriteConflict|TransientTransactionError|write conflict/i.test(String(err?.message ?? ""));
}

/** Interactive MongoDB transaction, retried with backoff on write conflicts. */
export async function withTx<T>(fn: (tx: Tx) => Promise<T>, opts?: { timeout?: number }): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction((tx) => txContext.run({ tx }, async () => await fn(tx)), { timeout: opts?.timeout ?? 60_000, maxWait: 15_000 });
    } catch (e) {
      if (attempt >= 7 || !isTransient(e)) throw e;
      await new Promise((r) => setTimeout(r, Math.min(1000, 50 * 2 ** (attempt - 1)) + Math.random() * 50));
    }
  }
}

/** Stand-in for SELECT … FOR UPDATE: a concurrent transaction locking the same document conflicts and retries. */
export async function lockDoc(tx: Tx, collection: string, id: string) {
  await tx.$runCommandRaw({ update: collection, updates: [{ q: { _id: id }, u: { $set: { _lock: new Date() } } }] });
}

/** Atomic sequential numbers, e.g. nextNumber(tx, "BU-COPY") → 7. */
export async function nextNumber(db: Db, key: string): Promise<number> {
  const r = (await db.$runCommandRaw({ findAndModify: "code_counters", query: { _id: key }, update: { $inc: { value: 1 } }, upsert: true, new: true })) as { value?: { value?: unknown } };
  const raw = r.value?.value;
  return Number(raw && typeof raw === "object" ? Object.values(raw)[0] : raw ?? 1);
}
