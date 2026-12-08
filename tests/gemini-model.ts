/**
 * Gemini model problems: a model that does not exist (404 NOT_FOUND), a bad key (403), logging without the key.
 * Runs against tests/mocks/gemini-mock.cjs, which answers like the real API.
 */
import { spawn, execFileSync, spawnSync } from "child_process";
const PORT = 9915;
process.env.GEMINI_API_KEY = "gkey"; process.env.GEMINI_ENDPOINT = `http://127.0.0.1:${PORT}`; process.env.GEMINI_RPM = "600";
process.env.GEMINI_MODEL = ' "models/gemini-2.5-flash" ';  // not given to new keys any more (404), written with quotes and a models/ prefix
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
const step = (s: string) => console.log(`\n▶ ${s}`);
const mock = (path: string, body?: unknown) => fetch(`http://127.0.0.1:${PORT}${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((r) => r.text());
type Call = { url: string; model?: string; list?: boolean; key: boolean; keyInUrl?: boolean; kind?: string };
const calls = async () => JSON.parse(await mock("/calls")) as Call[];

async function main() {
  const srv = spawn(process.execPath, [`${__dirname}/mocks/gemini-mock.cjs`], { env: { ...process.env, MOCK_PORT: String(PORT) }, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 600));
  const logs: string[] = [];
  for (const k of ["log", "warn", "error"] as const) { const orig = console[k]; console[k] = (...a: unknown[]) => { const t = a.map(String).join(" "); if (t.startsWith("[gemini]")) logs.push(t); else orig(...a); }; }
  try {
    const g = await import("../src/lib/ai/gemini");
    const sharp = (await import("sharp")).default;
    const img = await sharp({ create: { width: 30, height: 30, channels: 3, background: "#fff" } }).png().toBuffer();

    step("Configured model");
    ok(g.configuredModel() === "gemini-2.5-flash", `GEMINI_MODEL tidied: quotes, spaces and "models/" removed → ${g.configuredModel()}`);

    step("ListModels");
    const list = await g.listModels();
    ok(list.length === 6 && list.every((m) => !m.name.startsWith("models/")), `${list.length} models listed`);
    const pick = await g.pickModel();
    ok(pick.model === "gemini-2.5-flash", `ListModels still lists the configured gemini-2.5-flash (${pick.model}) — only a real request shows it is refused`);

    step("404 NOT_FOUND on the configured model → switches to a supported model and reads the paper");
    await mock("/set", { reset: true });
    const d = await g.geminiReadPaper([img], "", {});
    const c1 = await calls();
    ok(d.questions.length === 5 && d.computedTotal === 30, `paper read after the switch (${d.questions.length} rows, total ${d.computedTotal})`);
    ok(c1[0]?.model === "gemini-2.5-flash" && c1.some((c) => c.list) && c1.filter((c) => c.model === "gemini-3.5-flash-lite").length >= 1, `first gemini-2.5-flash (404 "no longer available to new users"), then ListModels, then Google's suggestion gemini-3.5-flash-lite`);
    ok(c1.filter((c) => c.model === "gemini-2.5-flash").length === 1, "the missing model was asked only once — a 404 is not retried");
    ok(g.geminiStatus().inUse === "gemini-3.5-flash-lite" && g.geminiStatus().configured === "gemini-2.5-flash", "status shows configured vs model in use");
    ok(logs.some((l) => /gemini-2\.5-flash" is not available \(404\); Google suggests gemini-3\.5-flash-lite/.test(l)) && logs.some((l) => /GEMINI_MODEL=gemini-3\.5-flash-lite/.test(l)), "server log explains the 404 and the fix (GEMINI_MODEL=gemini-3.5-flash-lite)");

    step("Later requests go straight to the working model");
    await mock("/set", { reset: true });
    await g.geminiReadCover(img, {});
    const c2 = await calls();
    ok(c2.length === 1 && c2[0].model === "gemini-3.5-flash-lite", "one request, no new 404");
    ok(c2.every((c) => c.key && !c.keyInUrl), "key sent in the x-goog-api-key header, never in the URL");

    step("Self-test (npm run gemini:check)");
    const st = await g.geminiSelfTest();
    ok(st.ok && st.used === "gemini-3.5-flash-lite", `real generateContent request with an image works on ${st.used}`);
    await mock("/set", { mode: "dbms" });
    const run = spawnSync(process.execPath, [require.resolve("tsx/cli"), "--require", "./scripts/server-only-shim.cjs", "scripts/gemini-check.ts"], { env: { ...process.env, GEMINI_MODEL: "gemini-2.5-flash" }, encoding: "utf8" });
    const out = run.stdout + run.stderr;
    await mock("/set", { mode: "ok" });
    ok(run.status === 1 && /✗ GEMINI_MODEL = gemini-2\.5-flash does NOT work for this key \(404\): This model models\/gemini-2\.5-flash is no longer available to new users/.test(out), "check makes a real request, so a model that is listed but refused is caught (your exact case)");
    ok(/answered 12/.test(out) && /instructions kept separate/.test(out) && /"Attempt any TWO" understood/.test(out) && /maximum marks 20 = what a student can score/.test(out), "check verifies text, image reading, instructions, choices and marks");
    ok(/usage record\(s\) saved and read back/.test(out), "check confirms the cost record is in MongoDB");
    ok(/Put GEMINI_MODEL=gemini-3\.5-flash-lite in \.env.*tested: works/.test(out), "check says which model to put in .env, after testing that it works");
    ok(!out.includes("gkey"), "check script never prints the key");

    step("No usable model at all → clear error, Gemini paused, OCR takes over");
    await mock("/set", { reset: true, models: ["text-embedding-004"], blocked: [] });
    process.env.GEMINI_MODEL = "gemini-3.8-flash";
    // fresh module state: a new process would start clean; here the resolved model is reset by asking for a missing one
    let e1 = "";
    try { await g.geminiReadCover(img, {}); } catch (e) { e1 = (e as Error).message; }
    ok(/no Gemini model that can read images|tried/.test(e1), `error says why: "${e1.slice(0, 90)}…"`);
    const n = (await calls()).length;
    let e2 = "";
    try { await g.geminiReadCover(img, {}); } catch (e) { e2 = (e as Error).message; }
    ok(/paused/.test(e2) && (await calls()).length === n, "next request is not sent at all (paused for 10 minutes)");
  } finally {
    srv.kill();
  }

  step("403 (bad key) is permanent: not retried, Gemini paused, key never logged");
  const srv2 = spawn(process.execPath, [`${__dirname}/mocks/gemini-mock.cjs`], { env: { ...process.env, MOCK_PORT: String(PORT + 1) }, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 600));
  try {
    const out = execFileSync(process.execPath, [require.resolve("tsx/cli"), "--require", "./scripts/server-only-shim.cjs", "-e", `
      process.env.GEMINI_API_KEY="WRONG-SECRET-KEY-123"; process.env.GEMINI_ENDPOINT="http://127.0.0.1:${PORT + 1}"; process.env.GEMINI_MODEL="gemini-3.8-flash"; process.env.GEMINI_RPM="600";
      import("./src/lib/ai/gemini").then(async (g) => {
        const t0 = Date.now(); let m1 = "", m2 = "";
        try { await g.geminiReadCover(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"), {}); } catch (e) { m1 = e.message; }
        try { await g.geminiReadCover(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"), {}); } catch (e) { m2 = e.message; }
        const calls = await (await fetch("http://127.0.0.1:${PORT + 1}/calls", { method: "POST" })).json();
        console.log("RESULT " + JSON.stringify({ m1, m2, n: calls.length, ms: Date.now() - t0 }));
      });`], { encoding: "utf8", cwd: process.cwd() });
    const res = JSON.parse(out.split("RESULT ")[1]);
    ok(/403/.test(res.m1) && /API key|Generative Language API/.test(res.m1), `clear message: "${res.m1.slice(0, 100)}…"`);
    ok(res.n === 1, `asked Google once (${res.n} request) — no retries on 403`);
    ok(/paused/.test(res.m2), "second request not sent (paused)");
    ok(res.ms < 5000, `failed fast (${res.ms} ms), the batch is not held up`);
    ok(!out.includes("WRONG-SECRET-KEY-123"), "the key does not appear anywhere in the logs");
  } finally { srv2.kill(); }

  step("Cost not saved: the exact reason, not a generic hint");
  {
    const g = await import("../src/lib/ai/gemini");
    const { prisma } = await import("../src/lib/db");
    const fs = await import("node:fs/promises");
    const row = { collegeId: null, examId: null, batchId: null, model: "gemini-3.8-flash", kind: "CHECK", pages: 1, inputTokens: 10, outputTokens: 5, failed: false };
    const saved = await g.saveUsage(row);
    ok(!!(await prisma.aiUsage.findUnique({ where: { id: saved.id } })), "usage row saved and read back from MongoDB");
    await prisma.aiUsage.delete({ where: { id: saved.id } });
    const real = (prisma as unknown as { aiUsage: unknown }).aiUsage;
    Object.defineProperty(prisma, "aiUsage", { value: undefined, configurable: true, writable: true });
    const dir = await fs.mkdtemp("/tmp/oldschema-");
    await fs.mkdir(`${dir}/prisma`);
    const schema = await fs.readFile("prisma/schema.prisma", "utf8");
    await fs.writeFile(`${dir}/prisma/schema.prisma`, schema.replace(/model AiUsage \{[\s\S]*?\n\}/, ""));
    const cwd = process.cwd(); process.chdir(dir);
    let m1 = ""; try { await g.saveUsage(row); } catch (e) { m1 = (e as Error).message; }
    process.chdir(cwd);
    ok(/your prisma\/schema\.prisma has no `model AiUsage`/.test(m1), "older schema.prisma (like yours: 41 collections) → says to replace prisma/schema.prisma");
    let m2 = ""; try { await g.saveUsage(row); } catch (e) { m2 = (e as Error).message; }
    ok(/Prisma Client loaded by the running portal does not/.test(m2), "schema up to date but old client in memory → says to stop the portal, generate, start again");
    Object.defineProperty(prisma, "aiUsage", { value: real, configurable: true, writable: true });
    const bad = await g.saveUsage({ ...row, pages: 2.7, inputTokens: -3 }).catch((e) => e as Error);
    ok(!(bad instanceof Error) && (await prisma.aiUsage.findUnique({ where: { id: (bad as { id: string }).id } }))?.pages === 3, "odd numbers are cleaned (2.7 pages → 3, negative tokens → 0) instead of being rejected");
    if (!(bad instanceof Error)) await prisma.aiUsage.delete({ where: { id: (bad as { id: string }).id } });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
