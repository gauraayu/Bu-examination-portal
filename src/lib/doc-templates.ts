/**
 * Document template registry and page classification (code only, no AI).
 *
 * A page is classified from several independent signals — printed headings and labels (English and Hindi),
 * identification fields, question numbering, instruction lists, writing-page furniture and the amount of text —
 * never from one keyword: the university name and logo appear on covers AND on every continuation page.
 *
 * Known templates (BU main / supplementary answer booklet, BU bilingual question paper, attendance register…) add
 * field anchors, value types and regions; anything else falls back to the generic types, so an unfamiliar layout is
 * never rejected.
 */
import type { OcrLine, OcrPage } from "./ocr/types";
import type { OmrGrid } from "./omr";

export type PageType =
  | "QUESTION_PAPER_COVER" | "QUESTION_PAPER_CONTENT" | "MAIN_BOOKLET_COVER" | "BOOKLET_INSTRUCTIONS" | "ANSWER_PAGE"
  | "SUPPLEMENTARY_COVER" | "ATTENDANCE_REGISTER" | "STUDENT_DETAILS" | "BLANK" | "UNKNOWN";
export type ValueType = "digits" | "name" | "class" | "date" | "code" | "text";

type Anchor = { id: string; re: RegExp };
type FieldDef = { key: string; label: RegExp; type: ValueType; minLen?: number };
export type Template = {
  id: string; name: string; docType: "ANSWER_BOOKLET" | "SUPPLEMENTARY_BOOKLET" | "QUESTION_PAPER" | "ATTENDANCE" | "GENERIC";
  coverType: PageType;
  anchors: Anchor[]; minAnchors: number;
  /** Anchors that must be among those found (a template is never recognised from generic words alone). */
  required?: string[];
  fields: FieldDef[];
  /** OMR grid placed relative to an anchor word (page fractions), and the booklet-number region relative to its label. */
  omr?: { anchor: RegExp; at: { x: number; y: number }; grid: OmrGrid; field: string };
  numberRegions?: { anchor: RegExp; dx: number; dy: number; w: number; h: number; field: string; digits: number }[];
};

const BU = /barkatullah|बरकतउल्ला/i;

export const TEMPLATES: Template[] = [
  {
    id: "BU_MAIN_ANSWER_BOOKLET", name: "BU semester-wise main answer booklet", docType: "ANSWER_BOOKLET", coverType: "MAIN_BOOKLET_COVER",
    anchors: [
      { id: "answerBookNo", re: /answer\s*book\s*no|उत्तर\s*पुस्तिका\s*(?:क्र|संख्या)/i },
      { id: "rollFigure", re: /roll\s*no\.?\s*\(?\s*in\s*figure|अनुक्रमांक\s*\(?\s*अंकों/i },
      { id: "enrolment", re: /registration\s*no|r[eo]gistration|enrol?l?ment\s*no|नामांकन/i },
      { id: "centre", re: /examination\s*centre\s*code|centre\s*cod|परीक्षा\s*केन्द्र/i },
      { id: "paperCode", re: /paper\s*code|प्रश्नपत्र\s*(?:का\s*)?कोड/i },
      { id: "titleOfPaper", re: /title\s*of\s*(?:the\s*)?paper|प्रश्नपत्र\s*का\s*शीर्षक/i },
      { id: "supplementaryUsed", re: /no\.?\s*of\s*supplementary|प्रयुक्त\s*पूरक/i },
      { id: "examCategory", re: /full\s*exam|exam\.?\s*categ|student\s*course\s*categ|regular|private/i },
      { id: "barcode", re: /space\s*for\s*bar\s*code|bar\s*code/i },
      { id: "examiner", re: /to\s*be\s*filled\s*by\s*examin|marks\s*obtained|परीक्षक/i },
    ],
    minAnchors: 4,
    required: ["answerBookNo"],
    fields: [
      { key: "class", label: /^(?:कक्षा\s*[:：]?\s*)?class\s*[:：]?/i, type: "class" },
      { key: "semester", label: /part\s*\/?\s*semester\s*[:：]?/i, type: "text" },
      { key: "subject", label: /subject\s*[:：]/i, type: "text" },
      { key: "subjectCode", label: /paper\s*code\s*[:：]?/i, type: "code" },
      { key: "paperTitle", label: /title\s*of\s*(?:the\s*)?paper\s*[:：]?/i, type: "text" },
      { key: "examDate", label: /examination\s*date\s*[:：]?/i, type: "date" },
      { key: "enrollmentNo", label: /(?:registration|enrol?l?ment)\s*no\.?\s*[:：]?/i, type: "code", minLen: 5 },
      { key: "centreCode", label: /examination\s*centre\s*code\s*[:：]?/i, type: "code" },
      { key: "rollNoWords", label: /roll\s*number\s*\(?\s*in\s*words\s*\)?\s*[:：]?/i, type: "text" },
      { key: "supplementaryCount", label: /no\.?\s*of\s*supplementary\s*(?:copies)?\s*(?:used)?\s*[:：]?/i, type: "digits" },
    ],
    omr: { anchor: /^roll$/i, at: { x: 0.64, y: 0.369 }, grid: { x0: 0.4742, dx: 0.02433, cols: 13, y0: 0.4423, dy: 0.01816, rows: 10 }, field: "rollNo" },
    numberRegions: [{ anchor: /^answer$/i, dx: -0.044, dy: -0.002, w: 0.18, h: 0.14, field: "copyNo", digits: 7 }],
  },
  {
    id: "BU_SUPPLEMENTARY_BOOKLET", name: "BU supplementary / practical answer booklet", docType: "SUPPLEMENTARY_BOOKLET", coverType: "SUPPLEMENTARY_COVER",
    anchors: [
      { id: "heading", re: /पूरक\s*\/?\s*प्रायोगिक|supplementary\s*\/?\s*practical|supplementary\s*answer\s*book/i },
      { id: "mainBookNo", re: /main\s*answer\s*book\s*no|मुख्य\s*उत्तर\s*पुस्तिका\s*का\s*क्रमांक/i },
      { id: "serial", re: /उत्तर\s*पुस्तिका\s*क्रमांक|answer\s*book(?:let)?\s*(?:serial\s*)?no/i },
      { id: "rollNo", re: /roll\s*no|अनुक्रमांक/i },
      { id: "enrolment", re: /enrol?l?ment\s*no|नामांकन/i },
      { id: "keepBlank", re: /खाली\s*रखें|keep\s*blank/i },
    ],
    minAnchors: 3,
    required: ["heading"],
    fields: [
      { key: "copyNo", label: /उत्तर\s*पुस्तिका\s*क्रमांक\s*/i, type: "digits", minLen: 5 },
      { key: "rollNo", label: /\(?\s*roll\s*no\.?\s*\)?\s*(?!\s*\(?\s*in\s*words)/i, type: "code" },
      { key: "rollNoWords", label: /roll\s*no\.?\s*\(?\s*in\s*words\s*\)?/i, type: "text" },
      { key: "enrollmentNo", label: /enrol?l?ment\s*no\.?\s*\(?\s*in\s*figures?\s*\)?/i, type: "code", minLen: 5 },
      { key: "subject", label: /subject\s*[:：]?/i, type: "text" },
      { key: "paperTitle", label: /^(?:प्रश्न\s*पत्र\s*)?paper\s*[:：]?/i, type: "text" },
      { key: "examDate", label: /date\s*[:：]?/i, type: "date" },
      { key: "mainBookNo", label: /main\s*answer\s*book\s*no\.?\s*\(?\s*in\s*figures?\s*\)?/i, type: "digits", minLen: 5 },
    ],
    numberRegions: [
      { anchor: /^क्रमांक$/, dx: 0.05, dy: -0.025, w: 0.12, h: 0.055, field: "copyNo", digits: 7 },
      // The boxes under "Main Answer Book No. (In Figures)" (handwritten).
      { anchor: /^main$/i, dx: -0.01, dy: 0.025, w: 0.26, h: 0.05, field: "mainBookNo", digits: 7 },
    ],
  },
  {
    id: "BU_BILINGUAL_QUESTION_PAPER", name: "BU bilingual question paper", docType: "QUESTION_PAPER", coverType: "QUESTION_PAPER_COVER",
    anchors: [
      { id: "totalQuestions", re: /total\s*no\.?\s*of\s*questions/i },
      { id: "printedPages", re: /total\s*no\.?\s*of\s*printed\s*pages/i },
      { id: "maxMarks", re: /maximum\s*marks/i },
      { id: "time", re: /time\s*[:：]?\s*\d+\s*hours?/i },
      { id: "examination", re: /\bexamination\b.*\b20\d{2}\b/i },
      { id: "rollNoBlank", re: /^roll\s*no\.?\s*[.…_]{3,}/i },
    ],
    minAnchors: 3,
    required: ["maxMarks"],
    fields: [],
  },
  {
    id: "ATTENDANCE_REGISTER", name: "Attendance sheet / copy number register", docType: "ATTENDANCE", coverType: "ATTENDANCE_REGISTER",
    anchors: [
      { id: "attendance", re: /attendance|उपस्थिति|copy\s*(?:number|no\.?)\s*register/i },
      { id: "signature", re: /signature|हस्ताक्षर/i },
      { id: "rollCol", re: /roll\s*no/i },
      { id: "copyCol", re: /copy\s*no|answer\s*book\s*no/i },
      { id: "present", re: /present|absent/i },
    ],
    minAnchors: 3,
    required: ["attendance"],
    fields: [],
  },
];

/** What kind of value a string is (used to catch a value written in the wrong box). */
export function valueType(v: string): ValueType {
  const s = v.trim();
  if (/^\d[\d\s]*$/.test(s)) return "digits";
  if (/^\d{1,2}\s*[\/.\-]\s*\d{1,2}\s*[\/.\-]\s*\d{2,4}$/.test(s)) return "date";
  if (/\b(b|m)\.?\s?(sc|a|com|tech|ed|phil)\b|\b(bca|mca|bba|mba|msc|bsc|ma|ba)\b[\s\-–.]*(i{1,3}|iv|[1-4])?\s*(st|nd|rd|th)?\s*(year|yr|sem)/i.test(s) || /\b(i{1,3}|iv|[1-4])(st|nd|rd|th)?\s*(year|semester|sem)\b/i.test(s)) return "class";
  if (/^[A-Z]{1,4}\s?-?\s?\d{2,4}[A-Z]?$/i.test(s)) return "code";
  const words = s.split(/\s+/).filter(Boolean);
  if (words.length >= 1 && words.length <= 4 && words.every((w) => /^[A-Za-zऀ-ॿ.'-]{2,}$/.test(w)) && !/\b(science|biology|chemistry|physics|microbiology|environment|environmental|mathematics|english|hindi|conservation|biodiversity|paper|subject|examination)\b/i.test(s)) return "name";
  return "text";
}

const lettersIn = (t: string) => (t.match(/[A-Za-z\u0900-\u0963\u0970-\u097F]/g) ?? []).length;

export type Classification = { pageType: PageType; template: string | null; confidence: number; signals: string[]; anchors: string[] };

/** The type of one page, from several independent signals. */
export function classifyPage(page: OcrPage): Classification {
  const text = page.text ?? "";
  const lines = page.lines ?? [];
  const body = lines.filter((l) => !/scanned\s+with/i.test(l.text));
  const letters = lettersIn(body.map((l) => l.text).join(" "));
  const signals: string[] = [];
  if (letters < 25 && !/roll|copy|enrol|name|answer|अनुक्रमांक|नाम/i.test(text)) return { pageType: "BLANK", template: null, confidence: 0.9, signals: ["almost no text"], anchors: [] };

  // Known templates: count distinct anchors.
  let best: { t: Template; hits: string[] } | null = null;
  for (const t of TEMPLATES) {
    const hits = t.anchors.filter((a) => a.re.test(text)).map((a) => a.id);
    if (hits.length >= t.minAnchors && (t.required ?? []).every((x) => hits.includes(x)) && (!best || hits.length / t.anchors.length > best.hits.length / best.t.anchors.length)) best = { t, hits };
  }
  const instructions = /निर्देश|instructions?\s*(?:to|for)\s*(?:the\s*)?(?:candidates?|examinees?)/i.test(text);
  const numberedRules = body.filter((l) => /^\s*[0-9lIi]{1,2}\s*[.)]\s+\S/.test(l.text)).length;
  const marksLike = /\[\s*\d+\s*\]|\d\s*[x×X]\s*\d+\s*=\s*\d+|attempt\s+any|max(?:imum)?\.?\s*marks/i.test(text);
  const questionWords = body.filter((l) => /\?\s*$|^(?:Q\.?\s*)?\d{1,2}\s*[.)]\s+(?:what|define|explain|discuss|write|describe|state|give|compare|derive)\b/i.test(l.text)).length;
  const writingFurniture = /प्रश्न\s*क्र|question\s*no\.?\s*$|\bअंक\b/i.test(text) || /B\s*U\s*B\s*H\s*O\s*P\s*A\s*L/i.test(text.replace(/\n/g, " "));
  const idFilledDigits = /(?:roll|enrol|अनुक्रमांक|नामांकन)[^\n]{0,40}\d{5,}/i.test(text);

  if (best?.t.docType === "SUPPLEMENTARY_BOOKLET" && best.hits.includes("heading") && best.hits.length >= 3) return { pageType: "SUPPLEMENTARY_COVER", template: best.t.id, confidence: Math.min(1, 0.5 + best.hits.length / 10), signals: [`supplementary booklet anchors: ${best.hits.join(", ")}`], anchors: best.hits };
  if (best?.t.docType === "ANSWER_BOOKLET") return { pageType: "MAIN_BOOKLET_COVER", template: best.t.id, confidence: Math.min(1, 0.4 + best.hits.length / 10), signals: [`main booklet anchors: ${best.hits.join(", ")}`], anchors: best.hits };
  if (best?.t.docType === "ATTENDANCE") return { pageType: "ATTENDANCE_REGISTER", template: best.t.id, confidence: 0.7, signals: [`register anchors: ${best.hits.join(", ")}`], anchors: best.hits };
  // Booklet instructions: an instruction heading and a numbered list of rules, without student details filled in.
  if (instructions && numberedRules >= 3 && !idFilledDigits && !marksLike) { signals.push("instruction heading", `${numberedRules} numbered rules`); return { pageType: "BOOKLET_INSTRUCTIONS", template: null, confidence: 0.85, signals, anchors: [] }; }
  if (best?.t.docType === "QUESTION_PAPER") return { pageType: "QUESTION_PAPER_COVER", template: best.t.id, confidence: 0.8, signals: [`question paper anchors: ${best.hits.join(", ")}`], anchors: best.hits };
  // A handwritten answer may copy a question ("What is …?"), so questions alone never make a question paper: printed marks are needed too.
  if (marksLike && questionWords >= 2 && !writingFurniture) return { pageType: "QUESTION_PAPER_CONTENT", template: null, confidence: 0.7, signals: ["questions with marks"], anchors: [] };
  if (writingFurniture) return { pageType: "ANSWER_PAGE", template: null, confidence: 0.7, signals: ["answer-page margin (question no. / marks box)"], anchors: [] };
  if (/name|roll|enrol|अनुक्रमांक|नामांकन/i.test(text) && idFilledDigits) return { pageType: "STUDENT_DETAILS", template: null, confidence: 0.5, signals: ["student details"], anchors: [] };
  return { pageType: "UNKNOWN", template: BU.test(text) ? null : null, confidence: 0.3, signals, anchors: [] };
}

/**
 * The value written after a printed label: on the same line, or just under it. Works on WORDS with their positions,
 * because on a two-column cover the OCR line may also hold the other column's text ("पूरक / प्रायोगिक  Ankita Deshmukh"):
 * only words in the label's own column are taken.
 */
function valueFor(lines: OcrLine[], re: RegExp): { value: string; line: OcrLine } | null {
  const LABELISH = /^(?:roll|no\.?|enrol\w*|subject|paper|date|main|answer|book|in|words?|figures?|\(|\)|:|विषय|दिनांक|प्रश्न|पत्र|अनुक्रमांक|नामांकन|क्रमांक|मुख्य|उत्तर|पुस्तिका|का|में|शब्दों|अंकों|\(अंकों|\(शब्दों)$/i;
  for (const l of lines) {
    const m = l.text.match(re);
    if (!m || m.index === undefined) continue;
    const words = l.words ?? [];
    // Where the label sits: the word holding the label's last token.
    const lastTok = m[0].trim().split(/\s+/).pop()?.replace(/[()]/g, "") ?? "";
    const before = l.text.slice(0, m.index + m[0].length).trim().split(/\s+/).length;
    const lw = words.length ? words[Math.min(words.length - 1, Math.max(0, before - 1))] : null;
    const labelX = words.length ? (words.find((w) => w.text.replace(/[()]/g, "") === lastTok && words.indexOf(w) >= before - 3) ?? lw)!.x : l.x;
    const firstW = words.length ? words[Math.max(0, l.text.slice(0, m.index).trim().split(/\s+/).filter(Boolean).length)] : null;
    const colX = firstW?.x ?? l.x;
    const clean = (t: string) => t.replace(/^[\s:：.\-_)(|]+/, "").replace(/[_.…]{3,}.*$/, "").replace(/^[.…_]+|[.…_]+$/g, "").trim();
    // Same line: words after the label, up to a wide gap (the next column).
    let rest = "";
    if (words.length && lw) {
      const after = words.slice(Math.min(words.length, before)).filter((w) => w.x > labelX);
      const take: typeof after = [];
      for (const w of after) { const prev = take[take.length - 1] ?? lw; if (w.x - (prev.x + prev.w) > 0.09) break; take.push(w); }
      rest = clean(take.map((w) => w.text).join(" "));
    } else rest = clean(l.text.slice(m.index + m[0].length));
    rest = rest.split(/\s{2,}|\s(?=(?:subject|paper|date|roll|enrol|class|विषय|दिनांक|प्रश्न)\b)/i)[0].trim();
    if (rest.replace(/[^\p{L}\p{N}]/gu, "").length >= 2) return { value: rest, line: l };
    // Below: the nearest line under the label, using only the words in the label's column.
    const below = lines.filter((x) => x.y > l.y + 0.002 && x.y - l.y < 0.07).sort((a, b) => a.y - b.y);
    for (const b of below) {
      const ws = (b.words ?? []).length ? b.words.filter((w) => w.x >= colX - 0.06 && w.x <= colX + 0.4) : Math.abs(b.x - l.x) < 0.25 ? [{ text: b.text } as { text: string }] : [];
      const txt = clean(ws.map((w) => w.text).join(" "));
      if (!txt || /[:：]\s*$/.test(txt)) continue;
      if (txt.split(/\s+/).every((t) => LABELISH.test(t))) continue; // a printed label line, keep looking
      return { value: txt, line: b };
    }
  }
  return null;
}

/**
 * A student's name written anywhere in the identification area of a cover (any layout): a short run of 2–4
 * alphabetic words that are not printed form words, nearest to an identity label. Used only when no labelled name
 * was found; never on answer pages.
 */
export function findLooseName(page: { lines: OcrLine[] }): { value: string; y: number } | null {
  const FORM = /^(barkatullah|university|bhopal|answer|book|booklet|roll|no|number|words?|figures?|enrol\w*|subject|paper|date|main|supplementary|practical|examination|exam|signature|invigilator|candidate|student|name|class|semester|part|code|centre|center|college|title|marks?|total|space|bar|for|of|the|in|to|be|by|filled|use|only|copy|copies|regular|private|first|second|third|shift|category|full|supp|keep|blank|instructions?|page|science|environmental|microbiology|biology|chemistry|physics|mathematics|english|hindi|conservation|biodiversity|year|sem|sc|msc|bsc|ba|ma|bca|mca|and)$/i;
  const idLabels = page.lines.filter((l) => /roll|enrol|name|अनुक्रमांक|नामांकन|नाम/i.test(l.text));
  if (!idLabels.length) return null;
  let best: { value: string; y: number; d: number } | null = null;
  for (const l of page.lines) {
    const groups: string[][] = [];
    let cur: string[] = [];
    for (const w of (l.words?.length ? l.words.map((x) => x.text) : l.text.split(/\s+/))) {
      const t = w.replace(/^[.…_:]+|[.…_:,]+$/g, "");
      if (/^[A-Z][a-z]{1,14}$|^[a-z]{3,15}$|^[A-Z]{3,15}$/.test(t) && !FORM.test(t)) cur.push(t); else { if (cur.length) groups.push(cur); cur = []; }
    }
    if (cur.length) groups.push(cur);
    for (const g of groups) {
      if (g.length < 2 || g.length > 4) continue;
      const d = Math.min(...idLabels.map((x) => Math.abs(x.y - l.y)));
      if (d > 0.12) continue;
      const value = g.map((t) => t[0].toUpperCase() + t.slice(1).toLowerCase()).join(" ");
      if (!best || d < best.d) best = { value, y: l.y, d };
    }
  }
  return best ? { value: best.value, y: best.y } : null;
}

/** Does an OCR value look like what the field holds? (Never fill a field with a neighbouring label or noise.) */
function plausible(v: string, type: ValueType, t: Template): boolean {
  if (t.anchors.some((a) => a.re.test(v)) || /प्रश्न\s*पत्र|विषय|दिनांक|अनुक्रमांक|नामांकन|हस्ताक्षर|परीक्षार्थी/.test(v) || /\b(examination|supplementary|centre|signature|registration|enrol?l?ment)\b/i.test(v)) return false;
  const letters = lettersIn(v), digits = (v.match(/\d/g) ?? []).length;
  if (type === "digits") return /^\d{3,}$/.test(v);
  if (type === "code") return digits >= 2 && /^[A-Za-z0-9\-\/ ]+$/.test(v);
  if (type === "date") return valueType(v) === "date" || /^\d{1,2}\s+\d{1,2}\s+\d{2,4}$/.test(v);
  // Text: mostly letters, no runs of OCR symbols, not a lone fragment.
  return letters >= 3 && letters / v.replace(/\s/g, "").length >= 0.7 && !/(.)\1\1/.test(v.replace(/[\s.]/g, "")) && !/[^\w\s\u0900-\u097F.,()'&\/-]/.test(v);
}

/** For a recognised template: is a value read by the generic label rules believable for this field? */
export function plausibleField(key: string, v: string): boolean {
  const t = TEMPLATES[0];
  const type: ValueType = ["rollNo", "copyNo", "mainBookNo"].includes(key) ? "digits" : ["enrollmentNo", "subjectCode", "centreCode", "collegeCode"].includes(key) ? "code" : key === "examDate" ? "date" : "text";
  return plausible(type === "digits" ? v.replace(/\s/g, "") : v, type, t);
}

export type TemplateField = { key: string; label: string; value: string; type: ValueType; correctedTo?: string; note?: string; y: number };

/** Fields of a known template, with field-type validation and correction of values written in the wrong box. */
export function extractTemplateFields(page: OcrPage, templateId: string): TemplateField[] {
  const t = TEMPLATES.find((x) => x.id === templateId);
  if (!t) return [];
  const out: TemplateField[] = [];
  for (const f of t.fields) {
    const v = valueFor(page.lines, f.label);
    if (!v) continue;
    let value = v.value;
    if (f.type === "digits" || f.type === "code") value = value.replace(/[|\]\[]/g, " ").replace(/\s+/g, f.type === "digits" ? "" : " ").trim();
    if (f.type === "code" && /^(\S\s)+\S$/.test(value)) value = value.replace(/\s/g, ""); // one character per box
    if (f.type === "digits") value = value.replace(/[^0-9]/g, "");
    if (f.minLen && value.replace(/\W/g, "").length < f.minLen) continue;
    if (!value || !plausible(value, f.type, t)) continue; // an empty box stays empty — OCR noise or a neighbouring label is not a value
    const type = valueType(value);
    const field: TemplateField = { key: f.key, label: f.label.source, value, type, y: v.line.y };
    // A name written in "Roll No. (in words)" is the student's name; a class written there is the class.
    if (f.key === "rollNoWords" && type === "name" && !/\b(zero|one|two|three|four|five|six|seven|eight|nine|शून्य|एक|दो|तीन|चार|पाँच|छः|सात|आठ|नौ)\b/i.test(value)) { field.correctedTo = "name"; field.note = "a name was written in the 'Roll No. (in words)' box"; }
    if (f.key !== "class" && type === "class" && f.type !== "class") { field.correctedTo = "class"; field.note = `class written in the '${f.key}' box`; }
    out.push(field);
  }
  // The line under a misplaced name often carries the class ("M.Sc. I Year").
  const nm = out.find((x) => x.correctedTo === "name");
  if (nm && !out.some((x) => x.key === "class" || x.correctedTo === "class")) {
    const next = page.lines.filter((l) => l.y > nm.y && l.y - nm.y < 0.05).sort((a, b) => a.y - b.y)[0];
    if (next && valueType(next.text) === "class") out.push({ key: "class", label: "(line under the name)", value: next.text.trim(), type: "class", y: next.y });
  }
  return out;
}

/** Where a template's OMR grid and booklet-number box are on this page (shifted by where the anchor word was read). */
export function placeRegions(page: OcrPage, templateId: string) {
  const t = TEMPLATES.find((x) => x.id === templateId);
  if (!t) return {};
  const word = (re: RegExp) => { for (const l of page.lines) for (const w of l.words ?? []) if (re.test(w.text)) return w; return null; };
  const out: { omr?: { grid: OmrGrid; field: string }; numbers?: { x: number; y: number; w: number; h: number; field: string; digits: number }[] } = {};
  if (t.omr) {
    const a = word(t.omr.anchor);
    const dx = a ? a.x - t.omr.at.x : 0, dy = a ? a.y - t.omr.at.y : 0;
    if (Math.abs(dx) < 0.08 && Math.abs(dy) < 0.08) out.omr = { grid: { ...t.omr.grid, x0: t.omr.grid.x0 + dx, y0: t.omr.grid.y0 + dy }, field: t.omr.field };
  }
  for (const n of t.numberRegions ?? []) {
    const a = word(n.anchor);
    if (a) (out.numbers ??= []).push({ x: Math.max(0, a.x + n.dx), y: Math.max(0, a.y + n.dy), w: n.w, h: n.h, field: n.field, digits: n.digits });
  }
  return out;
}

/** Two paper titles name different papers (e.g. "Environmental Microbiology" vs "Biodiversity and Conservation"). */
export function paperTitlesDiffer(a: string, b: string): boolean {
  const w = (s: string) => new Set(s.toLowerCase().replace(/[^a-zऀ-ॿ ]/g, " ").split(/\s+/).filter((x) => x.length > 3 && !["paper", "and", "with", "theory", "practical"].includes(x)));
  const A = w(a), B = w(b);
  if (!A.size || !B.size) return false;
  const shared = [...A].filter((x) => [...B].some((y) => y === x || (x.length > 5 && y.length > 5 && (x.startsWith(y.slice(0, 5)) || y.startsWith(x.slice(0, 5)))))).length;
  return shared / Math.min(A.size, B.size) < 0.5;
}
