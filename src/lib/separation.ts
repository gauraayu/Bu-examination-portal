/**
 * Bulk-scan separation: which pages belong to which answer sheet.
 *
 * Rule (as the university works): a sheet starts at a cover page, or at the first page that carries a
 * DIFFERENT student's name / roll number than the sheet before it. Every page after that — however
 * many — belongs to the same student until another student's details appear. Pages carrying the SAME
 * student's details again (name written on every page) stay in that student's sheet.
 *
 * Only details that match a student of the section can split a sheet on their own; an unrecognised
 * name/roll on an inner page is flagged for checking instead (an OCR misread must never cut a copy in two).
 */
import { nameSimilarity, normId, type CoverAnalysis, type CoverFields } from "./cover";
import type { Box, OcrLine } from "./ocr/types";

export type SepStudent = { id: string; name: string; rollNo: string; enrollmentNo: string };
export type SepPage = { pageNo: number; analysis: CoverAnalysis | null; lines: OcrLine[] };
export type Identity = { studentId: string | null; key: string; fields: CoverFields; boxes: Box[]; how: string };
export type SepGroup = { pages: number[]; cover: CoverAnalysis | null; startedBy: "cover" | "student-change" | "start" };

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Who a page belongs to, if it shows a student's details (labelled fields, or a known name / roll near the top). */
export function identify(p: SepPage, students: SepStudent[]): Identity | null {
  const a = p.analysis;
  const id = a?.fields.rollNo?.value ?? a?.fields.enrollmentNo?.value;
  if (id) {
    const st = students.find((s) => normId(s.rollNo) === normId(id) || normId(s.enrollmentNo) === normId(id));
    return { studentId: st?.id ?? null, key: st ? `S:${st.id}` : `R:${normId(id)}`, fields: {}, boxes: [], how: "roll number" };
  }
  if (a?.fields.name?.value) {
    const best = students.map((s) => ({ s, sim: nameSimilarity(a.fields.name!.value, s.name) })).sort((x, y) => y.sim - x.sim)[0];
    const st = best && best.sim >= 0.85 ? best.s : null;
    return { studentId: st?.id ?? null, key: st ? `S:${st.id}` : `N:${a.fields.name.value.toLowerCase()}`, fields: {}, boxes: [], how: "name" };
  }
  // Unlabelled: a student's name or roll number written at the top of the page.
  for (const l of p.lines.filter((x) => x.y < 0.3)) {
    const lw = words(l.text);
    for (const s of students) {
      if (normId(s.rollNo).length >= 5 && normId(l.text).includes(normId(s.rollNo))) {
        return { studentId: s.id, key: `S:${s.id}`, fields: { rollNo: { value: s.rollNo, conf: l.conf * 0.9, box: { x: l.x, y: l.y, w: l.w, h: l.h } } }, boxes: [{ x: l.x, y: Math.max(0, l.y - 0.006), w: Math.min(1 - l.x, Math.max(l.w, 0.3)), h: l.h + 0.012 }], how: "roll number at the top" };
      }
      const k = words(s.name).length;
      if (k < 2) continue;
      for (let i = 0; i + k <= lw.length; i++) {
        const win = lw.slice(i, i + k).join(" ");
        if (nameSimilarity(win, s.name) >= 0.9) {
          return { studentId: s.id, key: `S:${s.id}`, fields: { name: { value: win, conf: l.conf * 0.85, box: { x: l.x, y: l.y, w: l.w, h: l.h } } }, boxes: [{ x: l.x, y: Math.max(0, l.y - 0.006), w: Math.min(1 - l.x, Math.max(l.w, 0.3)), h: l.h + 0.012 }], how: "name at the top" };
        }
      }
    }
  }
  return null;
}

export function separate(pages: SepPage[], students: SepStudent[]): { groups: SepGroup[]; identities: Map<number, Identity> } {
  const groups: SepGroup[] = [];
  const identities = new Map<number, Identity>();
  let cur: string | null = null; // key of the student of the sheet being built
  for (const p of pages) {
    const a = p.analysis;
    const who = identify(p, students);
    if (who) identities.set(p.pageNo, who);
    const anotherKnownStudent = !!who?.studentId && !!cur && who.key !== cur;
    if (a?.isCover || !groups.length || anotherKnownStudent) {
      const synthetic: CoverAnalysis | null = a?.isCover ? a : who ? { score: a?.score ?? 0, isCover: false, possibleCover: false, signals: [...(a?.signals ?? []), `another student's ${who.how}`], fields: { ...(a?.fields ?? {}), ...who.fields }, identityBoxes: [...(a?.identityBoxes ?? []), ...who.boxes], pageLabel: a?.pageLabel } : null;
      groups.push({ pages: [p.pageNo], cover: synthetic, startedBy: a?.isCover ? "cover" : anotherKnownStudent ? "student-change" : "start" });
      cur = who?.key ?? null;
    } else {
      const g = groups[groups.length - 1];
      g.pages.push(p.pageNo);
      // The sheet had no details yet (e.g. a blank first page) — take them from this page.
      if (!cur && who) {
        cur = who.key;
        if (!g.cover) g.cover = { score: a?.score ?? 0, isCover: false, possibleCover: false, signals: [`student's ${who.how} on page ${g.pages.length}`], fields: { ...(a?.fields ?? {}), ...who.fields }, identityBoxes: who.boxes, pageLabel: a?.pageLabel };
      }
    }
  }
  return { groups, identities };
}
