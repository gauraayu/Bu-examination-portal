/**
 * Question papers laid out in parts, as many Barkatullah University colleges print them:
 *
 *   Part I (10 Marks)
 *   Q.1 (A) Multiple Choice Questions (1 Marks X 5 Questions = 5 Marks)   (i) … (v)
 *   Q.1 (B) Small Answers (1 Marks X 5 Questions = 5 Marks)               (i) … (v)
 *   Part II  Attempt Any Four Questions (6 Marks X 5 Questions = 30 Marks)   Q.1 … Q.6
 *   Part III Attempt Any Two Questions (10 Marks X 2 Questions = 20 Marks)   Q.1 … Q.3
 *
 * Question numbers start again in every part, marks are printed once per part ("6 Marks X 5 Questions"),
 * and every line is often followed by its Hindi translation. Returns null for papers in another layout.
 */
import type { DraftQuestion, DraftScheme } from "./qp-parse";

const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
const ROMAN_PART: Record<string, string> = { i: "I", ii: "II", iii: "III", iv: "IV", v: "V", "1": "I", "2": "II", "3": "III", "4": "IV", "5": "V", l: "I", il: "II", ll: "II", lll: "III", iil: "III" };
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
// "6 Marks X 5 Questions = 30 Marks", "(1 Mark x 5 Questions=5 Marks)", OCR "Qusstions"
const SPEC = /(\d+(?:\.\d+)?)\s*marks?\s*[xX×*]\s*(\d+)\s*q\w*?(?:\s*=\s*(\d+(?:\.\d+)?))?/i;
const VERB = /^(explain|write|differentiate|define|describe|discuss|compare|what|how|why|list|state|draw|give|distinguish|elaborate|illustrate|enumerate|derive|prove|solve|find|calculate|evaluate|show|mention|name)\b/i;

const devanagari = (s: string) => (s.match(/[ऀ-ॿ]/g) ?? []).length;
/** English half of "What is UNIX? / UNIX क्या है?"; null for a line that is only the Hindi translation. */
function english(line: string): string | null {
  // "What is UNIX? / UNIX क्या है?" — the part after " / " is the translation (Devanagari, or OCR noise of it).
  const cut = line.indexOf(" / ");
  const en = (cut >= 8 ? line.slice(0, cut) : line).trim();
  const letters = (en.match(/[A-Za-zऀ-ॿ]/g) ?? []).length || 1;
  return devanagari(en) / letters > 0.4 ? null : en;
}

export function parsePartFormat(text: string): DraftScheme | null {
  // OCR word lists come back with spaced punctuation ("B . C . A ( cc )"): tidy it first.
  const raw = text.split(/\n+/).map((l) => l.replace(/[‐-―−]/g, "-").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/\s+([.,;:?!])/g, "$1").replace(/([A-Za-z])\.\s+(?=[A-Z]\b)/g, "$1.").replace(/\s{2,}/g, " ").trim()).filter(Boolean);
  const partCount = raw.filter((l) => /^part\s*[-–:]?\s*(?:I{1,3}V?|IV|V|[1-5])\b/i.test(l)).length;
  if (partCount < 2 || !raw.some((l) => SPEC.test(l))) return null;

  const out: DraftScheme = { instructions: [], questions: [], warnings: [], computedTotal: 0 };
  type Part = { name: string; pk: string; each: number | null; count: number | null; anyN: number | null; tops: DraftQuestion[] };
  const parts: Part[] = [];
  let part: Part | null = null;
  let top: DraftQuestion | null = null;      // Q.n of the current part
  let group: { q: DraftQuestion; each: number | null } | null = null; // Q.1 (A) / (B) with (i)…(v)
  const groupSpec = new Map<string, number>(); // "Q.1 (A) … (1 Marks X 5 Questions)" read before the group itself
  let orphans: string[] = [];                  // unnumbered English question lines (a handwritten tick hid "Q.3")
  const add = (q: DraftQuestion) => { out.questions.push(q); return q; };
  // Unnumbered question lines left at the end of a part (their "Q.2", "Q.3" hidden by a tick) become the next questions.
  const flush = () => {
    if (!part || group) { orphans = []; return; }
    let n = part.tops.length ? Number(part.tops[part.tops.length - 1].key.replace(/^.*Q/, "")) : 0;
    while (orphans.length) { const t = newTop(++n, orphans.shift()!); if (!part.tops.includes(t)) part.tops.push(t); }
  };
  const newTop = (n: number, body: string) => {
    const p = part!;
    const key = `${p.pk}Q${n}`;
    const found = out.questions.find((q) => q.key === key);
    if (found) { if (!found.text && body) found.text = body; return found; }
    return add({ key, number: `${p.pk}-Q${n}`, text: body, maxMarks: p.each, section: p.name, parentKey: null, choiceGroup: null, choiceCount: null });
  };

  for (const line0 of raw) {
    const line = english(line0);
    if (line == null || !line) continue;
    let m: RegExpMatchArray | null;
    if (!out.maxMarks && (m = line.match(/max(?:imum)?\.?\s*marks?\s*[:：\-]?\s*(\d+(?:\.\d+)?)/i))) { out.maxMarks = Number(m[1]); continue; }
    if (!part && !out.examination && /\b(B\.?\s?C\.?\s?A|B\.?\s?Sc|B\.?\s?Com|B\.?\s?A|M\.?\s?Sc|M\.?\s?A|M\.?\s?Com|BBA|MBA|PGDCA|DCA)\b.*\bsem/i.test(line)) { out.examination = line; continue; }
    if (!part && !out.subject && /^[A-Z][A-Z &+().-]{2,40}$/.test(line) && !/^(MST|NOTE|TIME|PART)/.test(line) && !/marks/i.test(line)) { out.subject = line.trim(); continue; }
    if ((m = line.match(/^part\s*[-–:]?\s*(I{1,3}V?|IV|V|[1-5]|[Il]{1,3})\b(.*)$/i))) {
      const pk = ROMAN_PART[m[1].toLowerCase()] ?? m[1].toUpperCase();
      flush();
      part = { name: `Part ${pk}`, pk, each: null, count: null, anyN: null, tops: [] };
      parts.push(part); top = null; group = null; orphans = [];
      const rest = m[2].match(SPEC);
      if (rest) { part.each = Number(rest[1]); part.count = Number(rest[2]); }
      continue;
    }
    if (!part) { if (/^\(?[ivx]+\)/i.test(line) || /^note/i.test(line)) out.instructions.push(line); continue; }
    const spec = line.match(SPEC);
    const any = line.match(/attempt\s+any\s+(\w+)/i);
    // "(A) Multiple choice questions …" on its own line: group A of question 1.
    const gm = line.match(/^\(\s*([A-F])\s*\)\s*(.*)$/);
    if (gm) {
      const t: DraftQuestion = top ?? newTop(1, "");
      top = t; if (!part.tops.includes(t)) part.tops.push(t);
      const key = `${t.key}${gm[1]}`;
      let gq = out.questions.find((q) => q.key === key);
      if (!gq) gq = add({ key, number: `${t.number}(${gm[1]})`, text: gm[2].trim(), maxMarks: null, section: part.name, parentKey: t.key, choiceGroup: null, choiceCount: null });
      group = { q: gq, each: groupSpec.get(key) ?? (spec ? Number(spec[1]) : null) };
      continue;
    }
    const qm = line.replace(/^([_\-–~.\s]*)Qt\b/, "$1Q1").match(/^[_\-–~.\s]*Q\s*[.\-]?\s*([0-9lI|]{1,2})\s*[.:\-–)]*\s*(?:\(\s*([A-Z])\s*\))?\s*[.:\-–]*\s*(.*)$/);
    if (qm && qm[2]) {
      // Q.1 (A) …: a group of short items inside question 1 of this part.
      const n = Number(qm[1].replace(/[lI|]/g, "1"));
      const t = newTop(n, "");
      top = t;
      const key = `${t.key}${qm[2]}`;
      let gq = out.questions.find((q) => q.key === key);
      const each = spec ? Number(spec[1]) : groupSpec.get(key) ?? null;
      if (spec) groupSpec.set(key, Number(spec[1]));
      const body = qm[3].replace(/\(?\s*\d+(?:\.\d+)?\s*marks?\s*[xX×*].*$/i, "").trim();
      if (!gq) gq = add({ key, number: `${t.number}(${qm[2]})`, text: body, maxMarks: null, section: part.name, parentKey: t.key, choiceGroup: null, choiceCount: null });
      else if (!gq.text && body) gq.text = body;
      group = { q: gq, each };
      continue;
    }
    if (spec && !qm) {
      part.each = Number(spec[1]); part.count = Number(spec[2]);
      if (any) part.anyN = NUM_WORDS[any[1].toLowerCase()] ?? (Number(any[1]) || null);
      for (const q of part.tops) if (q.maxMarks == null) q.maxMarks = part.each;
      continue;
    }
    if (any) { part.anyN = NUM_WORDS[any[1].toLowerCase()] ?? (Number(any[1]) || null); continue; }
    if (qm) {
      const n = Number(qm[1].replace(/[lI|]/g, "1"));
      // Numbers skipped because a tick or circle hid them: give them the unnumbered lines seen since the last question.
      const last = part.tops.length ? Number(part.tops[part.tops.length - 1].key.replace(/^.*Q/, "")) : 0;
      for (let k = last + 1; k < n && orphans.length; k++) part.tops.push(newTop(k, orphans.shift()!));
      orphans = [];
      group = null;
      top = newTop(n, qm[3].replace(/^[\s~_\-–.:]+/, "").trim());
      if (!part.tops.includes(top)) part.tops.push(top);
      continue;
    }
    let rm = line.match(/^\(?\s*(i{1,3}|iv|vi{0,3}|ix|x)\s*\)\s*(.*)$/i);
    // OCR reads "(i)" as "(3)" or "(1)": inside a group it is the next item.
    const dm = group && !rm ? line.match(/^\(\s*[0-9lI|]\s*\)\s*(.+)$/) : null;
    if (dm && group) { const used = out.questions.filter((q) => q.parentKey === group!.q.key).length; const rn = Object.keys(ROMAN)[used] ?? `${used + 1}`; rm = [line, rn, dm[1]] as unknown as RegExpMatchArray; }
    if (rm && (group || top)) {
      const parent = group?.q ?? top!;
      let key = `${parent.key}-${rm[1].toLowerCase()}`;
      // The same item number twice in a group (OCR read "(ii)" as "(i)"): it is the next item.
      if (group && out.questions.some((q) => q.key === key)) {
        const used = new Set(out.questions.filter((q) => q.parentKey === parent.key).map((q) => q.key));
        const rn = Object.keys(ROMAN).find((k) => !used.has(`${parent.key}-${k}`));
        if (rn) { key = `${parent.key}-${rn}`; rm = [line, rn, rm[2]] as unknown as RegExpMatchArray; }
      }
      if (!out.questions.some((q) => q.key === key)) add({ key, number: `${parent.number}(${rm[1].toLowerCase()})`, text: rm[2].trim(), maxMarks: group?.each ?? null, section: part.name, parentKey: parent.key, choiceGroup: null, choiceCount: null });
      continue;
    }
    if (/^[A-D]\s*\)/.test(line)) continue; // answer options of a multiple-choice item
    const body = line.replace(/^[_\-–~.\s]*/, "");
    const tail = body.match(/^\S{1,4}\s+(.*)$/)?.[1] ?? "";
    if (VERB.test(body)) orphans.push(body); else if (VERB.test(tail)) orphans.push(tail);
  }
  flush();
  // Lines after the last numbered question of a part ("Q.1" hidden right at the start).
  for (const p of parts) {
    const firstN = p.tops.length ? Number(p.tops[0].key.replace(/^.*Q/, "")) : 0;
    if (firstN > 1) out.warnings.push(`${p.name}: question${firstN > 2 ? "s" : ""} 1${firstN > 2 ? `–${firstN - 1}` : ""} could not be read — check the questions of this part.`);
  }

  // Nested items: flatten groups so every leaf hangs off a top question (two levels, like the rest of the portal).
  for (const g of out.questions.filter((q) => q.parentKey && out.questions.some((k) => k.parentKey === q.key))) {
    const kids = out.questions.filter((k) => k.parentKey === g.key);
    for (const k of kids) k.parentKey = g.parentKey;
    out.questions.splice(out.questions.indexOf(g), 1);
  }
  // Marks and choices per part.
  for (const p of parts) {
    const tops = out.questions.filter((q) => !q.parentKey && q.section === p.name);
    for (const q of tops) {
      const kids = out.questions.filter((k) => k.parentKey === q.key);
      if (kids.length && kids.every((k) => k.maxMarks != null)) q.maxMarks = kids.reduce((s, k) => s + (k.maxMarks ?? 0), 0);
      else if (q.maxMarks == null && p.each != null && !kids.length) q.maxMarks = p.each;
    }
    // "Attempt any N" decides how many answers count; without it, the count in the marks line ("6 Marks X 5 Questions").
    const choose = p.anyN ?? p.count;
    if (choose && tops.length > choose) for (const q of tops) { q.choiceGroup = `PART-${p.pk}`; q.choiceCount = choose; }
    if (p.anyN && p.count && p.anyN !== p.count) out.warnings.push(`${p.name}: "attempt any ${p.anyN}" is used (best ${p.anyN} answers count), but the marks line counts ${p.count} questions (${p.each} × ${p.count}). Check this part.`);
  }
  return out;
}
