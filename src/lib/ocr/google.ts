import "server-only";
import { readFileSync } from "node:fs";
import { SignJWT, importPKCS8 } from "jose";
import type { OcrProvider, OcrInput, OcrPage, OcrWord } from "./types";
import { wordsToLines } from "./types";

/**
 * Google Cloud Vision — DOCUMENT_TEXT_DETECTION (printed and handwritten text, English + Hindi).
 * Credentials (server-side only, never sent to the browser), one of:
 *   GOOGLE_VISION_API_KEY                — an API key restricted to the Vision API
 *   GOOGLE_SERVICE_ACCOUNT_JSON          — the service-account JSON (single line)
 *   GOOGLE_APPLICATION_CREDENTIALS       — path to the service-account JSON file
 */
const ENDPOINT = process.env.GOOGLE_VISION_ENDPOINT || "https://vision.googleapis.com/v1/images:annotate";
// Google's limits per images:annotate call: at most 16 images and a 10 MB JSON body (base64 adds ~37%).
// We stay well under: pages are sent as grayscale JPEG and grouped so one call carries at most ~7 MB.
const MAX_IMAGES = 16;
const MAX_BODY_BYTES = 7 * 1024 * 1024;
const MAX_SIDE = 2400;

/** A scanned page as a compact JPEG (OCR quality is unaffected; PNG scans are often 3–5× larger). */
async function toJpeg(png: Buffer): Promise<Buffer> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const w = Math.round(img.width * k), h = Math.round(img.height * k);
  const c = createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return c.toBuffer("image/jpeg", 85);
}
let token: { value: string; exp: number } | null = null;

function serviceAccount(): { client_email: string; private_key: string } | null {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) return JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) return JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, "utf8"));
  return null;
}

async function accessToken(): Promise<string> {
  if (token && token.exp > Date.now() + 60_000) return token.value;
  const sa = serviceAccount()!;
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: "https://www.googleapis.com/auth/cloud-vision" })
    .setProtectedHeader({ alg: "RS256" }).setIssuer(sa.client_email).setAudience("https://oauth2.googleapis.com/token")
    .setIssuedAt(now).setExpirationTime(now + 3600).sign(await importPKCS8(sa.private_key, "RS256"));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
  if (!r.ok) throw new Error(`Google sign-in failed (${r.status}). Check the service-account credentials.`);
  const j = (await r.json()) as { access_token: string; expires_in: number };
  token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return token.value;
}

export const googleConfigured = () => !!(process.env.GOOGLE_VISION_API_KEY || process.env.GOOGLE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_APPLICATION_CREDENTIALS);

type V = { x?: number; y?: number };
type GWord = { confidence?: number; boundingBox?: { vertices?: V[] }; symbols?: { text: string; property?: { detectedBreak?: unknown } }[] };
type GResp = { fullTextAnnotation?: { text?: string; pages?: { width: number; height: number; confidence?: number; property?: { detectedLanguages?: { languageCode: string }[] }; blocks?: { paragraphs?: { words?: GWord[] }[] }[] }[] }; error?: { message: string } };

function parse(resp: GResp): OcrPage {
  const page = resp.fullTextAnnotation?.pages?.[0];
  if (!page) return { text: "", lines: [], confidence: 0 };
  const words: OcrWord[] = [];
  for (const b of page.blocks ?? []) for (const p of b.paragraphs ?? []) for (const w of p.words ?? []) {
    const vs = w.boundingBox?.vertices ?? [];
    const xs = vs.map((v) => v.x ?? 0), ys = vs.map((v) => v.y ?? 0);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    words.push({ text: (w.symbols ?? []).map((s) => s.text).join(""), conf: w.confidence ?? 0.5, x: x0 / page.width, y: y0 / page.height, w: (Math.max(...xs) - x0) / page.width, h: (Math.max(...ys) - y0) / page.height });
  }
  const lines = wordsToLines(words);
  return { text: resp.fullTextAnnotation?.text ?? lines.map((l) => l.text).join("\n"), lines, confidence: page.confidence ?? (words.length ? words.reduce((s, w) => s + w.conf, 0) / words.length : 0), language: page.property?.detectedLanguages?.[0]?.languageCode };
}

export const googleProvider: OcrProvider = {
  name: "Google Cloud Vision",
  simulated: false,
  async recognize(pages: OcrInput[]): Promise<OcrPage[]> {
    // Encode once, then group into calls that respect Google's 16-image / 10 MB limits.
    const encoded = await Promise.all(pages.map(async (p) => (await toJpeg(p.png)).toString("base64")));
    const groups: string[][] = [];
    let cur: string[] = [], size = 0;
    for (const b64 of encoded) {
      if (b64.length > MAX_BODY_BYTES) throw new Error("A scanned page is too large to read (over 7 MB even as JPEG). Re-scan it at 150–300 DPI.");
      if (cur.length && (cur.length >= MAX_IMAGES || size + b64.length > MAX_BODY_BYTES)) { groups.push(cur); cur = []; size = 0; }
      cur.push(b64); size += b64.length;
    }
    if (cur.length) groups.push(cur);

    const out: OcrPage[] = [];
    for (const g of groups) {
      const body = { requests: g.map((content) => ({ image: { content }, features: [{ type: "DOCUMENT_TEXT_DETECTION" }], imageContext: { languageHints: ["en", "hi"] } })) };
      const key = process.env.GOOGLE_VISION_API_KEY;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      // The key goes in a header, never in the URL, so it cannot end up in proxy or server logs.
      if (key) headers["x-goog-api-key"] = key; else headers.Authorization = `Bearer ${await accessToken()}`;
      let r: Response;
      try {
        r = await fetch(ENDPOINT, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });
      } catch (e) {
        throw new Error(`Google OCR could not be reached (${(e as Error).message}). Check the server's internet connection.`);
      }
      if (!r.ok) {
        const text = (await r.text()).slice(0, 300);
        const hint = r.status === 400 && /API key not valid/i.test(text) ? " — the GOOGLE_VISION_API_KEY in .env is not valid."
          : r.status === 403 ? " — enable the Cloud Vision API and billing for this Google Cloud project, and check the key's API restrictions."
          : r.status === 429 ? " — Google's rate limit was reached; the portal will retry." : "";
        throw new Error(`Google OCR request failed (${r.status})${hint} ${text}`);
      }
      const j = (await r.json()) as { responses?: GResp[] };
      const responses = j.responses ?? [];
      if (responses.length !== g.length) throw new Error(`Google OCR returned ${responses.length} results for ${g.length} pages.`);
      for (const resp of responses) {
        if (resp.error) throw new Error(`Google OCR could not read a page: ${resp.error.message}`);
        out.push(parse(resp));
      }
    }
    return out;
  },
};
