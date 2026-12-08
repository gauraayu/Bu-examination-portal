import { parsePartFormat } from "./qp-parts";
import { parseSectionedPaper } from "./qp-sections";

/**
 * Turns the OCR text of a question paper into a draft marking scheme.
 * Recognises: "Maximum Marks: 30", "Subject: …", "Subject Code: …", "Section A",
 * "Q1. … [2]" / "1. … (5 marks)", sub-questions "(a) … [3]", "OR" between two questions,
 * and "Attempt any two of Q4 to Q6". The result must be reviewed and verified before use.
 */
export type DraftQuestion = { key: string; number: string; text: string; maxMarks: number | null; section: string | null; parentKey: string | null; choiceGroup: string | null; choiceCount: number | null };
export type DraftScheme = {
  examination?: string; subject?: string; subjectCode?: string; maxMarks?: number; instructions: string[];
  questions: DraftQuestion[]; warnings: string[]; computedTotal: number;
};

const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
const MARK_RE = /\s*[\[(]\s*(\d+(?:\.\d+)?)\s*(?:marks?|m)?\s*[\])]\s*$/i;

export function parseQuestionPaper(text: string): DraftScheme {
  const parted = parsePartFormat(text);
  if (parted) return finish(parted);
  // Papers with marks printed per section ("5×4=20", "attempt any five"), often bilingual: read both ways, keep the better one.
  const sectioned = parseSectionedPaper(text);
  const legacy = parseLegacy(text);
  if (sectioned && score(finish(sectioned)) > score(legacy)) return sectioned;
  return legacy;
}

/** How trustworthy a reading is: questions with marks, a total that matches the printed maximum, few problems. */
function score(d: DraftScheme) {
  const tops = d.questions.filter((q) => !q.parentKey);
  const withMarks = d.questions.filter((q) => q.maxMarks != null).length / Math.max(1, d.questions.length);
  const totalOk = d.maxMarks != null && Math.abs(d.maxMarks - d.computedTotal) < 1e-9 ? 1 : 0;
  return totalOk * 10 + withMarks * 5 + Math.min(tops.length, 40) / 40 - d.warnings.length * 0.05;
}

function parseLegacy(text: string): DraftScheme {
  // OCR word lists come back with spaced punctuation ("( a ) What is a DBMS ? 5", "CSE - 305"): tidy it first.
  const tidy = (l: string) => l.replace(/[‐-―−]/g, "-").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\[\s+/g, "[").replace(/\s+\]/g, "]")
    .replace(/\s+([?.,;:!])/g, "$1").replace(/([A-Z]{2,})\s*-\s*(\d)/g, "$1-$2").replace(/\s{2,}/g, " ").trim();
  const fixQ = (l: string) => l
    .replace(/^Q\s*[!lI|]\s*([.):])/, "Q1$1")                     // "Q!." / "QI." / "Ql." → "Q1." (OCR look-alikes)
    .replace(/^Q\s*\.?\s*(\d)/i, "Q$1")                          // "Q . 2" → "Q2"
    .replace(/^C([a-h])\s*\)/, "($1)");                            // "Cc)" → "(c)"
  // "Q2. (a) Solve …" → the question line "Q2." and its first part "(a) Solve …"
  const lines = text.split(/\n+/).map(tidy).map(fixQ).filter(Boolean).flatMap((l) => {
    const m = l.match(/^((?:Q|Question|Ques\.?)\s*\d{1,2}\s*[.):-]?)\s*(\(?[a-h]\)\s*.+)$/i);
    return m ? [m[1], m[2]] : [l];
  });
  // "(5 × 2 = 10)": the question is worth 10, each of its parts 2. OCR may read 5 as S.
  const NXM = /\(?\s*([0-9S]{1,2})\s*[x×X*]\s*(\d+(?:\.\d+)?)\s*=\s*(\d+(?:\.\d+)?)\s*\)?/;
  const partMarks = new Map<string, number>();
  const sectionRules: { count: number; section: string }[] = [];
  const out: DraftScheme = { instructions: [], questions: [], warnings: [], computedTotal: 0 };
  let section: string | null = null;
  let lastTop: DraftQuestion | null = null;
  let pendingOr = false;
  let orCount = 0;
  const choiceRules: { count: number; from: number; to: number }[] = [];
  let inInstructions = false;   // numbered lines under an "Instructions" heading are rules, not questions
  let anyOfAll: number | null = null; // "Attempt any TWO of the three questions"
  let lastQ: DraftQuestion | null = null; // last question or part, for marks printed on their own line
  // OCR often returns the right-hand marks column as a separate block after all the questions ("[10 marks] 5 5 …").
  const orphans: { v: number; q: boolean; after: DraftQuestion | null }[] = [];
  let ended = false;
  let eachQ: number | null = null, eachPart: number | null = null, equal = false;
  const BARE_MARKS = /^[\[(]?\s*(\d{1,2}(?:\.\d+)?)\s*(?:marks?|m)?\s*[\])]?$/i;
  const TRAIL_MARKS = /\s+[\[(]?\s*(\d{1,2}(?:\.\d+)?)\s*(?:marks?|m)?\s*[\])]?\s*$/i;

  for (const line of lines) {
    let m: RegExpMatchArray | null;
    // "Question 1   [10 marks]" heading (marks may be on this line or the next).
    if ((m = line.match(/^(?:question|ques\.?|prashn)\s*(?:no\.?\s*)?(\d{1,2})\b\s*[:.)-]?\s*(.*)$/i))) {
      inInstructions = false;
      const rest0 = m[2].trim();
      const nxmH = rest0.match(NXM);
      const rest = nxmH ? rest0.replace(NXM, "").trim() : rest0;
      const mk = nxmH ? ([, nxmH[3]] as unknown as RegExpMatchArray) : rest.match(/^[\[(]?\s*(\d+(?:\.\d+)?)\s*marks?\s*[\])]?$/i) || rest.match(MARK_RE);
      if (nxmH) partMarks.set(`Q${m[1]}`, Number(nxmH[2]));
      const q: DraftQuestion = { key: `Q${m[1]}`, number: `Q${m[1]}`, text: rest.replace(MARK_RE, "").replace(/^[\[(]?\s*\d+(?:\.\d+)?\s*marks?\s*[\])]?$/i, "").trim(), maxMarks: mk ? Number(mk[1]) : null, section, parentKey: null, choiceGroup: null, choiceCount: null };
      if (pendingOr && lastTop) { const g = lastTop.choiceGroup ?? `OR${++orCount}`; lastTop.choiceGroup = g; lastTop.choiceCount = 1; q.choiceGroup = g; q.choiceCount = 1; }
      pendingOr = false; out.questions.push(q); lastTop = q; lastQ = q; continue;
    }
    // Marks printed alone on a line ("5", "[10 marks]"): kept with their position and placed after reading the paper.
    if ((m = line.match(BARE_MARKS)) && Number(m[1]) <= 100 && (lastQ || out.questions.length)) {
      orphans.push({ v: Number(m[1]), q: /marks?/i.test(line), after: ended ? null : lastQ });
      continue;
    }
    if (/end\s+of\s+(the\s+)?(question\s+)?paper/i.test(line)) { ended = true; continue; }
    if (/^(general\s+)?instructions?\b[:：]?\s*$/i.test(line) || /\binstructions?\s*[:：]?\s*$/i.test(line) || /^instructions?\s*(to\s+candidates)?\s*[:：]/i.test(line)) { inInstructions = true; out.instructions.push(line); continue; }
    if ((m = line.match(/(?:attempt|answer)\s+any\s+(\w+)\s+(?:questions?\s+)?(?:from|of|in)\s+section\s*[-–:]?\s*([A-Z])\b/i))) {
      const c = NUM_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
      if (c) sectionRules.push({ count: c, section: m[2].toUpperCase() });
    }
    if ((m = line.match(/each\s+question\s+carr(?:y|ies)\s+(\d+(?:\.\d+)?)\s*marks?/i))) eachQ = Number(m[1]);
    if ((m = line.match(/(?:both|all|each|every)\s+(?:the\s+)?(?:sub-?\s?parts?|parts?|sub-?\s?questions?)\s+carr(?:y|ies)\s+(\d+(?:\.\d+)?)\s*marks?/i))) eachPart = Number(m[1]);
    if (/all\s+questions\s+carry\s+equal\s+marks/i.test(line)) equal = true;
    if ((m = line.match(/(?:attempt|answer)\s+any\s+(\w+)\s+(?:questions?\s+)?(?:of|from|out\s+of)\s+(?:the\s+)?(\w+)\s+questions?/i))) {
      const c = NUM_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
      if (c) anyOfAll = c;
    }
    if (inInstructions) {
      if (/^(section\s*[-–:]?\s*[A-Z]\b|part\s+[A-Z]\b)/i.test(line)) inInstructions = false;
      else { if (!/attempt\s+any\s+\w+\s+(?:questions?\s+)?(?:of|from|out\s+of)\s+(?:Q\.?\s*)?\d/i.test(line)) { out.instructions.push(line); continue; } }
    }
    if ((m = line.match(/^paper\s*code\s*[:：\-]\s*(\S+)/i)) && !out.subjectCode) out.subjectCode = m[1];
    if (!out.examination && /examination/i.test(line) && !/centre|center/i.test(line) && line.length < 90) out.examination = line;
    if ((m = line.match(/max(?:imum)?\.?\s*marks?\s*[:：\-]?\s*(\d+(?:\.\d+)?)/i))) { out.maxMarks = Number(m[1]); continue; }
    if ((m = line.match(/subject\s*code\s*[:：\-]\s*(\S+)/i))) out.subjectCode = m[1];
    if ((m = line.match(/subject\s*[:：\-]\s*(.+?)(?:\s+subject\s*code.*)?$/i))) { out.subject = m[1].trim(); continue; }
    if ((m = line.match(/^(?:name\s*of\s*)?examination\s*[:：\-]\s*(.+)$/i))) { out.examination = m[1].trim(); continue; }
    if ((m = line.match(/^section\s*[-–:]?\s*([A-Z])\b/i))) { section = m[1].toUpperCase(); continue; }
    if (/^or$/i.test(line)) { pendingOr = true; continue; }
    if ((m = line.match(/attempt\s+any\s+(\w+)\s+(?:questions?\s+)?(?:of|from|out\s+of)\s+(?:Q\.?\s*)?(\d+)\s*(?:to|-|–)\s*(?:Q\.?\s*)?(\d+)/i))) {
      const c = NUM_WORDS[m[1].toLowerCase()] ?? Number(m[1]);
      if (c) choiceRules.push({ count: c, from: Number(m[2]), to: Number(m[3]) });
      out.instructions.push(line);
      continue;
    }
    if ((m = line.match(/^(?:Q\.?\s*)?(\d{1,2})\s*[.):]\s*(.*)$/i)) || (m = line.match(/^Q(\d{1,2})\s*()$/i))) {
      const nxm = m[2].match(NXM);
      const body = nxm ? m[2].replace(NXM, "").trim() : m[2];
      const marks = nxm ? [, nxm[3]] as unknown as RegExpMatchArray : body.match(MARK_RE) || body.match(TRAIL_MARKS);
      const q: DraftQuestion = { key: `Q${m[1]}`, number: `Q${m[1]}`, text: body.replace(MARK_RE, "").replace(TRAIL_MARKS, "").trim(), maxMarks: marks ? Number(marks[1]) : null, section, parentKey: null, choiceGroup: null, choiceCount: null };
      if (nxm) partMarks.set(q.key, Number(nxm[2]));
      if (pendingOr && lastTop) {
        const g = lastTop.choiceGroup ?? `OR${++orCount}`;
        lastTop.choiceGroup = g; lastTop.choiceCount = 1; q.choiceGroup = g; q.choiceCount = 1;
      }
      pendingOr = false;
      out.questions.push(q);
      lastTop = q; lastQ = q;
      continue;
    }
    if (lastTop && (m = line.match(/^\(?([a-h]|i{1,3}|iv|v|vi)\)\s*(.*)$/i))) {
      const marks = m[2].match(MARK_RE) || m[2].match(TRAIL_MARKS);
      const part: DraftQuestion = { key: `${lastTop.key}${m[1].toLowerCase()}`, number: `${lastTop.number}(${m[1].toLowerCase()})`, text: m[2].replace(MARK_RE, "").replace(TRAIL_MARKS, "").trim(), maxMarks: marks ? Number(marks[1]) : null, section, parentKey: lastTop.key, choiceGroup: null, choiceCount: null };
      if (out.questions.some((x) => x.key === part.key)) continue;
      if (part.maxMarks == null && partMarks.has(lastTop.key)) part.maxMarks = partMarks.get(lastTop.key)!;
      // "(a) … OR (b) …" inside one question: the parts are alternatives — only the better one counts.
      if (pendingOr && lastQ && lastQ.parentKey === lastTop.key) {
        const g = lastQ.choiceGroup ?? `${lastTop.key}-OR`;
        lastQ.choiceGroup = g; lastQ.choiceCount = 1; part.choiceGroup = g; part.choiceCount = 1;
      }
      pendingOr = false;
      out.questions.push(part); lastQ = part;
      continue;
    }
    if (/instruction|note[:：]|all questions|time\s*[:：]/i.test(line)) out.instructions.push(line);
  }

  // Marks that came alone on a line. Printed beside each question, they follow it ("Q1 … [10 marks]", "(a) … 5");
  // when OCR returns the marks column as one block at the end, they are given out in order instead.
  if (orphans.length) {
    const inline = orphans.every((o) => o.after);
    const used = new Set<DraftQuestion>();
    let okInline = inline;
    if (inline) {
      const plan: [DraftQuestion, number][] = [];
      for (const o of orphans) {
        const a = o.after!;
        const top = a.parentKey ? out.questions.find((x) => x.key === a.parentKey) ?? null : a;
        const t = o.q && top && top.maxMarks == null && !used.has(top) ? top : a.maxMarks == null && !used.has(a) ? a : top && top.maxMarks == null && !used.has(top) ? top : null;
        if (!t) { okInline = false; break; }
        used.add(t); plan.push([t, o.v]);
      }
      if (okInline) for (const [t, v] of plan) t.maxMarks = v;
    }
    if (!okInline) {
      const missing = out.questions.filter((q) => q.maxMarks == null);
      const tq = orphans.filter((o) => o.q), tp = orphans.filter((o) => !o.q);
      const mTop = missing.filter((q) => !q.parentKey), mPart = missing.filter((q) => q.parentKey);
      if (tq.length && tq.length <= mTop.length && tp.length <= mPart.length && tq.length + tp.length === orphans.length && (tq.length === mTop.length || tp.length === mPart.length)) {
        mTop.forEach((q, k) => { if (tq[k]) q.maxMarks = tq[k].v; });
        mPart.forEach((q, k) => { if (tp[k]) q.maxMarks = tp[k].v; });
      } else if (orphans.length === missing.length) missing.forEach((q, k) => { q.maxMarks = orphans[k].v; });
    }
  }
  // Marks stated in the instructions: "Each question carries 10 marks", "both subparts carry 5 marks each".
  for (const q of out.questions) {
    if (q.maxMarks != null) continue;
    if (!q.parentKey && eachQ) q.maxMarks = eachQ;
    if (q.parentKey && eachPart) q.maxMarks = eachPart;
  }
  if (equal && out.maxMarks) {
    const tops = out.questions.filter((q) => !q.parentKey);
    const n = anyOfAll && tops.length > anyOfAll ? anyOfAll : tops.length;
    if (tops.length && tops.every((q) => q.maxMarks == null)) tops.forEach((q) => { q.maxMarks = Math.round((out.maxMarks! / n) * 100) / 100; });
  }
  // "Attempt any TWO of the three questions" → every top-level question is one choice group.
  if (anyOfAll && !choiceRules.length) {
    const tops = out.questions.filter((q) => !q.parentKey && !q.choiceGroup);
    if (tops.length > anyOfAll) for (const q of tops) { q.choiceGroup = "ANY"; q.choiceCount = anyOfAll; }
  }
  // "Attempt any N of Qa to Qb" → one choice group.
  // "Attempt any TWO questions from Section B": the questions of that section form one choice group.
  sectionRules.forEach((r) => {
    const tops = out.questions.filter((q) => !q.parentKey && q.section === r.section && !q.choiceGroup);
    if (tops.length > r.count) for (const q of tops) { q.choiceGroup = `SEC-${r.section}`; q.choiceCount = r.count; }
  });
  choiceRules.forEach((r, i) => {
    for (const q of out.questions) {
      const n = Number(q.number.replace(/\D.*$/, "").replace(/^Q/, "") || q.number.slice(1));
      if (!q.parentKey && n >= r.from && n <= r.to) { q.choiceGroup = `ANY${i + 1}`; q.choiceCount = r.count; }
    }
  });
  // A parent's marks are the sum of its parts when not printed.
  for (const q of out.questions.filter((x) => !x.parentKey)) {
    const kids = out.questions.filter((k) => k.parentKey === q.key);
    if (kids.length) {
      if (kids.some((k) => k.maxMarks == null)) continue; // filled in later (equal share / alternatives)
      // Alternative parts ("(a) OR (b)") count once: the question is worth what a student can score in its parts.
      const sum = attainableTotal(kids.map((k) => ({ id: k.key, maxMarks: k.maxMarks ?? 0, choiceGroup: k.choiceGroup, choiceCount: k.choiceCount })));
      if (q.maxMarks == null) q.maxMarks = sum;
      else if (Math.abs(q.maxMarks - sum) > 1e-9) out.warnings.push(`${q.number}: printed marks (${q.maxMarks}) differ from what its parts add up to (${sum}).`);
    }
  }
  return finish(out);
}

/** Warnings for missing marks and the total check, shared by every paper layout. */
function finish(out: DraftScheme): DraftScheme {
  for (const q of out.questions) if (q.maxMarks == null) out.warnings.push(`${q.number}: maximum marks could not be read.`);
  out.computedTotal = attainableTotal(out.questions.filter((q) => !q.parentKey).map((q) => ({ id: q.key, maxMarks: q.maxMarks ?? 0, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount })));
  if (out.maxMarks != null && Math.abs(out.maxMarks - out.computedTotal) > 1e-9) out.warnings.push(`The questions add up to ${out.computedTotal}, but the paper says Maximum Marks ${out.maxMarks}. Check the marks and choices.`);
  if (!out.questions.length) out.warnings.push("No questions were recognised. Add them by hand.");
  return out;
}

/** Highest total a student can reach, counting only `choiceCount` questions of each choice group. */
export function attainableTotal(tops: { id: string; maxMarks: number; choiceGroup?: string | null; choiceCount?: number | null }[]) {
  let total = 0;
  const groups = new Map<string, { count: number; marks: number[] }>();
  for (const q of tops) {
    if (q.choiceGroup) {
      const g = groups.get(q.choiceGroup) ?? { count: q.choiceCount ?? 1, marks: [] };
      g.marks.push(q.maxMarks); groups.set(q.choiceGroup, g);
    } else total += q.maxMarks;
  }
  for (const g of groups.values()) total += g.marks.sort((a, b) => b - a).slice(0, g.count).reduce((s, m) => s + m, 0);
  return Math.round(total * 100) / 100;
}
