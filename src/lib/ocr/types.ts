export type Box = { x: number; y: number; w: number; h: number };
export type OcrWord = Box & { text: string; conf: number };
export type OcrLine = Box & { text: string; conf: number; words: OcrWord[] };
export type OcrPage = { text: string; lines: OcrLine[]; confidence: number; language?: string };
/** A page to read: its image, plus (for simulation mode only) the PDF's own text layer. */
export type OcrInput = { png: Buffer; textLayer?: { str: string; x: number; y: number; w: number; h: number; font: string }[] };

export interface OcrProvider {
  name: string;
  /** true for the labelled demonstration mode: no page is sent to any OCR service */
  simulated: boolean;
  /** true for a provider that costs nothing per page (offline Tesseract): no budget check, not counted as billed */
  free?: boolean;
  /** `kind` lets an engine prepare the page for what it is (e.g. remove table lines on registers). */
  recognize(pages: OcrInput[], opts?: { kind?: string }): Promise<OcrPage[]>;
}

/** Groups words into lines by vertical position (top-left origin, normalised boxes). */
export function wordsToLines(words: OcrWord[]): OcrLine[] {
  const sorted = [...words].sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2) || a.x - b.x);
  const lines: OcrWord[][] = [];
  for (const w of sorted) {
    const cy = w.y + w.h / 2;
    const line = lines.find((l) => Math.abs(l[0].y + l[0].h / 2 - cy) < Math.max(0.008, l[0].h * 0.6));
    if (line) line.push(w); else lines.push([w]);
  }
  return lines.map((ws) => {
    ws.sort((a, b) => a.x - b.x);
    const x = Math.min(...ws.map((w) => w.x)), y = Math.min(...ws.map((w) => w.y));
    return { text: ws.map((w) => w.text).join(" "), conf: ws.reduce((s, w) => s + w.conf, 0) / ws.length, words: ws, x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y };
  });
}

/**
 * Two pages photographed side by side (an open question paper): finds the empty gutter between the columns and
 * returns the lines of the left column first, then the right one. A single-column page is returned as usual.
 */
export function wordsToColumnLines(words: OcrWord[]): OcrLine[] {
  if (words.length < 40) return wordsToLines(words);
  let best: { x: number; cross: number } | null = null;
  for (let x = 0.3; x <= 0.7; x += 0.01) {
    const cross = words.filter((w) => w.x < x && w.x + w.w > x).length;
    const left = words.filter((w) => w.x + w.w <= x).length, right = words.filter((w) => w.x >= x).length;
    if (left < words.length * 0.2 || right < words.length * 0.2) continue;
    if (!best || cross < best.cross) best = { x, cross };
  }
  if (!best || best.cross > words.length * 0.02) return wordsToLines(words);
  const g = best.x;
  return [...wordsToLines(words.filter((w) => w.x + w.w / 2 < g)), ...wordsToLines(words.filter((w) => w.x + w.w / 2 >= g))];
}
