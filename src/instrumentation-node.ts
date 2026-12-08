import { resolveSrvUrl } from "../scripts/mongo-srv.cjs";

/** Node.js-only part of instrumentation.ts (kept separate so the edge bundle never sees `dns`). */
export async function resolveDatabaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url?.startsWith("mongodb+srv://")) return;
  try {
    process.env.DATABASE_URL = await resolveSrvUrl(url);
  } catch (e) {
    console.warn(`⚠ Could not look up the MongoDB SRV records (${(e as Error).message}). Using DATABASE_URL as it is.`);
  }
}

export async function startWorkers() {
  await import("@/services/pipeline");
  await import("@/services/evaluation");
  const { startJobLoop } = await import("@/lib/jobs");
  startJobLoop(2500);
}
