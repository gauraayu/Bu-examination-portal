/**
 * Marks arithmetic shared by the browser (live totals) and the server (authoritative check).
 * - A question with parts scores the sum of its parts (for parts that are alternatives — "(a) OR (b)" — only the best).
 * - In a choice group only the best `choiceCount` answers count (internal choice / "attempt any N").
 * - Not-attempted questions score 0.
 */
import { attainableTotal } from "./qp-parse";

export type SchemeQ = { id: string; parentId: string | null; number: string; maxMarks: number; choiceGroup: string | null; choiceCount: number | null; orderIndex: number };
export type MarkIn = { questionId: string; marks: number | null; notAttempted?: boolean };

export function validateMark(q: SchemeQ, m: MarkIn, step: number): string | null {
  if (m.notAttempted || m.marks == null) return null;
  if (!Number.isFinite(m.marks) || m.marks < 0) return `${q.number}: marks cannot be negative.`;
  if (m.marks > q.maxMarks + 1e-9) return `${q.number}: maximum is ${q.maxMarks} marks.`;
  if (step > 0 && Math.abs(m.marks / step - Math.round(m.marks / step)) > 1e-6) return `${q.number}: marks must be in steps of ${step}.`;
  return null;
}

export function computeTotal(scheme: SchemeQ[], marks: MarkIn[]) {
  const byQ = new Map(marks.map((m) => [m.questionId, m]));
  const kids = (id: string) => scheme.filter((q) => q.parentId === id);
  const score = (q: SchemeQ): number => {
    const k = kids(q.id);
    if (k.length) {
      // Parts add up, except alternatives ("(a) OR (b)"): in each part group only the best N count.
      let t = 0; const g = new Map<string, SchemeQ[]>();
      for (const c of k) { if (c.choiceGroup) g.set(c.choiceGroup, [...(g.get(c.choiceGroup) ?? []), c]); else t += score(c); }
      for (const list of g.values()) t += [...list].map(score).sort((a, b) => b - a).slice(0, list[0].choiceCount ?? 1).reduce((a, b) => a + b, 0);
      return t;
    }
    const m = byQ.get(q.id);
    return m && !m.notAttempted && m.marks != null ? m.marks : 0;
  };
  const tops = scheme.filter((q) => !q.parentId).sort((a, b) => a.orderIndex - b.orderIndex);
  let total = 0;
  const counted = new Set<string>();
  const groups = new Map<string, SchemeQ[]>();
  for (const q of tops) {
    if (q.choiceGroup) groups.set(q.choiceGroup, [...(groups.get(q.choiceGroup) ?? []), q]);
    else { total += score(q); counted.add(q.id); }
  }
  for (const qs of groups.values()) {
    const best = [...qs].sort((a, b) => score(b) - score(a)).slice(0, qs[0].choiceCount ?? 1);
    for (const q of best) { total += score(q); counted.add(q.id); }
  }
  const leaves = scheme.filter((q) => !kids(q.id).length);
  const answered = leaves.filter((q) => { const m = byQ.get(q.id); return m && (m.notAttempted || m.marks != null); }).length;
  return { total: Math.round(total * 100) / 100, counted, answered, leaves: leaves.length, maxTotal: attainableTotal(tops) };
}
