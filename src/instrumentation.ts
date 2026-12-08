/**
 * Runs once when the Next.js server starts.
 * 1. If DATABASE_URL is a mongodb+srv:// string it is resolved to the plain mongodb:// form
 *    (scripts/mongo-srv.cjs), so the app works on networks that block DNS SRV lookups.
 * 2. Starts the in-app background job runner (OCR, separation, masking, annotated PDFs),
 *    unless RUN_JOBS_IN_APP=false because a separate `npm run worker` process is used.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { resolveDatabaseUrl, startWorkers } = await import("./instrumentation-node");
    await resolveDatabaseUrl();
    if (process.env.RUN_JOBS_IN_APP !== "false") await startWorkers();
  }
}
