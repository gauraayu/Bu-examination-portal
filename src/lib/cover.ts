/**
 * Answer-sheet cover-page understanding: finds identifying fields (with confidence and position)
 * and scores how likely a page is the first page of a new answer sheet.
 * A page is a cover only with several cover-page signals together — never a student name alone.
 */
import type { Box, OcrLine, OcrPage, OcrWord } from "./ocr/types";
import { classifyPage, extractTemplateFields, findLooseName, plausibleField, type PageType } from "./doc-templates";

export type Field = { value: string; conf: number; box: Box };
export type CoverFields = Partial<Record<"name" | "rollNo" | "enrollmentNo" | "copyNo" | "subject" | "subjectCode" | "examination" | "examDate" | "session" | "college" | "collegeCode" | "course" | "branch" | "semester" | "class" | "paperTitle" | "mainBookNo" | "centreCode", Field>>;
export type CoverAnalysis = {
  score: number; isCover: boolean; possibleCover: boolean; signals: string[]; fields: CoverFields; identityBoxes: Box[]; pageLabel?: number;
  /** Page type and known template (code-only classification, see doc-templates.ts). */
  docType?: PageType; template?: string | null;
  /** A supplementary booklet: its own serial number and the main answer book it belongs to (kept apart). */
  supplementary?: { serial: string | null; mainBookNo: string | null };
  /** Values found in an unexpected box and moved to the right field (e.g. a name in "Roll No. (in words)"). */
  corrections?: { from: string; to: string; value: string; note: string }[];
};

const LABELS: { key: keyof CoverFields; re: RegExp; stop?: RegExp }[] = [
  { key: "rollNo", re: /(?:roll\s*\.?\s*no\.?|roll\s*number|rollno\.?|अनुक्रमांक|रोल\s*नं\.?)\s*[:：\-]*\s*/i },
  { key: "enrollmentNo", re: /(?:enrol?l?(?:ment)?\s*\.?\s*(?:no\.?|number)|नामांकन\s*(?:क्रमांक)?)\s*[:：\-]*\s*/i },
  { key: "copyNo", re: /(?:copy\s*no\.?|copy\s*number|(?:answer|ans\.?)\s*book(?:let)?\s*no\.?|booklet\s*no\.?|उत्तर\s*पुस्तिका\s*क्रमांक)\s*[:：\-]*\s*/i },
  { key: "name", re: /(?:name\s*of\s*(?:the\s*)?(?:student|candidate)|student'?s?\s*name|candidate'?s?\s*name|परीक्षार्थी\s*का\s*नाम)\s*[:：\-]*\s*/i, stop: /\s+(?:roll|enrol|copy|subject|date|class|semester|section)\b.*$/i },
  // A bare "Name:" (but never Father's / Mother's / College / Subject name).
  { key: "name", re: /(?<!(?:father|mother|college|subject|exam|examination|course|guardian)'?s?\s{0,2})\bname\s*[:：\-]+\s*/i, stop: /\s+(?:roll|enrol|copy|subject|date|class|semester|section)\b.*$/i },
  { key: "subjectCode", re: /(?:subject\s*code|paper\s*code)\s*[:：\-]?\s*/i },
  { key: "subject", re: /(?:subject|विषय)\s*[:：\-]\s*/i, stop: /\s+(?:subject|paper)\s*code.*$/i },
  { key: "examination", re: /(?:name\s*of\s*)?examination\s*[:：\-]\s*/i, stop: /\s+date.*$/i },
  { key: "examDate", re: /(?:date\s*of\s*exam(?:ination)?|exam\s*date|date)\s*[:：\-]\s*/i },
  { key: "session", re: /(?:academic\s*)?session\s*[:：\-]\s*/i },
  { key: "collegeCode", re: /college\s*code\s*[:：\-]?\s*/i },
  { key: "college", re: /(?:name\s*of\s*)?college\s*[:：\-]\s*/i, stop: /\s+college\s*code.*$/i },
  { key: "course", re: /course\s*[:：\-]\s*/i, stop: /\s+(?:branch|semester).*$/i },
  { key: "branch", re: /branch\s*[:：\-]\s*/i, stop: /\s+semester.*$/i },
  { key: "semester", re: /semester\s*[:：\-]\s*/i },
];
const SINGLE_TOKEN = new Set(["rollNo", "enrollmentNo", "copyNo", "subjectCode", "collegeCode"]);

const NEXT_LABEL = /^(?:name|roll|enrol|enroll|copy|subject|paper|date|class|semester|section|course|branch|college|signature|session|exam|examination|code|no\.?)$/i;
/** "B U 2 0 2 6 0 1 1" → "BU2026011"; stops at the next label word or after 24 characters. */
function joinId(rest: string): string {
  let out = "";
  for (const t of rest.replace(/[‐-―−]/g, "-").replace(/\s*-\s*/g, "-").replace(/^[:：.\-\s]+/, "").split(/\s+/)) {
    const tok = t.replace(/[|]/g, "1").replace(/[,;]+$/, "");
    if (!tok || NEXT_LABEL.test(tok.replace(/[:：.]$/, ""))) break;
    if (!/^[A-Za-z0-9\-\/]+$/.test(tok)) break;
    if (out && /[A-Za-z]{3,}/.test(tok) && /\d/.test(out)) break; // a word after the number has started
    out += tok;
    if (out.length >= 24) break;
  }
  // A roll / enrollment / copy number always has digits ("in", ".:", "___" are not numbers).
  out = out.replace(/-{2,}/g, "-").replace(/^-|-$/g, "");
  return /\d/.test(out) ? out : "";
}

/** Value words after a label inside one OCR line. */
function valueAfter(line: OcrLine, labelEnd: number, single: boolean, stop?: RegExp): Field | null {
  let rest = line.text.slice(labelEnd);
  if (stop) rest = rest.replace(stop, "");
  rest = rest.trim();
  // Numbers written in boxes come back as "B U 2 0 2 6 0 1 1" or "BU 2026 011": join the pieces until the next label.
  if (single) rest = joinId(rest);
  rest = rest.replace(/^[:：\-\s]+/, "").replace(/[,;]+$/, "");
  if (!rest || /^_+$/.test(rest)) return null;
  // Map characters back to words to get a box and confidence.
  let pos = 0;
  const words: OcrWord[] = [];
  for (const w of line.words) {
    const i = line.text.indexOf(w.text, pos);
    pos = i + w.text.length;
    if (i >= labelEnd && words.length < (single ? 1 : 40) && rest.includes(w.text.replace(/^[:：\-]+/, ""))) words.push(w);
  }
  const ws = words.length ? words : line.words.slice(-1);
  const x = Math.min(...ws.map((w) => w.x)), y = Math.min(...ws.map((w) => w.y));
  return { value: rest, conf: Math.min(...ws.map((w) => w.conf)), box: { x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y } };
}

/**
 * Handwriting often sits a little above/below the printed label (so OCR puts it on its own line),
 * or in boxes under the label. Look just right of the label, then just below it.
 */
function valueNearby(page: OcrPage, label: OcrLine, lb: Box, limitX: number, single: boolean): Field | null {
  const right = lb.x + lb.w;
  const isLabel = (t: string) => LABELS.some((x) => x.re.test(t));
  const midY = lb.y + lb.h / 2;
  // Words (not whole lines): two labels on one row each get their own box underneath.
  const pick = (ws: OcrWord[]) => {
    if (!ws.length) return null;
    const text = ws.map((w) => w.text).join(" ");
    const value = single ? joinId(text) : text.trim();
    if (!value || /^_+$/.test(value) || isLabel(text)) return null;
    const x = Math.min(...ws.map((w) => w.x)), y = Math.min(...ws.map((w) => w.y));
    return { value, conf: Math.min(...ws.map((w) => w.conf)) * 0.95, box: { x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y } };
  };
  const others = page.lines.filter((l) => l !== label && !isLabel(l.text));
  const rowWords = others.flatMap((l) => l.words).filter((w) => w.x >= right - 0.01 && w.x < limitX && Math.abs(w.y + w.h / 2 - midY) < Math.max(lb.h * 1.5, 0.015)).sort((a, b) => a.x - b.x);
  const same = pick(rowWords);
  if (same) return same;
  const belowLines = others.filter((l) => l.y > lb.y && l.y - (lb.y + lb.h) < Math.max(lb.h * 2.5, 0.035)).sort((a, b) => a.y - b.y);
  for (const l of belowLines) {
    const ws = l.words.filter((w) => w.x + w.w > lb.x - 0.03 && w.x < Math.min(limitX, right + 0.3)).sort((a, b) => a.x - b.x);
    const v = pick(ws);
    if (v) return v;
  }
  return null;
}

/** Page-fraction box of the words that make up characters [from, to) of a line. */
function spanBox(line: OcrLine, from: number, to: number): Box {
  let pos = 0;
  const ws: OcrWord[] = [];
  for (const w of line.words) {
    const i = line.text.indexOf(w.text, pos);
    if (i < 0) continue;
    pos = i + w.text.length;
    if (i < to && i + w.text.length > from) ws.push(w);
  }
  if (!ws.length) return { x: line.x, y: line.y, w: line.w, h: line.h };
  const x = Math.min(...ws.map((w) => w.x)), y = Math.min(...ws.map((w) => w.y));
  return { x, y, w: Math.max(...ws.map((w) => w.x + w.w)) - x, h: Math.max(...ws.map((w) => w.y + w.h)) - y };
}

export function analysePage(page: OcrPage): CoverAnalysis {
  const fields: CoverFields = {};
  const signals: string[] = [];
  const identityBoxes: Box[] = [];
  let score = 0;
  const full = page.text;
  if (/answer\s*(?:book|sheet|copy)|उत्तर\s*पुस्तिका/i.test(full)) { score += 3; signals.push("answer-book heading"); }
  if (/barkatullah|बरकतउल्ला/i.test(full)) { score += 1; signals.push("university name"); }
  let pageLabel: number | undefined;
  for (const line of page.lines) {
    // "Page 2", "Page 2 of 3", "Pg. 2" — at the start of a line or in a printed page header.
    const pm = line.text.match(/^\s*(?:page|pg\.?)\s*(\d{1,3})\b/i) ?? line.text.match(/\b(?:page|pg\.?)\s*(\d{1,3})\s*(?:of|\/)\s*\d{1,3}\b/i);
    if (pm && pageLabel === undefined) pageLabel = Number(pm[1]);
    for (const l of LABELS) {
      const m = line.text.match(l.re);
      if (!m || m.index === undefined) continue;
      if (l.key === "subject" && /subject\s*code/i.test(line.text.slice(m.index, m.index + 14))) continue;
      if (l.key === "college" && /college\s*code/i.test(line.text.slice(m.index, m.index + 14))) continue;
      if (l.key === "examination" && /name\s*of\s*(?:the\s*)?(?:student|candidate)/i.test(line.text)) continue;
      if (fields[l.key]) continue;
      const lb = spanBox(line, m.index, m.index + m[0].length);
      // Where the next label on this row starts (so a value is never taken from the neighbouring field).
      let limitX = 1;
      for (const o of LABELS) { const om = line.text.slice(m.index + m[0].length).match(o.re); if (om && om.index !== undefined) { const b = spanBox(line, m.index + m[0].length + om.index, m.index + m[0].length + om.index + 1); if (b.x > lb.x) limitX = Math.min(limitX, b.x); } }
      const v = valueAfter(line, m.index + m[0].length, SINGLE_TOKEN.has(l.key), l.stop) ?? valueNearby(page, line, lb, limitX, SINGLE_TOKEN.has(l.key));
      // A label inside running answer text ("…such as RollNo in Student") is not a form field:
      // it counts only with a value, a colon, or an empty blank after it.
      const after = line.text.slice(m.index + m[0].length);
      const formLike = !!v || /[:：]/.test(m[0]) || /^\s*(_{2,}|\.{3,}|$)/.test(after);
      if (["rollNo", "enrollmentNo", "copyNo", "name"].includes(l.key) && !formLike) continue;
      const weight = { rollNo: 2, enrollmentNo: 2, copyNo: 2, name: 1, subject: 1, subjectCode: 1, examination: 1 }[l.key as string] ?? 0;
      if (weight) { score += weight; signals.push(`${l.key} field`); }
      if (v) fields[l.key] = v;
      if (["rollNo", "enrollmentNo", "copyNo", "name"].includes(l.key)) {
        identityBoxes.push({ x: line.x, y: line.y - 0.004, w: Math.max(line.w, 0.3), h: line.h + 0.008 });
        // The handwritten value may sit beside or under the label on its own line: hide that too.
        if (v) identityBoxes.push({ x: Math.max(0, v.box.x - 0.01), y: Math.max(0, v.box.y - 0.008), w: Math.min(1, v.box.w + 0.04), h: v.box.h + 0.016 });
      }
    }
    if (/signature\s*of\s*(?:the\s*)?(?:student|candidate)|परीक्षार्थी\s*के\s*हस्ताक्षर/i.test(line.text)) identityBoxes.push({ x: line.x, y: line.y - 0.01, w: Math.min(1 - line.x, 0.6), h: line.h * 3.2 });
  }
  // A cover identifies a STUDENT (roll / enrollment number or student name). Inner answer pages often repeat
  // a printed "ANSWER BOOKLET · Copy No. ___ · Page 2 of 3" header — that never starts a new sheet, and a
  // numbered answer page is not even flagged.
  const studentLabel = signals.includes("rollNo field") || signals.includes("enrollmentNo field") || signals.includes("name field");
  const hasIdLabel = studentLabel && (signals.includes("rollNo field") || signals.includes("enrollmentNo field") || signals.includes("copyNo field"));
  // A printed "Page 2 of 3" header marks an inner answer page; it is a cover only if the student's details are actually filled in.
  const filled = ["rollNo", "enrollmentNo", "name"].filter((k) => fields[k as keyof CoverFields]).length;
  let isCover = score >= 6 && hasIdLabel && (pageLabel === undefined || filled >= 2);
  // "Possible new sheet" (flag only, never a split): cover-like page that is not numbered as an answer page.
  let possibleCover = !isCover && score >= 4 && (studentLabel || pageLabel === undefined);

  // Page type from several independent signals (templates). It overrides the label score where it is sure:
  // instructions, writing pages and blank pages never start a new answer sheet; a recognised booklet cover always
  // does, even when no name can be read.
  const cls = classifyPage(page);
  const corrections: NonNullable<CoverAnalysis["corrections"]> = [];
  let supplementary: CoverAnalysis["supplementary"];
  // A page whose student details are actually filled in stays a cover whatever else it looks like (generic formats).
  const filledId = filled >= 2;
  if (["BOOKLET_INSTRUCTIONS", "BLANK"].includes(cls.pageType) || (["ANSWER_PAGE", "QUESTION_PAPER_COVER", "QUESTION_PAPER_CONTENT", "ATTENDANCE_REGISTER"].includes(cls.pageType) && !filledId)) { isCover = false; possibleCover = false; }
  if ((cls.pageType === "MAIN_BOOKLET_COVER" || cls.pageType === "SUPPLEMENTARY_COVER") && cls.template) {
    isCover = true; possibleCover = false;
    signals.push(...cls.signals);
    // On a BU cover the roll number is given in OMR bubbles: printed bubble digits read by OCR are not a roll number.
    if (cls.pageType === "MAIN_BOOKLET_COVER" && fields.rollNo && !/^\w*\d{3,}\w*$/.test(fields.rollNo.value.replace(/\s/g, ""))) delete fields.rollNo;
    if (fields.rollNo && /(\d)\1{5,}|0?123456789|1234567890/.test(fields.rollNo.value.replace(/\D/g, ""))) delete fields.rollNo;
    for (const k of Object.keys(fields) as (keyof CoverFields)[]) if (k !== "name" && !plausibleField(k, fields[k]!.value)) delete fields[k];
    const boxOf = (y: number): Box => ({ x: 0.02, y: Math.max(0, y - 0.005), w: 0.96, h: 0.035 });
    for (const f of extractTemplateFields(page, cls.template)) {
      const key = (f.correctedTo ?? f.key) as keyof CoverFields | "rollNoWords" | "supplementaryCount";
      if (f.correctedTo) corrections.push({ from: f.key, to: f.correctedTo, value: f.value, note: f.note ?? "" });
      if (key === "rollNoWords" || key === "supplementaryCount") continue;
      if (!fields[key as keyof CoverFields]) fields[key as keyof CoverFields] = { value: f.value, conf: 0.8, box: boxOf(f.y) };
      if (["name", "rollNo", "enrollmentNo", "copyNo", "mainBookNo"].includes(key)) identityBoxes.push(boxOf(f.y));
    }
    // Name written somewhere else in the identification area (no "Name" box on BU booklets): picked up by position.
    if (!fields.name) {
      const ln = findLooseName(page);
      if (ln) { fields.name = { value: ln.value, conf: 0.8, box: boxOf(ln.y) }; identityBoxes.push(boxOf(ln.y)); corrections.push({ from: "unlabelled", to: "name", value: ln.value, note: "name written outside a name box" }); }
    }
    if (cls.pageType === "SUPPLEMENTARY_COVER") supplementary = { serial: fields.copyNo?.value ?? null, mainBookNo: fields.mainBookNo?.value ?? null };
  }
  if (isCover && !fields.name) {
    const ln = findLooseName(page);
    if (ln) { fields.name = { value: ln.value, conf: 0.75, box: { x: 0.02, y: Math.max(0, ln.y - 0.005), w: 0.96, h: 0.035 } }; identityBoxes.push(fields.name.box); }
  }
  return { score, isCover, possibleCover, signals, fields, identityBoxes, pageLabel, docType: cls.pageType, template: cls.template, ...(supplementary ? { supplementary } : {}), ...(corrections.length ? { corrections } : {}) };
}

/** Similarity of two names, 0..1 (case/spacing-insensitive Levenshtein ratio). */
export function nameSimilarity(a: string, b: string) {
  const x = a.toLowerCase().replace(/[^a-zऀ-ॿ]/g, ""), y = b.toLowerCase().replace(/[^a-zऀ-ॿ]/g, "");
  if (!x || !y) return 0;
  const d: number[] = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= y.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (x[i - 1] === y[j - 1] ? 0 : 1)); prev = t; }
  }
  return 1 - d[y.length] / Math.max(x.length, y.length);
}

/**
 * Identifier key for matching roll / enrollment / copy numbers. Letters that handwriting OCR commonly
 * confuses with digits are folded together (O→0, I/L→1, Z→2, S→5, B→8), on both sides of every comparison,
 * so "BU2O26O11" read from a cover still matches BU2026011 in the student list.
 */
export const normId = (s?: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/[OQ]/g, "0").replace(/[IL]/g, "1").replace(/Z/g, "2").replace(/S/g, "5").replace(/B/g, "8");
