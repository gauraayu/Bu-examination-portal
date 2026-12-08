/**
 * Reads the examination, subject and section from the text of a question paper or an answer-sheet cover,
 * and picks the matching option from the batches this user may create. Pure function — no database, no OCR.
 */
export type TargetOptions = { exams: { id: string; name: string; course?: string; semester?: number; subjects: { id: string; label: string; code?: string; name?: string }[]; sections: { id: string; label: string }[] }[] };
export type DetectedTarget = { examId: string; examSubjectId: string | null; sectionId: string | null; found: string[] } | null;

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w.length >= 2);
const STOP = new Set(["of", "the", "and", "examination", "exam", "for", "in"]);

export function detectTarget(text: string, opts0: TargetOptions, coverSubjectCode?: string | null, paper?: { course?: string; semester?: number } | null): DetectedTarget {
  // When the paper names its course and semester ("M.Sc. … Second Semester"), only examinations of that course and
  // semester can match — a B.Sc. Semester III examination never takes an M.Sc. Second Semester paper.
  const cn = (c?: string) => (c ?? "").toUpperCase().replace(/[^A-Z]/g, "").replace(/SE$/, "SC");
  const opts = { exams: opts0.exams.filter((e) => (!paper?.course || !e.course || cn(e.course) === cn(paper.course) || cn(e.course).startsWith(cn(paper.course))) && (!paper?.semester || !e.semester || e.semester === paper.semester)) };
  const T = norm(text);
  const tw = new Set(words(text));
  let best: { score: number; examId: string; esId: string | null; found: string[]; subjScore: number } | null = null;
  for (const e of opts.exams) {
    const ew = words(e.name).filter((w) => !STOP.has(w));
    const examHits = ew.filter((w) => tw.has(w) || (w.length >= 3 && T.includes(norm(w)))).length;
    const examScore = ew.length ? examHits / ew.length : 0;
    for (const s of e.subjects) {
      const code = s.code ?? /\(([^)]+)\)/.exec(s.label)?.[1] ?? "";
      const name = s.name ?? s.label.replace(/\s*\(.*$/, "");
      const found: string[] = [];
      let subj = 0;
      if (code && norm(code).length >= 3 && (T.includes(norm(code)) || (coverSubjectCode && norm(coverSubjectCode) === norm(code)))) { subj += 10; found.push(`subject code ${code}`); }
      const nw = words(name).filter((w) => !STOP.has(w));
      if (nw.length && nw.every((w) => tw.has(w))) { subj += 5; found.push(`subject name "${name}"`); }
      if (!subj) continue;
      const score = subj + examScore * 4;
      if (!best || score > best.score) best = { score, examId: e.id, esId: s.id, found: examHits >= 2 ? [...found, `examination "${e.name}"`] : found, subjScore: subj };
    }
  }
  if (!best) {
    // No subject found — still choose the examination if its name is clearly on the page.
    let ex: { id: string; name: string; r: number } | null = null;
    for (const e of opts.exams) {
      const ew = words(e.name).filter((w) => !STOP.has(w));
      const r = ew.length ? ew.filter((w) => tw.has(w)).length / ew.length : 0;
      if (r >= 0.6 && (!ex || r > ex.r)) ex = { id: e.id, name: e.name, r };
    }
    return ex ? { examId: ex.id, examSubjectId: null, sectionId: null, found: [`examination "${ex.name}"`] } : null;
  }
  const exam = opts.exams.find((e) => e.id === best!.examId)!;
  let sectionId: string | null = null;
  const m = /\bsec(?:tion|\.)?\s*[:\-–.]?\s*([A-Z])\b/i.exec(text);
  if (m) {
    const sec = exam.sections.find((s) => new RegExp(`Section\\s+${m[1]}$`, "i").test(s.label));
    if (sec) { sectionId = sec.id; best.found.push(`section ${m[1].toUpperCase()}`); }
  }
  if (!sectionId && exam.sections.length === 1) sectionId = exam.sections[0].id;
  return { examId: best.examId, examSubjectId: best.esId, sectionId, found: best.found };
}

/** Subject code and name printed on a question paper / cover ("Subject Code: PHY-302", "Subject: Organic Chemistry"). */
export function extractSubject(text: string): { code: string | null; name: string | null } {
  const code = /\b(?:subject|paper|course)\s*(?:code|no\.?|number)\s*[:\-–.]?\s*([A-Z]{2,6}\s?[-/]?\s?\d{2,4}[A-Z]?)\b/i.exec(text)?.[1]
    ?? /\b([A-Z]{2,5}-\d{3}[A-Z]?)\b/.exec(text)?.[1] ?? null;
  const name = /\b(?:subject|paper)(?:\s*name)?\s*[:\-–]\s*([A-Za-z][A-Za-z &().,'-]{2,60})/i.exec(text)?.[1] ?? null;
  const cleanName = name?.replace(/\s*(?:subject|paper)?\s*code.*$/i, "").replace(/[\s.,:-]+$/, "").trim() || null;
  return { code: code ? code.toUpperCase().replace(/\s+/g, "").replace(/(\D)(\d)/, (m, a, b) => (a === "-" || a === "/" ? m : `${a}-${b}`)) : null, name: cleanName && cleanName.length >= 3 ? cleanName : null };
}
