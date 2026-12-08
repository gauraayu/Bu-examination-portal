import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { OcrInput, OcrPage, OcrProvider, OcrWord } from "./types";
import { wordsToColumnLines, wordsToLines } from "./types";

/**
 * Free, offline OCR with Tesseract (OCR_PROVIDER=tesseract). Needs the `tesseract` program installed
 * (Windows: the UB Mannheim installer; Linux: apt install tesseract-ocr). Much weaker than Google Vision on
 * handwriting — useful for trying the portal without a Google key, or as a fallback. Nothing leaves the server.
 */
const run = (file: string, args: string[]) => new Promise<string>((res, rej) => execFile(process.env.TESSERACT_PATH || "tesseract", args, { maxBuffer: 32 * 1024 * 1024, timeout: 120_000 }, (e, out) => (e ? rej(e) : res(out))));

/**
 * Removes long ruled lines (table borders, underlines, boxes) before Tesseract reads the page: Tesseract treats
 * them as text and then loses whole table rows. Long dark runs (over 12% of the width / 4% of the height) are
 * painted white; letters are far shorter and stay. Google Vision does not need this.
 */
export async function removeRuledLines(png: Buffer): Promise<Buffer> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, c.width, c.height);
  const W = c.width, H = c.height, px = d.data;
  const dark = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) dark[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2] < 140 ? 1 : 0;
  const clear = (i: number) => { px[i * 4] = px[i * 4 + 1] = px[i * 4 + 2] = 255; };
  const minH = W * 0.12, minV = H * 0.04;
  for (let y = 0; y < H; y++) for (let x = 0; x < W;) {
    if (!dark[y * W + x]) { x++; continue; }
    const s = x; while (x < W && dark[y * W + x]) x++;
    if (x - s > minH) for (let k = s; k < x; k++) clear(y * W + k);
  }
  for (let x = 0; x < W; x++) for (let y = 0; y < H;) {
    if (!dark[y * W + x]) { y++; continue; }
    const s = y; while (y < H && dark[y * W + x]) y++;
    if (y - s > minV) for (let k = s; k < y; k++) clear(k * W + x);
  }
  ctx.putImageData(d, 0, 0);
  return c.toBuffer("image/png");
}

/** Turns an image clockwise by 90, 180 or 270 degrees. */
export async function rotatePng(png: Buffer, deg: number): Promise<Buffer> {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const side = deg === 90 || deg === 270;
  const c = createCanvas(side ? img.height : img.width, side ? img.width : img.height);
  const ctx = c.getContext("2d");
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  return c.toBuffer("image/png");
}

export async function tesseractAvailable() {
  try { await run("", ["--version"]); return true; } catch { return false; }
}

export const tesseractProvider: OcrProvider = {
  name: "Tesseract (offline)",
  simulated: false,
  free: true,
  async recognize(pages: OcrInput[], opts?: { kind?: string }): Promise<OcrPage[]> {
    const dir = await mkdtemp(path.join(tmpdir(), "bu-ocr-"));
    try {
      const out: OcrPage[] = [];
      for (const [i, p] of pages.entries()) {
        const img = path.join(dir, `p${i}.png`);
        // Table lines are removed only on attendance sheets / registers: on covers they would also cut boxed digits.
        await writeFile(img, opts?.kind === "MAPPING_SHEET" && process.env.TESSERACT_KEEP_LINES !== "1" ? await removeRuledLines(p.png) : p.png);
        // Question papers are often photographed sideways or upside down: turn them upright first (Tesseract's own
        // orientation check). Google Vision does this by itself. If the check is not available, the page is read as it is.
        if (opts?.kind === "QUESTION_PAPER") {
          try {
            const osd = await run(img, [img, "stdout", "--psm", "0"]);
            const rot = Number(/Rotate:\s*(\d+)/.exec(osd)?.[1] ?? 0), conf = Number(/Orientation confidence:\s*([\d.]+)/.exec(osd)?.[1] ?? 0);
            if ([90, 180, 270].includes(rot) && conf >= 1.5) await writeFile(img, await rotatePng(p.png, rot));
          } catch { /* orientation data (osd) not installed — read as it is */ }
        }
        let tsv: string;
        try { tsv = await run(img, [img, "stdout", "--psm", "3", "-l", process.env.TESSERACT_LANG || "eng", "tsv"]); }
        catch (e) { throw new Error(`Tesseract could not read a page (${(e as Error).message.slice(0, 120)}). Is tesseract installed and on PATH (or TESSERACT_PATH set)?`); }
        const rows = tsv.trim().split("\n").slice(1).map((l) => l.split("\t"));
        const W = Number(rows[0]?.[8]) || 1, H = Number(rows[0]?.[9]) || 1;
        const words: OcrWord[] = [];
        for (const r of rows) {
          if (r[0] !== "5" || !r[11]?.trim()) continue;
          // Split punctuation off like Google does ("AB—10481" → "AB", "—", "10481"), so the same rules apply.
          const parts = r[11].match(/[A-Za-z0-9ऀ-ॿ]+|[^A-Za-z0-9ऀ-ॿ\s]/g) ?? [];
          const x = +r[6], y = +r[7], w = +r[8], h = +r[9], total = parts.join("").length || 1;
          let off = 0;
          for (const t of parts) { words.push({ text: t, conf: Math.max(0, +r[10]) / 100, x: (x + (w * off) / total) / W, y: y / H, w: (w * t.length) / total / W, h: h / H }); off += t.length; }
        }
        const lines = opts?.kind === "QUESTION_PAPER" ? wordsToColumnLines(words) : wordsToLines(words);
        // Question papers: the text follows Tesseract's own reading order (blocks → lines) with the words as read,
        // so two-column pages, wrapped lines and "M. Sc." / "EB-182" stay intact for the paper parser.
        let text = lines.map((l) => l.text).join("\n");
        if (opts?.kind === "QUESTION_PAPER") {
          const byLine = new Map<string, string[]>();
          for (const r of rows) if (r[0] === "5" && r[11]?.trim()) { const k = `${r[2]}.${r[3]}.${r[4]}`; byLine.set(k, [...(byLine.get(k) ?? []), r[11].trim()]); }
          text = [...byLine.values()].map((w) => w.join(" ")).join("\n");
        }
        out.push({ text, lines, confidence: words.length ? words.reduce((s, w) => s + w.conf, 0) / words.length : 0 });
      }
      return out;
    } finally { await rm(dir, { recursive: true, force: true }); }
  },
};
