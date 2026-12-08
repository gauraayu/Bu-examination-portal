import "server-only";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ocrPages, type OcrContext } from "./index";

/**
 * Reads the digits printed or written in one small region of a page (a booklet number, a boxed code) — a second,
 * focused reading used only when the full-page reading of that field is missing or has the wrong length.
 * The region is cut out and enlarged; the offline engine is limited to digits, Google Vision reads the crop as a page.
 */
export async function readDigitsInRegion(png: Buffer, r: { x: number; y: number; w: number; h: number }, ctx: OcrContext): Promise<string | null> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const sx = Math.max(0, Math.round(r.x * img.width)), sy = Math.max(0, Math.round(r.y * img.height));
  const sw = Math.min(img.width - sx, Math.round(r.w * img.width)), sh = Math.min(img.height - sy, Math.round(r.h * img.height));
  if (sw < 10 || sh < 10) return null;
  const k = 2;
  const c = createCanvas(sw * k, sh * k); const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, sx, sy, sw, sh, 0, 0, sw * k, sh * k);
  const crop = c.toBuffer("image/png");
  if (process.env.OCR_PROVIDER === "tesseract") {
    const dir = await mkdtemp(path.join(tmpdir(), "bu-dig-"));
    try {
      const f = path.join(dir, "c.png"); await writeFile(f, crop);
      const out = await new Promise<string>((res) => execFile(process.env.TESSERACT_PATH || "tesseract", [f, "stdout", "--psm", "6", "-c", "tessedit_char_whitelist=0123456789"], { timeout: 30_000 }, (e, o) => res(e ? "" : o)));
      return longestDigits(out);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  try { const o = await ocrPages([{ png: crop }], ctx); return longestDigits(o.pages[0]?.text ?? ""); } catch { return null; }
}

const longestDigits = (t: string) => (t.match(/\d[\d ]{2,}\d/g) ?? []).map((x) => x.replace(/\s/g, "")).sort((a, b) => b.length - a.length)[0] ?? null;
