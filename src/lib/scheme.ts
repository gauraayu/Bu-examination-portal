/** Marking-scheme checks shared by the review screen (live) and the server (authoritative). */
import { attainableTotal } from "./qp-parse";

export type SchemeRow = { key: string; parentKey?: string | null; number: string; text?: string | null; maxMarks: number; section?: string | null; choiceGroup?: string | null; choiceCount?: number | null };

/** Validates a marking scheme and returns readable problems (empty = valid). */
export function schemeProblems(qs: SchemeRow[], maxMarks: number, examMax: number) {
  const p: string[] = [];
  const nums = new Set<string>();
  for (const q of qs) { if (nums.has(q.number)) p.push(`Question number ${q.number} is used twice.`); nums.add(q.number); }
  for (const q of qs) {
    const kids = qs.filter((k) => k.parentKey === q.key);
    if (kids.length) {
      const s = attainableTotal(kids.map((k) => ({ id: k.key, maxMarks: k.maxMarks, choiceGroup: k.choiceGroup ?? undefined, choiceCount: k.choiceCount ?? undefined })));
      const alt = kids.some((k) => k.choiceGroup);
      if (Math.abs(s - q.maxMarks) > 1e-6) p.push(`${q.number}: ${alt ? "the parts a student can answer add up" : "parts add up"} to ${s}, but the question carries ${q.maxMarks}.`);
    }
    else if (q.maxMarks <= 0) p.push(`${q.number}: maximum marks are missing.`);
    if (q.parentKey && !qs.some((x) => x.key === q.parentKey)) p.push(`${q.number}: parent question not found.`);
  }
  const groups = new Map<string, typeof qs>();
  for (const q of qs.filter((x) => x.choiceGroup)) { const k = `${q.parentKey ?? ""}|${q.choiceGroup}`; groups.set(k, [...(groups.get(k) ?? []), q]); }
  for (const [gk, list] of groups) {
    const g = gk.split("|")[1];
    const cnt = list[0].choiceCount ?? 1;
    if (list.length < 2) p.push(`Choice group ${g} needs at least two questions.`);
    if (cnt >= list.length) p.push(`Choice group ${g}: "attempt ${cnt}" must be fewer than its ${list.length} questions.`);
    if (list.some((q) => q.maxMarks !== list[0].maxMarks)) p.push(`Choice group ${g}: alternative questions should carry equal marks.`);
  }
  const total = attainableTotal(qs.filter((q) => !q.parentKey).map((q) => ({ id: q.key, maxMarks: q.maxMarks, choiceGroup: q.choiceGroup ?? undefined, choiceCount: q.choiceCount ?? undefined })));
  if (Math.abs(total - maxMarks) > 1e-6) p.push(`The questions a student can attempt add up to ${total}, but the paper's maximum marks are ${maxMarks}.`);
  void examMax; // a different examination maximum is not an error: it is updated to the paper's when the scheme is verified
  return p;
}

type FillRow = { key: string; parentKey?: string | null; number: string; maxMarks: number | null; choiceGroup?: string | null; choiceCount?: number | null };
/**
 * Fills marks that the paper makes clear but that were not read next to every question:
 *  • a question without marks whose parts all have marks → the sum of its parts;
 *  • parts without marks under a question with marks → the question's remaining marks, split equally;
 *  • a question without marks in an OR / "attempt any" group whose other questions agree → the same marks.
 * Returns the filled rows and a note for every value filled, so the reviewer can see what was assumed.
 */
export function autofillMarks<T extends FillRow>(rows: T[]): { rows: T[]; notes: string[] } {
  const out = rows.map((r) => ({ ...r }));
  const notes: string[] = [];
  const has = (r: FillRow) => r.maxMarks != null && r.maxMarks > 0;
  for (let pass = 0; pass < 2; pass++) {
    for (const q of out.filter((r) => !r.parentKey)) {
      const kids = out.filter((k) => k.parentKey === q.key);
      if (!kids.length) continue;
      if (!has(q) && kids.every(has)) {
        const alt = kids.some((k) => k.choiceGroup);
        q.maxMarks = attainableTotal(kids.map((k) => ({ id: k.key, maxMarks: k.maxMarks ?? 0, choiceGroup: k.choiceGroup, choiceCount: (k as { choiceCount?: number | null }).choiceCount })));
        notes.push(`${q.number}: ${q.maxMarks} marks (${alt ? "its parts are alternatives — only one is answered" : "sum of its parts"}).`);
      }
      const missing = kids.filter((k) => !has(k));
      // Alternative parts ("(a) OR (b)") each carry the question's full marks.
      if (has(q) && missing.length && missing.every((k) => k.choiceGroup) && kids.every((k) => k.choiceGroup)) {
        for (const k of missing) k.maxMarks = q.maxMarks;
        notes.push(`${missing.map((k) => k.number).join(", ")}: ${q.maxMarks} marks each (alternatives of ${q.number}).`);
      } else if (has(q) && missing.length) {
        const left = (q.maxMarks ?? 0) - kids.filter(has).reduce((a, k) => a + (k.maxMarks ?? 0), 0);
        if (left > 0) {
          const each = Math.round((left / missing.length) * 100) / 100;
          for (const k of missing) k.maxMarks = each;
          notes.push(`${missing.map((k) => k.number).join(", ")}: ${each} marks each (${q.number}'s ${q.maxMarks} marks shared equally).`);
        }
      }
    }
    const groups = new Map<string, T[]>();
    for (const q of out.filter((r) => !r.parentKey && r.choiceGroup)) groups.set(q.choiceGroup!, [...(groups.get(q.choiceGroup!) ?? []), q]);
    for (const list of groups.values()) {
      const known = [...new Set(list.filter(has).map((q) => q.maxMarks))];
      if (known.length === 1) for (const q of list.filter((x) => !has(x))) { q.maxMarks = known[0]; notes.push(`${q.number}: ${known[0]} marks (same as the other questions it is an alternative to).`); }
    }
  }
  return { rows: out, notes };
}

