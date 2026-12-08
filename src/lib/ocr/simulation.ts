import type { OcrProvider, OcrInput, OcrPage, OcrWord } from "./types";
import { wordsToLines } from "./types";

/**
 * OCR SIMULATION MODE — for demonstrations without Google Cloud credentials.
 * Nothing is sent to any OCR service. Text is taken from the PDF's own text layer (the synthetic demo
 * answer sheets carry one). Text set in a serif face on the demo sheets stands for handwriting and gets a
 * lower confidence; scanned images without a text layer are reported as unreadable, so every
 * such copy goes to manual verification. Results are always labelled "simulated" in the interface.
 */
export const simulationProvider: OcrProvider = {
  name: "Simulation",
  simulated: true,
  async recognize(pages: OcrInput[]): Promise<OcrPage[]> {
    return pages.map((p) => {
      const words: OcrWord[] = [];
      for (const t of p.textLayer ?? []) {
        const handwritten = /serif/i.test(t.font) && !/sans/i.test(t.font);
        const parts = t.str.split(/\s+/).filter(Boolean);
        const total = t.str.length || 1;
        let offset = 0;
        for (const part of parts) {
          const i = t.str.indexOf(part, offset);
          offset = i + part.length;
          words.push({ text: part, conf: handwritten ? 0.78 : 0.97, x: t.x + (t.w * i) / total, y: t.y, w: (t.w * part.length) / total, h: t.h });
        }
      }
      const lines = wordsToLines(words);
      return { text: lines.map((l) => l.text).join("\n"), lines, confidence: words.length ? words.reduce((s, w) => s + w.conf, 0) / words.length : 0 };
    });
  },
};
