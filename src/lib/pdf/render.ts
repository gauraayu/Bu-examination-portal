import "server-only";
import path from "node:path";
import { existsSync } from "node:fs";

/**
 * Server-side page rendering with PDF.js + @napi-rs/canvas.
 * Used to turn scanned PDFs/TIFF/JPEG/PNG into page images (for OCR, thumbnails and redaction).
 */
/** PDF.js standard fonts (resolved from the project folder: bundlers rewrite require.resolve). */
const FONTS_DIR = [process.env.PDFJS_FONTS_DIR, path.join(process.cwd(), "node_modules", "pdfjs-dist", "standard_fonts")].filter((p): p is string => !!p).find((p) => existsSync(p));
type Canvas = import("@napi-rs/canvas").Canvas;

async function canvasLib() {
  const c = await import("@napi-rs/canvas");
  // PDF.js expects a global Path2D in Node.
  // Always use the canvas library's own Path2D (a different global Path2D breaks ctx.fill).
  (globalThis as unknown as { Path2D: unknown }).Path2D = c.Path2D;
  return c;
}

async function pdfjs() {
  await canvasLib();
  // Load the worker in-process ourselves: on Vercel/serverless the worker file pdf.js would import by
  // path is not always shipped, which fails with "Setting up fake worker failed".
  const g = globalThis as unknown as { pdfjsWorker?: unknown };
  // @ts-expect-error -- the worker module ships without type declarations
  if (!g.pdfjsWorker) g.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return lib;
}

/**
 * pdf.js needs a CanvasFactory class in Node. Its destroy() must only drop references: shrinking
 * or freeing the native canvas there causes a double free with @napi-rs/canvas.
 */
function makeCanvasFactory(make: (w: number, h: number) => Canvas) {
  return class SafeCanvasFactory {
    create(w: number, h: number) { const canvas = make(Math.max(1, Math.ceil(w)), Math.max(1, Math.ceil(h))); return { canvas, context: canvas.getContext("2d") }; }
    reset(cc: { canvas: Canvas }, w: number, h: number) { cc.canvas.width = Math.max(1, Math.ceil(w)); cc.canvas.height = Math.max(1, Math.ceil(h)); }
    destroy(cc: { canvas: unknown; context: unknown }) { cc.canvas = null; cc.context = null; }
  };
}

function docOptions(data: Uint8Array, createCanvas: (w: number, h: number) => Canvas) {
  return {
    data, disableFontFace: true, useSystemFonts: false, isEvalSupported: false,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false,
    CanvasFactory: makeCanvasFactory(createCanvas),
    ...(FONTS_DIR ? { standardFontDataUrl: FONTS_DIR + path.sep } : {}),
    verbosity: 0,
  };
}

export type TextItem = { str: string; x: number; y: number; w: number; h: number; font: string };
export type RenderedPage = { png: Buffer; width: number; height: number; text: TextItem[] };

/** Number of pages in a PDF. */
export async function pdfPageCount(data: Buffer): Promise<number> {
  const lib = await pdfjs();
  const c = await canvasLib();
  const doc = await lib.getDocument(docOptions(new Uint8Array(data), (w, h) => c.createCanvas(w, h)) as never).promise;
  const n = doc.numPages;
  await doc.destroy();
  return n;
}

/**
 * Renders pages [from, to] (1-based, inclusive) of a PDF to PNG at `dpi`, and returns the PDF text
 * layer of each page with positions normalised to 0..1 (top-left origin).
 */
export async function renderPdfPages(data: Buffer, from: number, to: number, dpi = 110, onPage?: (n: number) => void): Promise<RenderedPage[]> {
  const lib = await pdfjs();
  const c = await canvasLib();
  const doc = await lib.getDocument(docOptions(new Uint8Array(data), (w, h) => c.createCanvas(w, h)) as never).promise;
  const out: RenderedPage[] = [];
  try {
    for (let n = from; n <= Math.min(to, doc.numPages); n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: dpi / 72 });
      const canvas = c.createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx as never, viewport: vp } as never).promise;
      const tc = await page.getTextContent();
      const base = page.getViewport({ scale: 1 });
      const text: TextItem[] = [];
      for (const it of tc.items as { str: string; transform: number[]; width: number; height: number; fontName: string }[]) {
        if (!it.str?.trim()) continue;
        const [, , , , e, f] = it.transform;
        const h = it.height || Math.abs(it.transform[3]);
        text.push({ str: it.str, x: e / base.width, y: 1 - (f + h * 0.85) / base.height, w: it.width / base.width, h: (h * 1.15) / base.height, font: (tc.styles as Record<string, { fontFamily?: string }>)[it.fontName]?.fontFamily ?? it.fontName });
      }
      out.push({ png: canvas.toBuffer("image/png"), width: canvas.width, height: canvas.height, text });
      page.cleanup();
      onPage?.(n);
    }
  } finally {
    await doc.destroy();
  }
  return out;
}

/** Decodes TIFF (multi-page), JPEG or PNG into PNG page images. */
export async function imagePages(data: Buffer, mime: string): Promise<RenderedPage[]> {
  const c = await canvasLib();
  if (/tiff?/i.test(mime)) {
    const UTIF = await import("utif");
    const ifds = UTIF.decode(data);
    return ifds.map((ifd) => {
      UTIF.decodeImage(data, ifd);
      const rgba = UTIF.toRGBA8(ifd);
      const canvas = c.createCanvas(ifd.width as number, ifd.height as number);
      const ctx = canvas.getContext("2d");
      const img = ctx.createImageData(ifd.width as number, ifd.height as number);
      img.data.set(rgba);
      ctx.putImageData(img, 0, 0);
      return { png: canvas.toBuffer("image/png"), width: canvas.width, height: canvas.height, text: [] };
    });
  }
  const img = await c.loadImage(data);
  const canvas = c.createCanvas(img.width, img.height);
  canvas.getContext("2d").drawImage(img, 0, 0);
  return [{ png: canvas.toBuffer("image/png"), width: img.width, height: img.height, text: [] }];
}

/** Black boxes over regions (normalised 0..1) of a page image; returns new PNG. Used for permanent masking. */
export async function redactImage(png: Buffer, regions: { x: number; y: number; w: number; h: number }[]): Promise<{ png: Buffer; width: number; height: number }> {
  const c = await canvasLib();
  const img = await c.loadImage(png);
  const canvas = c.createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);
  ctx.fillStyle = "#000000";
  for (const r of regions) ctx.fillRect(Math.floor(r.x * img.width) - 2, Math.floor(r.y * img.height) - 2, Math.ceil(r.w * img.width) + 4, Math.ceil(r.h * img.height) + 4);
  return { png: canvas.toBuffer("image/png"), width: img.width, height: img.height };
}

/** Builds an image-only PDF (no text layer, no metadata) from page PNGs. */
export async function imagesToPdf(pages: { png: Buffer; width: number; height: number }[], title?: string): Promise<Buffer> {
  const { PDFDocument } = await import("pdf-lib");
  const c = await canvasLib();
  const doc = await PDFDocument.create();
  for (const p of pages) {
    // Re-encode as JPEG to keep scans compact.
    const img = await c.loadImage(p.png);
    const canvas = c.createCanvas(img.width, img.height);
    canvas.getContext("2d").drawImage(img, 0, 0);
    const jpg = await doc.embedJpg(canvas.toBuffer("image/jpeg", 82));
    const w = (p.width / 110) * 72, h = (p.height / 110) * 72;
    doc.addPage([w, h]).drawImage(jpg, { x: 0, y: 0, width: w, height: h });
  }
  doc.setTitle(title ?? "Answer sheet");
  doc.setProducer("Digital Copy Evaluation Portal");
  doc.setCreator("Digital Copy Evaluation Portal");
  doc.setAuthor("");
  doc.setSubject("");
  doc.setKeywords([]);
  return Buffer.from(await doc.save());
}