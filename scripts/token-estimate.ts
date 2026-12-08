/**
 * Estimates the Gemini image cost of reading answer-sheet covers: whole page (before) vs the cropped
 * student-details block (after). Uses the configured OCR to find the block, exactly like the portal.
 *   npm run gemini:estimate -- answers.pdf
 * Token rule used for the estimate (Gemini image tiling): an image up to 384×384 px = 258 tokens; larger
 * images are cut into 768×768 tiles of 258 tokens each. Newer models may charge a fixed amount per image —
 * then the saving is in pixels sent (shown too), and `npm run ocr:test -- --gemini` gives the real figures.
 */
import { readFile } from "node:fs/promises";
import { pdfPageCount, renderPdfPages } from "../src/lib/pdf/render";
import { ocrPages } from "../src/lib/ocr";
import { analysePage } from "../src/lib/cover";
import { idRegion } from "../src/lib/ai/gemini";

const tokens = (w: number, h: number) => (w <= 384 && h <= 384 ? 258 : Math.ceil(w / 768) * Math.ceil(h / 768) * 258);
const fit = (w: number, h: number, max: number) => { const k = Math.min(1, max / Math.max(w, h)); return [Math.round(w * k), Math.round(h * k)] as const; };

async function main() {
  for (const file of process.argv.slice(2)) {
    const data = await readFile(file);
    const pages = await renderPdfPages(data, 1, await pdfPageCount(data), 200);
    const o = await ocrPages(pages.map((p) => ({ png: p.png, textLayer: p.text })), { kind: "ANSWER_SHEET" });
    let before = 0, after = 0, n = 0, cropped = 0, pxB = 0, pxA = 0;
    console.log(`\n${file}: ${pages.length} pages`);
    o.pages.forEach((pg, i) => {
      const a = analysePage(pg);
      if (!a.isCover && !a.possibleCover) return;
      n++;
      const { width: W, height: H } = pages[i];
      const [bw, bh] = fit(W, H, 1800); // old: whole page, longest side 1800 px
      const r = idRegion(pg.lines);
      const [aw, ah] = r ? fit(W * r.w, H * r.h, 1280) : fit(W, H, 1800);
      if (r) cropped++;
      before += tokens(bw, bh); after += tokens(aw, ah); pxB += bw * bh; pxA += aw * ah;
      console.log(`  page ${i + 1}: before ${bw}×${bh} px ≈ ${tokens(bw, bh)} tokens → after ${aw}×${ah} px ≈ ${tokens(aw, ah)} tokens${r ? ` (details block y ${(r.y * 100).toFixed(0)}–${((r.y + r.h) * 100).toFixed(0)}%)` : " (labels not found: whole page)"}`);
    });
    if (n) console.log(`  covers ${n} (cropped ${cropped}) · image tokens ${before} → ${after} (−${Math.round((1 - after / before) * 100)}%) · pixels −${Math.round((1 - pxA / pxB) * 100)}%`);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
