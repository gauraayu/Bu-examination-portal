import "server-only";
import { alertAdmins } from "../alerts";
/**
 * Gemini (Google AI) as a "reader" on top of OCR — optional, switched on by GEMINI_API_KEY.
 *
 *  - Question papers: understands the layout, so instructions ("Answer all questions", "Figures in
 *    brackets show marks") are never taken as questions; reads sub-questions, OR / attempt-any-N choices.
 *  - Answer-sheet covers: reads the handwritten name / roll / enrollment / copy number straight from the
 *    page image and says whether a page is really a cover.
 *
 * Every answer is checked against a strict schema; if Gemini is not configured, fails or returns
 * something unusable, the portal silently falls back to the OCR-only rules.
 */
import { z } from "zod";
import { attainableTotal, type DraftQuestion, type DraftScheme } from "@/lib/qp-parse";
import { prisma } from "@/lib/db";

export type AiCtx = { collegeId?: string | null; examId?: string | null; batchId?: string | null; kind: "QUESTION_PAPER" | "COVER" };

// Free-tier keys allow only a few requests per minute: calls are spaced out (GEMINI_RPM, default 8 per minute).
let nextSlot = 0;
async function slot() {
  const gap = 60_000 / Math.max(1, Number(process.env.GEMINI_RPM || 8));
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + gap;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

// Google now gives the Gemini 2.5 models only to keys that used them before; new keys get 404 NOT_FOUND.
// Google's advice for new projects (Dec 2026): Gemini 3.8 Flash or 3.5 Flash-Lite.
export const DEFAULT_MODEL = "gemini-3.8-flash";
/** GEMINI_MODEL as written in .env, tidied: quotes, spaces and a "models/" prefix are removed. */
export const configuredModel = () => (process.env.GEMINI_MODEL || DEFAULT_MODEL).trim().replace(/^["']|["']$/g, "").replace(/^models\//, "").trim() || DEFAULT_MODEL;
// If the configured model does not exist for this key (404), a supported one is found with ListModels and used instead.
let resolvedModel: string | null = null;
const MODEL = () => resolvedModel ?? configuredModel();
// Permanent errors (invalid key, API not enabled, no model) stop further calls for a while instead of failing every page.
let pausedUntil = 0, pausedReason = "";
/** For the admin screen: which model is configured, which one is actually used, and why Gemini is paused (if it is). */
export function geminiStatus() { return { configured: configuredModel(), inUse: MODEL(), paused: pausedUntil > Date.now() ? pausedReason : null }; }

const redact = (t: string) => { const k = process.env.GEMINI_API_KEY; let o = t.replace(/([?&]key=)[^&\s"']+/g, "$1***"); if (k) o = o.split(k).join("***"); return o; };
function log(level: "info" | "warn" | "error", msg: string, meta: Record<string, unknown> = {}) {
  const line = redact(`[gemini] ${msg}${Object.keys(meta).length ? " " + JSON.stringify(meta) : ""}`);
  if (level === "error") console.error(line); else if (level === "warn") console.warn(line); else console.log(line);
}
const BASE = () => process.env.GEMINI_ENDPOINT || "https://generativelanguage.googleapis.com/v1beta";
export const geminiEnabled = () => !!process.env.GEMINI_API_KEY && process.env.AI_PROVIDER !== "off";

type Part = { text: string } | { inline_data: { mime_type: string; data: string } };

/** JPEG for Gemini. `region` (normalised 0–1) crops to the part that matters, e.g. the student-details block. */
async function toJpegB64(png: Buffer, region?: { x: number; y: number; w: number; h: number }, maxSide = 1800): Promise<string> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const r = region ?? { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.round(r.x * img.width), sy = Math.round(r.y * img.height), sw = Math.round(r.w * img.width), sh = Math.round(r.h * img.height);
  const k = Math.min(1, maxSide / Math.max(sw, sh));
  const c = createCanvas(Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)));
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toBuffer("image/jpeg", 82).toString("base64");
}

// A form label at the START of a line ("Name of Student …", "Roll No. …", "Copy No. …"), not an instruction sentence.
const ID_LABEL = /^\W{0,3}(student'?s?\s*name|name\b|name\s*of|candidate'?s?\s*name|roll|enrol|enroll|copy\s*no|answer\s*book(let)?\s*(no|number)|booklet\s*(no|number)|subject\s*code|paper\s*code|नाम|अनुक्रमांक|नामांकन)/i;
const INSTRUCTION = /instruction|do not|write your|only in|\bboxes\b/i;
/**
 * The student-details block of a cover page, found from the OCR's own line positions: the tightest group of
 * printed form labels (Name, Roll No., Enrollment No., Copy No., Subject Code) across the full width. Sending
 * only this block (not the whole page) to Gemini cuts image tokens and gives the handwriting more pixels.
 * Returns undefined when fewer than two labels are found — then the whole page is sent.
 */
export function idRegion(lines: { text: string; x: number; y: number; w: number; h: number }[] | undefined) {
  const hits = (lines ?? []).filter((l) => ID_LABEL.test(l.text) && !INSTRUCTION.test(l.text)).sort((a, b) => a.y - b.y);
  if (hits.length < 2) return undefined;
  // Largest run of labels with gaps under 12% of the page height.
  let best = [hits[0]], cur = [hits[0]];
  for (let i = 1; i < hits.length; i++) {
    if (hits[i].y - (cur[cur.length - 1].y + cur[cur.length - 1].h) < 0.12) cur.push(hits[i]); else cur = [hits[i]];
    if (cur.length > best.length) best = [...cur];
  }
  if (best.length < 2) return undefined;
  const top = Math.max(0, best[0].y - 0.035);
  // Handwritten boxes often hide a label from the OCR (e.g. "Roll No." above boxed digits), so the block runs on
  // for about three more form rows — but stops at the instructions / examiner section when that comes first.
  const last = Math.max(...best.map((l) => l.y + l.h));
  const stop = (lines ?? []).filter((l) => l.y > last && /instruction|examiner|for office|marks awarded/i.test(l.text)).sort((a, b) => a.y - b.y)[0];
  const bottom = Math.min(1, stop ? stop.y - 0.005 : 1, last + 0.14);
  const h = Math.max(0.15, bottom - top);
  return { x: 0.02, y: Math.min(top, 1 - h), w: 0.96, h };
}

const warned = new Set<string>();
function warnOnce(msg: string) { if (warned.has(msg)) return; warned.add(msg); log("error", msg); }

/** Why Prisma has no AiUsage model: the schema file is old, or the generated client is older than the schema. */
async function usageModelProblem(): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  const schema = await readFile(`${process.cwd()}/prisma/schema.prisma`, "utf8").catch(() => "");
  if (!schema) return "prisma/schema.prisma was not found next to the running portal";
  if (!/^model\s+AiUsage\b/m.test(schema)) return "your prisma/schema.prisma has no `model AiUsage` (it is an older copy). Replace prisma/schema.prisma with the updated file, stop the portal, run `npx prisma generate` and `npm run db:push`, then start it again";
  return "prisma/schema.prisma has `model AiUsage`, but the Prisma Client loaded by the running portal does not. Stop the portal completely (Ctrl+C), run `npx prisma generate`, then start it again (a running `next dev` keeps the old client in memory)";
}

type UsageRow = { collegeId: string | null; examId: string | null; batchId: string | null; model: string; kind: string; pages: number; inputTokens: number; outputTokens: number; failed: boolean };
/** Saves one Gemini usage row (tokens → cost on the OCR Cost page). Throws with the exact reason if it cannot. */
export async function saveUsage(row: UsageRow) {
  const m = (prisma as unknown as { aiUsage?: { create: (a: { data: UsageRow }) => Promise<{ id: string }> } }).aiUsage;
  if (!m) throw new Error(await usageModelProblem());
  const data = { ...row, pages: Math.max(0, Math.round(row.pages)), inputTokens: Math.max(0, Math.round(row.inputTokens)), outputTokens: Math.max(0, Math.round(row.outputTokens)) };
  try { return await m.create({ data }); }
  catch (e) {
    const err = e as { code?: string; message?: string };
    const msg = (err.message ?? String(e)).split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300);
    throw new Error(`database rejected the usage record${err.code ? ` (${err.code})` : ""}: ${msg}`);
  }
}

/** One JSON answer from Gemini, validated; throws on any problem (callers fall back to OCR rules). */
async function askJson<T>(parts: Part[], schema: z.ZodType<T>, ctx: AiCtx, pages: number): Promise<T> {
  // Cost tracking must never stop the reading; if it cannot be saved, the exact reason is logged once.
  const record = async (inputTokens: number, outputTokens: number, failed: boolean) => {
    try { await saveUsage({ collegeId: ctx.collegeId ?? null, examId: ctx.examId ?? null, batchId: ctx.batchId ?? null, model: MODEL(), kind: ctx.kind, pages, inputTokens, outputTokens, failed }); }
    catch (e) { warnOnce(`cost not saved: ${(e as Error).message}`); }
  };
  try {
    const { value, usage } = await askJsonRaw(parts, schema);
    await record(usage.in, usage.out, false);
    return value;
  } catch (e) { const u = (e as { usage?: { in: number; out: number } }).usage; await record(u?.in ?? 0, u?.out ?? 0, true); throw e; }
}

type ModelInfo = { name: string; displayName?: string; supportedGenerationMethods?: string[] };
/** Gemini ListModels: every model this key may use, with the methods it supports. */
export async function listModels(): Promise<ModelInfo[]> {
  const out: ModelInfo[] = [];
  let page = "";
  for (let n = 0; n < 5; n++) {
    const r = await fetch(`${BASE()}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, { headers: { "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`ListModels failed (${r.status}): ${redact((await r.text()).slice(0, 200))}`);
    const j = (await r.json()) as { models?: ModelInfo[]; nextPageToken?: string };
    out.push(...(j.models ?? []).map((m) => ({ ...m, name: m.name.replace(/^models\//, "") })));
    if (!j.nextPageToken) break;
    page = j.nextPageToken;
  }
  return out;
}
// Preferred replacements, best first: fast multimodal models that read images and return JSON.
const PREFERRED = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-flash-latest", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3-flash-preview", "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"];
const NOT_FOR_READING = /tts|image-generation|-image|embedding|live|native-audio|audio|aqa|imagen|veo|learnlm|gemma|thinking-exp|computer-use|omni|robotics|deep-research|agent/i;
const version = (m: string) => { const v = m.match(/gemini-(\d+)(?:\.(\d+))?/i); return v ? Number(v[1]) * 100 + Number(v[2] ?? 0) : 0; };
const newestFirst = (a: string, b: string) => version(b) - version(a) || a.length - b.length;
/** Picks a supported model that can read page images (generateContent), never one of `exclude`. */
export async function pickModel(exclude: string[] = [], suggested?: string | null): Promise<{ model: string | null; available: string[] }> {
  const all = (await listModels()).filter((m) => (m.supportedGenerationMethods ?? []).includes("generateContent"));
  const ok = all.filter((m) => /^gemini/i.test(m.name) && !NOT_FOR_READING.test(m.name) && !exclude.includes(m.name)).map((m) => m.name);
  const want = configuredModel();
  const model = (suggested && ok.includes(suggested) && !exclude.includes(suggested) ? suggested : null)
    ?? (ok.includes(want) && !exclude.includes(want) ? want : null)
    ?? PREFERRED.find((p) => ok.includes(p))
    ?? ok.filter((m) => /flash/i.test(m) && !/preview|exp/i.test(m)).sort(newestFirst)[0]
    ?? ok.filter((m) => /flash/i.test(m)).sort(newestFirst)[0]
    ?? ok[0] ?? null;
  return { model, available: all.map((m) => m.name) };
}

class GeminiHttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
// Gemini 3 models "think" before answering; at the default level a short question can take 40+ s on a free key.
// Reading a paper or a cover needs little reasoning: GEMINI_THINKING=low (default) | high | off. If a model does not
// accept the setting, it is dropped for that model.
const noThinking = new Set<string>();
function thinking(model: string) {
  const lvl = (process.env.GEMINI_THINKING || "low").toLowerCase();
  if (lvl === "off" || noThinking.has(model)) return {};
  if (/^gemini-(3|flash-latest|flash-lite-latest|pro-latest)/i.test(model)) return { thinkingConfig: { thinkingLevel: lvl === "high" ? "high" : "low" } };
  if (/^gemini-2\.5/i.test(model)) return { thinkingConfig: { thinkingBudget: lvl === "high" ? -1 : /pro/i.test(model) ? 128 : 0 } };
  return {};
}
async function callModel(model: string, parts: Part[]) {
  return fetch(`${BASE()}/models/${encodeURIComponent(model)}:generateContent`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY ?? "" },
    body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: 0, maxOutputTokens: 32768, ...thinking(model) } }),
    signal: AbortSignal.timeout(90_000),
  });
}

export async function askJsonRaw<T>(parts: Part[], schema: z.ZodType<T>): Promise<{ value: T; usage: { in: number; out: number }; model: string }> {
  if (pausedUntil > Date.now()) throw new Error(`Gemini is paused: ${pausedReason}`);
  let last = "";
  const tried: string[] = [];
  for (let attempt = 0; attempt < 4; attempt++) {
    const model = MODEL();
    await slot();
    let r: Response;
    try { r = await callModel(model, parts); }
    catch (e) { last = redact((e as Error).message); log("warn", "network error, retrying", { model, attempt: attempt + 1, error: last }); await new Promise((s) => setTimeout(s, 1500 * (attempt + 1))); continue; }
    // The configured model is overloaded (503 "high demand") again: switch to another image-reading model for now.
    if (r.status === 503 && attempt >= 1 && !tried.includes(model) && tried.length < 2) {
      tried.push(model);
      try {
        const pick = await pickModel(tried);
        if (pick.model) { resolvedModel = pick.model; log("warn", `model "${model}" is overloaded (503); using "${pick.model}" for now. Put GEMINI_MODEL=${pick.model} in .env to make this permanent.`); attempt--; continue; }
      } catch { /* keep retrying the same model */ }
    }
    if (r.status === 429 || r.status >= 500) {
      last = r.status === 429 ? "429 — rate limit reached, waiting" : `${r.status}`;
      log("warn", "temporary error, retrying", { model, status: r.status, attempt: attempt + 1 });
      // 503 = Google's model is overloaded for a moment: wait longer between tries.
      await new Promise((s) => setTimeout(s, (r.status === 429 ? 20_000 : r.status === 503 ? 8000 : 2000) * (attempt + 1)));
      continue;
    }
    if (!r.ok) {
      const body = redact((await r.text()).slice(0, 400));
      if (r.status === 400 && /thinking/i.test(body) && !noThinking.has(model)) { noThinking.add(model); log("warn", `model "${model}" does not accept the thinking setting; sending without it`); attempt--; continue; }
      const notFound = r.status === 404 || (r.status === 400 && /not found|is not supported for generateContent|unknown model|model.*not exist/i.test(body));
      if (notFound && tried.length < 3) {
        // The model is wrong, retired, or not given to this key — ListModels may still list it, so the real request
        // decides. Google's own suggestion ("use models/…") is tried first, then the best other image-reading model.
        tried.push(model);
        const suggested = (body.match(/use (?:\\?["']?)models\/([\w.-]+)/i) ?? [])[1] ?? null;
        log("error", `model "${model}" is not available (${r.status})${suggested ? `; Google suggests ${suggested}` : ""}; looking up supported models`, { status: r.status, response: body });
        let pick: Awaited<ReturnType<typeof pickModel>>;
        try { pick = await pickModel(tried, suggested); }
        catch (e) { pausedUntil = Date.now() + 10 * 60_000; pausedReason = `model "${model}" not found and the model list could not be read (${redact((e as Error).message)})`; log("error", pausedReason); throw new GeminiHttpError(r.status, pausedReason); }
        if (pick.model) {
          resolvedModel = pick.model;
          log("warn", `using "${pick.model}" instead of "${model}". Put GEMINI_MODEL=${pick.model} in .env to make this permanent.`);
          attempt--; continue; // retry at once with the other model (not counted as a retry)
        }
        pausedUntil = Date.now() + 10 * 60_000;
        void alertAdmins(null, "Gemini has no usable model — OCR rules are being used", "None of the Gemini models this key can see can read images. Run \"npm run gemini:check\" on the server and set GEMINI_MODEL.");
        pausedReason = `no Gemini model that can read images is available to this API key (tried ${tried.join(", ")}; models: ${pick.available.slice(0, 8).join(", ") || "none"})`;
        log("error", pausedReason);
        throw new GeminiHttpError(404, pausedReason);
      }
      // 400 / 401 / 403 / 404 are permanent: never retried. Bad keys / disabled API pause Gemini for 10 minutes.
      const hint = r.status === 403 ? " — check the API key, that the Generative Language API is enabled, and the key's API restrictions"
        : r.status === 401 || /API key not valid|API_KEY_INVALID/i.test(body) ? " — the API key is not valid" : "";
      if (r.status === 401 || r.status === 403 || /API key not valid|API_KEY_INVALID|SERVICE_DISABLED|PERMISSION_DENIED/i.test(body)) {
        pausedUntil = Date.now() + 10 * 60_000; pausedReason = `Google answered ${r.status}${hint}`;
        void alertAdmins(null, "Gemini refused the key — OCR rules are being used", `Gemini answered ${r.status}${hint}. Papers and covers are still read with Google Vision OCR alone. Run "npm run gemini:check" on the server.`);
      }
      log("error", `request failed (${r.status})${hint}`, { model, response: body });
      throw new GeminiHttpError(r.status, `Gemini request failed (${r.status})${hint}: ${body.slice(0, 200)}`);
    }
    const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number }; promptFeedback?: { blockReason?: string } };
    const u = j.usageMetadata ?? {};
    const usage = { in: u.promptTokenCount ?? 0, out: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) };
    const cand = j.candidates?.[0];
    const text = cand?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    if (!text) { log("error", "empty answer", { model, finishReason: cand?.finishReason, blockReason: j.promptFeedback?.blockReason }); throw new Error(`Gemini gave no answer (${cand?.finishReason ?? j.promptFeedback?.blockReason ?? "empty"})`); }
    const clean = text.replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "").trim();
    try { return { value: schema.parse(JSON.parse(clean)), usage, model }; }
    catch (e) {
      log("error", "answer was not valid JSON for the expected shape", { model, finishReason: cand?.finishReason, chars: clean.length, error: (e as Error).message.slice(0, 300) });
      const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues;
      const why = issues ? issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : (e as Error).message.slice(0, 160);
      // The tokens were used even though the answer could not be used: they are still counted in the cost.
      throw Object.assign(new Error(cand?.finishReason === "MAX_TOKENS" ? "Gemini's answer was cut off (too long)" : `Gemini's answer could not be used (${why})`), { usage });
    }
  }
  log("error", "gave up after retries", { model: MODEL(), last });
  if (/429|rate limit/i.test(last)) void alertAdmins(null, "Gemini limit reached — OCR rules are being used", "Gemini's free-tier limit (requests per minute or per day) was reached. Papers and covers are still read with Google Vision OCR alone; Gemini will be used again when the limit resets. Lower GEMINI_RPM or use a paid key for large batches.");
  throw new Error(`Gemini could not be reached (${last})`);
}

/** One tiny real request to a specific model (ListModels can list a model the key may not actually use). */
export async function probeModel(model: string): Promise<{ ok: boolean; status: number; message: string; ms: number }> {
  const t0 = Date.now();
  try {
    const r = await callModel(model, [{ text: 'Reply ONLY with JSON: {"ok": true}' }]);
    const body = redact((await r.text()).slice(0, 400));
    const msg = (body.match(/"message":\s*"([^"]+)/) ?? [])[1] ?? body.slice(0, 160);
    return { ok: r.ok, status: r.status, message: r.ok ? "ok" : msg, ms: Date.now() - t0 };
  } catch (e) { return { ok: false, status: 0, message: redact((e as Error).message), ms: Date.now() - t0 }; }
}

/** Checks the set-up end to end: lists models, picks one, and makes one real generateContent call with an image. */
export async function geminiSelfTest() {
  const { createCanvas } = await import("@napi-rs/canvas");
  const c = createCanvas(64, 64); const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, 64, 64);
  const pick = await pickModel();
  const res = await askJsonRaw([{ text: 'Return ONLY this JSON: {"ok": true}' }, { inline_data: { mime_type: "image/jpeg", data: c.toBuffer("image/jpeg", 80).toString("base64") } }], z.object({ ok: z.boolean() }));
  return { configured: configuredModel(), used: res.model, suggested: pick.model, available: pick.available, ok: res.value.ok, tokens: res.usage };
}

// ─────────────── Question paper ───────────────

type QPart = { number: string; text: string; marks: number | null };
// Gemini's JSON is read leniently: null text (a "Question 1" heading has no text of its own) becomes "",
// numbers written as text ("10", "10 marks") become numbers, and a number like 1 becomes "1".
const txt = (max: number) => z.preprocess((v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)), z.string().transform((s) => s.trim().slice(0, max)));
const qLabel = z.preprocess((v) => (v == null ? "" : String(v)), z.string().transform((s) => s.trim().slice(0, 12)));
const optTxt = (max: number) => z.preprocess((v) => (v == null || v === "" ? null : String(v)), z.string().transform((s) => s.trim().slice(0, max)).nullable()).optional();
const marksNum = (max: number) => z.preprocess((v) => {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v;
  const t = String(v).replace(/[Ss](?=\s*[x×*])/g, "5");
  const eq = t.match(/=\s*(\d+(?:\.\d+)?)/); if (eq) return Number(eq[1]);                       // "5 × 2 = 10" → 10
  const mul = t.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/); if (mul) return Number(mul[1]) * Number(mul[2]); // "5 × 2" → 10
  const nums = t.match(/\d+(?:\.\d+)?/g) ?? [];
  if (nums.length > 1 && /\+/.test(t)) return nums.reduce((a, n) => a + Number(n), 0);             // "2 + 3" → 5
  return nums.length ? Number(nums[0]) : null;
}, z.number().min(0).max(max).nullable());
const PartSchema = z.object({ number: qLabel, text: txt(1500), marks: marksNum(500) });
const QItem = z.object({
  number: qLabel, text: txt(1500), marks: marksNum(500),
  marksPrinted: optTxt(60),
  section: optTxt(40),
  parts: z.preprocess((v) => (v == null ? [] : v), z.array(PartSchema).max(20)).optional(),
  partsChoice: z.preprocess((v) => (v && typeof v === "object" ? v : null), z.object({ attempt: z.coerce.number().int().min(1).max(19) }).nullable()).optional(),
});
const PaperSchema = z.object({
  examination: optTxt(200), subject: optTxt(200), subjectCode: optTxt(40),
  maxMarks: marksNum(1000).optional(),
  instructions: z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => x != null && String(x).trim()).map(String) : []), z.array(z.string().transform((x) => x.slice(0, 500))).max(30)),
  questions: z.preprocess((v) => (Array.isArray(v) ? v.filter((q) => q && typeof q === "object") : v), z.array(QItem).max(80)),
  choices: z.preprocess((v) => (v == null ? [] : v), z.array(z.object({ questions: z.array(z.coerce.string()).min(2).max(20), attempt: z.coerce.number().int().min(1).max(19), rule: optTxt(200) })).max(20)),
  uncertain: z.preprocess((v) => (Array.isArray(v) ? v.filter((x) => x != null).map(String) : []), z.array(z.string().transform((x) => x.slice(0, 200))).max(30)),
});
const PAPER_PROMPT = `You are an experienced examiner who reads university question papers. Read this QUESTION PAPER to build its marking scheme.
Use the page images first; the OCR text below may contain mistakes. Return ONLY JSON in this shape:
{"examination": string|null, "subject": string|null, "subjectCode": string|null, "maxMarks": number|null,
 "instructions": [string],
 "questions": [{"number": "Q1", "text": "...", "marks": number|null, "marksPrinted": "[10 marks]"|null, "section": "A"|null,
                "parts": [{"number": "(a)", "text": "...", "marks": number|null}],
                "partsChoice": {"attempt": 1}|null}],
 "choices": [{"questions": ["Q4","Q5"], "attempt": 1, "rule": "Q4 OR Q5"}],
 "uncertain": [string]}

HOW TO READ IT
1. Instructions are NEVER questions: "Attempt any TWO", "All questions carry equal marks", "Figures in the right margin indicate marks",
   "Use of calculator is allowed", time / date / paper code lines, "Write roll number…". Put them in "instructions".
2. Questions: number them exactly as printed (Q1, Q2 … or 1, 2 …). Sub-questions (a), (b), (i), (ii) go in "parts" of their question.
   Section headings ("Section A", "Part B", "खण्ड अ") are not questions; put the section letter on each question in it.
3. Marks — read them for EVERY question and part. They are printed in many ways:
   "[10]", "(10)", "10 marks", "10M", "[10 marks]", a number alone in the right margin, "5 × 2 = 10" (= 10 for the question, 2 for each of its 5 parts),
   "2 + 3" (parts worth 2 and 3), "(5+5)". Put the exact printed text in "marksPrinted".
   If the instructions state the marks ("Each question carries 10 marks", "both subparts carry 5 marks each", "All questions carry equal marks" with a stated total),
   apply them to every matching question or part.
   When only the parts have marks, the question's marks = the sum of its parts. When only the question has marks and the paper says the parts are equal, split equally.
   If marks are genuinely not printed or stated anywhere, use null and list that question in "uncertain". NEVER guess a number.
4. Choices (very important — they change the maximum a student can score):
   • "OR" / "अथवा" between two whole questions → one entry in "choices" with attempt 1 (e.g. ["Q5","Q6"]).
   • "Attempt any N questions" / "Answer any N out of M" for a set of questions → one entry with those questions and attempt N.
     If it applies to the whole paper or a section, list every question it covers.
   • "Answer either A or B", or "OR" between parts INSIDE one question → set that question's "partsChoice": {"attempt": number of parts to answer}.
   • "Attempt all questions" / no choice → no entry.
5. "maxMarks" = the "Maximum Marks" / "Max. Marks" / "Total Marks" printed on the paper (not your own sum).
6. Check yourself before answering: the marks a student can actually score (taking the choices into account) must equal "maxMarks".
   If they do not, re-read the marks and choices; if it still does not match, keep what is printed and explain in "uncertain".`;

const keyOf = (n: string) => n.replace(/[\s.]+/g, "").replace(/^(Q|QUESTION|QUES|QNO|प्रश्न)/i, "").toUpperCase();
const label = (n: string) => /^\d/.test(n.trim()) ? `Q${n.trim().replace(/\.$/, "")}` : n.trim();

export function toDraft(res: z.infer<typeof PaperSchema>): DraftScheme {
  const questions: DraftQuestion[] = [];
  const groupOf = new Map<string, { id: string; n: number }>();
  res.choices.forEach((c, i) => c.questions.forEach((q) => groupOf.set(keyOf(q), { id: `C${i + 1}`, n: c.attempt })));
    for (const q of res.questions) {
    const g = groupOf.get(keyOf(q.number));
    const parts = q.parts ?? [];
    const num = label(q.number);
    const partNo = (p: QPart) => `${num}${p.number.trim().startsWith("(") ? p.number.trim() : `(${p.number.trim().replace(/[.)]$/, "")})`}`;
    // "(a) OR (b)" inside one question: the parts become alternatives of that question (only the better one counts),
    // and the question itself stays where it is — e.g. still one of the "attempt any TWO" questions.
    const alt = q.partsChoice && parts.length >= 2 ? Math.min(q.partsChoice.attempt, parts.length - 1) : null;
    const sum = alt ? attainableTotal(parts.map((p, k) => ({ id: String(k), maxMarks: p.marks ?? 0, choiceGroup: "A", choiceCount: alt }))) : parts.reduce((s, p) => s + (p.marks ?? 0), 0);
    let marks = q.marks ?? (parts.length && parts.every((p) => p.marks != null) ? sum : null);
    // Parts without marks under a question with marks that the paper splits equally are filled by the model; if only some parts are missing, leave them for review.
    if (marks == null && parts.length && parts.every((p) => p.marks != null)) marks = sum;
    const key = `q${questions.length}`;
    questions.push({ key, number: num, text: q.text.trim(), maxMarks: marks, section: q.section ?? null, parentKey: null, choiceGroup: g?.id ?? null, choiceCount: g?.n ?? null });
    for (const p of parts) questions.push({ key: `${key}p${p.number}`, number: partNo(p), text: p.text.trim(), maxMarks: p.marks ?? (alt ? marks : null), section: q.section ?? null, parentKey: key, choiceGroup: alt ? `${num}-OR` : null, choiceCount: alt });
  }
  const warnings: string[] = [];
  for (const q of questions) if (q.maxMarks == null) warnings.push(`${q.number} was detected, but its maximum marks could not be determined.`);
  for (const q of questions.filter((x) => !x.parentKey && x.maxMarks != null)) {
    const ps = questions.filter((x) => x.parentKey === q.key);
    if (ps.length && ps.every((p) => p.maxMarks != null)) { const s = attainableTotal(ps.map((p) => ({ id: p.key, maxMarks: p.maxMarks ?? 0, choiceGroup: p.choiceGroup, choiceCount: p.choiceCount }))); if (Math.abs(s - (q.maxMarks ?? 0)) > 1e-9) warnings.push(`${q.number}: its parts add up to ${s}, but the question is worth ${q.maxMarks}.`); }
  }
  const computedTotal = attainableTotal(questions.filter((q) => !q.parentKey).map((q) => ({ id: q.key, maxMarks: q.maxMarks ?? 0, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })));
  const maxMarks = res.maxMarks ?? undefined;
  if (maxMarks != null && Math.abs(maxMarks - computedTotal) > 1e-9) warnings.push(`The questions a student can attempt add up to ${computedTotal}, but the paper says Maximum Marks ${maxMarks}. Check the marks and choices.`);
  for (const u of res.uncertain) warnings.push(`Gemini was unsure: ${u}`);
  if (!questions.length) warnings.push("No questions were recognised. Add them by hand.");
  return { examination: res.examination ?? undefined, subject: res.subject ?? undefined, subjectCode: res.subjectCode ?? undefined, maxMarks, instructions: res.instructions, questions, warnings, computedTotal };
}

export async function geminiReadPaper(pages: Buffer[], ocrText: string, ctx: Omit<AiCtx, "kind">, ocrDraft?: DraftScheme): Promise<DraftScheme> {
  const imgs = await Promise.all(pages.slice(0, 8).map((p) => toJpegB64(p)));
  const parts: Part[] = [{ text: PAPER_PROMPT }, ...imgs.map((data) => ({ inline_data: { mime_type: "image/jpeg", data } })), { text: `OCR text:\n${ocrText.slice(0, 20000)}` }];
  const c = { ...ctx, kind: "QUESTION_PAPER" as const };
  let res = await askJson(parts, PaperSchema, c, imgs.length);
  let draft = toDraft(res);
  // Self-check: if the marks do not add up (or some are missing), show Gemini the exact problem once and let it re-read.
  const bad = () => draft.questions.some((q) => q.maxMarks == null) || (draft.maxMarks != null && Math.abs(draft.maxMarks - (draft.computedTotal ?? 0)) > 1e-9);
  if (bad()) {
    const problems = draft.warnings.filter((w) => !w.startsWith("Gemini was unsure")).join("\n");
    try {
      const again = await askJson([...parts, { text: `Your first reading was:\n${JSON.stringify(res).slice(0, 12000)}\n\nIt has these problems:\n${problems}\n\nLook at the page images again, especially the marks printed next to each question and part, the instructions about marks, and every "OR" / "attempt any" rule. Return the corrected JSON in the same shape. Still never guess marks that are not printed.` }], PaperSchema, c, imgs.length);
      const d2 = toDraft(again);
      const score = (d: DraftScheme) => d.questions.filter((q) => q.maxMarks == null).length * 2 + (d.maxMarks != null && Math.abs(d.maxMarks - (d.computedTotal ?? 0)) > 1e-9 ? 3 : 0);
      if (score(d2) < score(draft)) { res = again; draft = d2; }
    } catch { /* keep the first reading */ }
  }
  // Fill marks Gemini left empty from the OCR rules when they found the same question with marks.
  if (ocrDraft) {
    const ocrBy = new Map(ocrDraft.questions.map((q) => [keyOf(q.number), q]));
    let filled = false;
    for (const q of draft.questions) if (q.maxMarks == null) { const o = ocrBy.get(keyOf(q.number)); if (o?.maxMarks != null) { q.maxMarks = o.maxMarks; filled = true; } }
    if (filled) {
      draft.computedTotal = attainableTotal(draft.questions.filter((q) => !q.parentKey).map((q) => ({ id: q.key, maxMarks: q.maxMarks ?? 0, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })));
      draft.warnings = draft.warnings.filter((w) => !/maximum marks could not be determined|Maximum Marks \d/.test(w));
      for (const q of draft.questions) if (q.maxMarks == null) draft.warnings.push(`${q.number} was detected, but its maximum marks could not be determined.`);
      if (draft.maxMarks != null && Math.abs(draft.maxMarks - draft.computedTotal) > 1e-9) draft.warnings.push(`The questions a student can attempt add up to ${draft.computedTotal}, but the paper says Maximum Marks ${draft.maxMarks}. Check the marks and choices.`);
    }
  }
  return draft;
}

// ─────────────── Answer-sheet covers ───────────────

const CoverSchema = z.object({
  isCover: z.preprocess((v) => v === true || v === "true", z.boolean()),
  name: optTxt(120), rollNo: optTxt(40), enrollmentNo: optTxt(40), copyNo: optTxt(40), subjectCode: optTxt(40),
});
export type AiCover = z.infer<typeof CoverSchema>;

const COVER_PROMPT = `This is one scanned page from a university exam answer booklet. Return ONLY JSON:
{"isCover": boolean,            // true only if this page identifies the STUDENT (front page with student name / roll number / enrollment number). Answer pages with a printed header like "ANSWER BOOKLET · Copy No · Page 2 of 3" are NOT covers.
 "name": string|null, "rollNo": string|null, "enrollmentNo": string|null, "copyNo": string|null, "subjectCode": string|null}
Read the HANDWRITTEN values written against the printed labels (Student Name, Roll No./Roll Number, Enrollment No., Copy No./Answer Booklet No., Subject Code). Copy them exactly as written, without spaces between boxed characters. Students sometimes write a value in the wrong box (e.g. their name in "Roll No. (in words)"): a human name is the name, never a roll number; a class such as "M.Sc. I Year" is not a name. Empty OMR bubbles are not a roll number. Use null when a value is blank or unreadable. Never guess.`;

const COVER_PROMPT_CROP = COVER_PROMPT.replace("This is one scanned page", "This is the student-details block cropped from one scanned page");

export async function geminiReadCover(png: Buffer, ctx: Omit<AiCtx, "kind">, lines?: Parameters<typeof idRegion>[0]): Promise<AiCover> {
  // GEMINI_COVER_CROP=0 sends whole pages (only to compare token use before/after).
  const region = process.env.GEMINI_COVER_CROP === "0" ? undefined : idRegion(lines);
  // 1280 px across the block = the same pixel density the whole page had before (1273 px wide), so no loss in detail.
  const img = region ? await toJpegB64(png, region, 1280) : await toJpegB64(png, undefined, 1800);
  return askJson([{ text: region ? COVER_PROMPT_CROP : COVER_PROMPT }, { inline_data: { mime_type: "image/jpeg", data: img } }], CoverSchema, { ...ctx, kind: "COVER" }, 1);
}
