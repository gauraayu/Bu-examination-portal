/**
 * Question papers organised in sections whose marks are printed once per section, often bilingual (Hindi + English):
 *
 *   खण्ड 'अ' / Section A  (Very Short Answer Type Questions)   5×1=5
 *   नोट : किन्हीं पाँच प्रश्नों के उत्तर दीजिए … / Attempt any five questions. All questions carry equal marks.
 *   1. कृषि-जैव विविधता क्या है ?   What is agro-biodiversity ?
 *
 * Rules (no paper-specific values):
 *  • Hindi and English versions of a question, a section heading or an instruction are one record.
 *  • Question numbers run on through the paper; OCR slips in a number ("l." "40." "i6." "9.") are repaired from the
 *    expected sequence. A number skipped by OCR becomes a placeholder question (flagged), never silently lost.
 *  • "N × M = T" gives the questions to attempt (N) and marks per question (M); "attempt any N" and "all questions
 *    carry equal marks" are understood in English and Hindi. A section without readable marks is worked out from the
 *    printed maximum only when every other section is known (and flagged).
 *  • Lines repeated on many pages (footers, paper code, scanner watermark), page numbers and "P.T.O." are ignored.
 *  • Sub-parts without their own marks stay inside the question text (the question keeps its marks; no split is invented).
 */
import type { DraftQuestion, DraftScheme } from "./qp-parse";

export type PaperMeta = {
  paperCode?: string; additionalCode?: string; course?: string; category?: string; examType?: string; year?: string;
  semester?: string; title?: string; durationHours?: number; totalQuestions?: number; printedPages?: number;
};

const HINDI_NUM: Record<string, number> = { "एक": 1, "दो": 2, "तीन": 3, "चार": 4, "पाँच": 5, "पांच": 5, "छः": 6, "छह": 6, "सात": 7, "आठ": 8, "नौ": 9, "दस": 10 };
const EN_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const LOOK: Record<string, string> = { l: "1", I: "1", i: "1", "|": "1", "!": "1", U: "1", u: "1", O: "0", o: "0", S: "5", s: "5", Z: "2", z: "2", B: "8", g: "9" };
const dev = (s: string) => (s.match(/[ऀ-ॿ]/g) ?? []).length;
const latin = (s: string) => (s.match(/[A-Za-z]/g) ?? []).length;
const isHindi = (s: string) => dev(s) > latin(s);
const norm = (s: string) => s.replace(/\d+/g, "#").replace(/[^A-Za-z#ऀ-ॿ]/g, "").toLowerCase();

/** "5×1=5", OCR "5)0-5", "5 x 4 = 20": questions to attempt and marks each (checked: N × M must equal T). */
export function marksExpr(line: string): { n: number; each: number; total: number } | null {
  // Strict "5×1=5" first; then a loose form for OCR damage ("5)0-5", "5 . ] 5 - 5") on short heading lines only.
  const m = line.match(/(\d{1,2})\s*[x×X*)✕]\s*(\d{1,2}(?:\.\d+)?)?\s*[=\-–]\s*(\d{1,3})\b/)
    ?? (line.length < 70 ? line.match(/(\d{1,2})\s*[.,\])x×X*✕\s]{1,6}(\d{1,2})?\s*[=\-–]\s*(\d{1,3})\s*$/) : null);
  if (!m) return null;
  const n = Number(m[1]), t = Number(m[3]);
  let each = m[2] != null ? Number(m[2]) : NaN;
  if (!(n > 0) || !(t > 0)) return null;
  if (!(each > 0) || Math.abs(n * each - t) > 1e-9) { if (t % n !== 0) return null; each = t / n; }
  return { n, each, total: t };
}

function attemptAny(line: string): number | null {
  let m = line.match(/attempt\s+any\s+(\w+)/i);
  if (m) return EN_NUM[m[1].toLowerCase()] ?? (Number(m[1]) || null);
  m = line.match(/किन्हीं\s+(\S+)\s+प्रश्न/);
  if (m) return HINDI_NUM[m[1]] ?? (Number(m[1]) || null);
  return null;
}

export function parseSectionedPaper(text: string): (DraftScheme & { meta: PaperMeta }) | null {
  const raw = text.split(/\n+/).map((l) => l.replace(/[‐-―−]/g, "-").replace(/\s{2,}/g, " ").trim()).filter(Boolean);
  // Footers and watermarks: lines whose letters repeat on 3+ pages.
  const freq = new Map<string, number>();
  for (const l of raw) { const k = norm(l); if (k.length >= 4) freq.set(k, (freq.get(k) ?? 0) + 1); }
  // Only lines with a number (page footers "N-EB-182(TR) 4", "(5-N26-02/21)") count as repeated footers: a repeated
  // instruction ("Attempt any five questions") is content, not a footer.
  const footers = [...freq.entries()].filter(([k, n]) => n >= 3 && k.length >= 5 && k.includes("#")).map(([k]) => k);
  // A marks line ("5×1=5") or a question number on its own line ("4.") has no letters but is content, not noise.
  const keep = (l: string) => !!marksExpr(l) || /^\s*[0-9lI|]{1,3}\s*[.,)]\s*$/.test(l);
  const junk = (l: string) => !keep(l) && (footers.some((k) => norm(l).includes(k)) || /scanned\s+with/i.test(l) || /^p\.?\s*t\.?\s*o\.?$/i.test(l) || /^[\d\s|°.,\-~'"‘’*o%]+$/.test(l) || /^[^A-Za-zऀ-ॿ]*$/.test(l));
  const lines = raw.filter((l) => !junk(l));

  const sectionHeads = lines.filter((l) => /^section\s*[-–:]?\s*['‘’"]?[A-H]\b/i.test(l) || /^खण्ड|^खंड/.test(l));
  if (new Set(sectionHeads.filter((l) => /^section/i.test(l)).map((l) => l.toUpperCase())).size < 2 && sectionHeads.length < 4) return null;

  const meta: PaperMeta = {};
  const out: DraftScheme & { meta: PaperMeta } = { instructions: [], questions: [], warnings: [], computedTotal: 0, meta };
  type Sec = { key: string; name: string; kind: string | null; n: number | null; each: number | null; total: number | null; any: number | null; equal: boolean; qs: DraftQuestion[] };
  const secs: Sec[] = [];
  let sec: Sec | null = null;
  let q: (DraftQuestion & { hi: string[]; en: string[] }) | null = null;
  const all: (DraftQuestion & { hi: string[]; en: string[] })[] = [];
  let expected = 1;
  let inNote = false;

  // Paper code: the code printed most often (heading + every footer), OCR look-alikes repaired ("EB-I82" → "EB-182").
  const codes = new Map<string, number>();
  for (const l of raw) for (const m of l.matchAll(/\b([A-Z]{1,4})\s?-\s?([0-9IlOoS]{2,4})\b/g)) {
    const c = `${m[1]}-${m[2].replace(/[IlOoS]/g, (x) => LOOK[x])}`;
    codes.set(c, (codes.get(c) ?? 0) + 1);
  }
  const ranked = [...codes.entries()].sort((a, b) => b[1] - a[1]);

  for (const l of lines) {
    let m: RegExpMatchArray | null;
    // ── header (before the first section) ──
    if (!sec) {
      if ((m = l.match(/total\s+no\.?\s+of\s+questions\s*[:\-]?\s*(\d+)/i))) meta.totalQuestions = Number(m[1]);
      if ((m = l.match(/total\s+no\.?\s+of\s+printed\s+pages\s*[:\-]?\s*(\d+)/i))) meta.printedPages = Number(m[1]);
      if ((m = l.match(/max(?:imum)?\.?\s*marks?\s*[:\-]?\s*(\d+)/i))) out.maxMarks = Number(m[1]);
      if ((m = l.match(/time\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*hours?/i))) meta.durationHours = Number(m[1]);
      if (/examination/i.test(l)) {
        if ((m = l.match(/\(([A-Z./ ]+)\)\s*\(/))) meta.category = m[1].trim();
        if ((m = l.match(/\((main|supplementary|special|back|ATKT|re-?appear)\)/i))) meta.examType = `${m[1][0].toUpperCase()}${m[1].slice(1)} Examination`;
        if ((m = l.match(/\b(20\d{2})\b/))) meta.year = m[1];
        out.examination ??= l.replace(/^[|\s]+/, "");
      }
      if (/(B|M)\.?\s?(Sc|Se|A|Com|Tech|Ed|Phil)\b|\bB\.?C\.?A\b|\bM\.?C\.?A\b|\bPh\.?D\b|Diploma/i.test(l) && !/examination/i.test(l) && !meta.course) meta.course = l.replace(/^[|\s]+/, "");
      if ((m = l.match(/\(?\b(first|second|third|fourth|fifth|sixth|seventh|eighth|[1-8](?:st|nd|rd|th))\s+semester\)?/i))) meta.semester = `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} Semester`;
      if (/^[A-Z][A-Z ,&()'-]{6,80}$/.test(l) && !/EXAMINATION|SEMESTER|SECTION|TIME|MARKS|ROLL/.test(l) && !meta.title) { meta.title = l.trim(); out.subject = l.trim(); }
      if (/^(नोट|note)(?=[\s:]|$)/i.test(l)) inNote = true;
      if (inNote && !isHindi(l) && !/^section\b/i.test(l) && !/[A-Z]{1,4}-\d|p\.?t\.?o/i.test(l)) out.instructions.push(l.replace(/^(नोट|note)\s*:?\s*/i, ""));
    }
    // ── section heading ──
    if ((m = l.match(/^section\s*[-–:]?\s*['‘’"]?([A-H])\b/i))) {
      const key = m[1].toUpperCase();
      sec = secs.find((s) => s.key === key) ?? null;
      if (!sec) { sec = { key, name: `Section ${key}`, kind: null, n: null, each: null, total: null, any: null, equal: false, qs: [] }; secs.push(sec); }
      q = null;
      continue;
    }
    if (/^खण्ड|^खंड/.test(l)) continue; // the Hindi heading; the English one names the section
    const me = marksExpr(l);
    if (me && sec && !sec.qs.length) { sec.n = me.n; sec.each = me.each; sec.total = me.total; }
    if (sec && (m = l.match(/\(([^()]*(?:type|answer|objective|choice|numerical)[^()]*)\)/i)) && !sec.kind) sec.kind = m[1].replace(/\s+/g, " ").trim();
    const any = attemptAny(l);
    if (any && sec && !sec.qs.length) sec.any = any;
    if (sec && /all\s+questions\s+carry\s+equal\s+marks|सभी\s+प्रश्नों\s+के\s+अंक\s+समान/i.test(l)) sec.equal = true;
    if (!sec || me || any || /^(नोट|note)(?=[\s:]|$)|equal\s+marks|^समान|^\(.*(type|प्रश्न).*\)$/i.test(l)) continue;

    // ── question number (repaired from the expected sequence) ──
    // "4. What are …" — or the number alone on its line ("4."), the text following on the next lines.
    const qm = l.match(/^[|'‘“"(\s]*([0-9lIiUuOoSs|!]{1,3})\s*[.,)]\s+(.+)$/) ?? l.match(/^[|'‘“"(\s]*([0-9lI|]{1,3})\s*[.,)]\s*()$/);
    if (qm) {
      const tok = qm[1].replace(/[lIiUuOoSs|!]/g, (x) => LOOK[x]);
      const n = Number(tok);
      // The number this line most likely carries: the expected one, a small jump (OCR lost a question line), or the
      // expected one with an OCR slip ("40." for 10, "9." for 19, "4." for 14).
      let num: number | null = null;
      if (n === expected) num = expected;
      else if (n > expected && n <= expected + 4) num = n;
      else for (let k = expected; k <= expected + 3 && num == null; k++) if (String(k).endsWith(tok) && tok.length < String(k).length) num = k;
      if (num == null && tok.length === String(expected).length && /\d/.test(qm[1]) && [...tok].filter((c, i) => c !== String(expected)[i]).length === 1 && (n < expected || n > expected + 4)) num = expected;
      const okSeq = num != null, jump = false;
      if (okSeq || jump) {
        if (num == null) continue;
        for (let k = expected; k < num; k++) {
          const ph = { key: `Q${k}`, number: `Q${k}`, text: "", maxMarks: sec.each, section: sec.name, parentKey: null, choiceGroup: null, choiceCount: null, hi: [], en: [] };
          all.push(ph); sec.qs.push(ph);
          out.warnings.push(`Q${k}: the question number was not read — its text is missing; check the paper.`);
        }
        q = { key: `Q${num}`, number: `Q${num}`, text: "", maxMarks: sec.each, section: sec.name, parentKey: null, choiceGroup: null, choiceCount: null, hi: [], en: [] };
        all.push(q); sec.qs.push(q); expected = num + 1;
        if (qm[2]) (isHindi(qm[2]) ? q.hi : q.en).push(qm[2]);
        continue;
      }
    }
    if (q) (isHindi(l) ? q.hi : q.en).push(l.replace(/^[|]+\s*/, ""));
  }
  if (!all.length) return null;

  // Printed codes: the subject paper code is the most frequent; a second short code on the cover (e.g. "CC-22") is kept separately.
  if (ranked.length) { meta.paperCode = ranked[0][0]; out.subjectCode = meta.paperCode; }
  const bare = (l: string) => l.replace(/^[\s|_.,:;'"-]+|[\s|_.,:;'"]+$/g, "").replace(/\s*-\s*/g, "-");
  const extra = ranked.find(([c, k]) => c !== meta.paperCode && k <= 2 && raw.some((l) => bare(l) === c));
  if (extra) meta.additionalCode = extra[0];
  if (meta.totalQuestions && expected - 1 < meta.totalQuestions) {
    const last = secs[secs.length - 1];
    for (let k = expected; k <= meta.totalQuestions; k++) {
      const ph = { key: `Q${k}`, number: `Q${k}`, text: "", maxMarks: last.each, section: last.name, parentKey: null, choiceGroup: null, choiceCount: null, hi: [], en: [] };
      all.push(ph); last.qs.push(ph);
      out.warnings.push(`Q${k}: the paper says ${meta.totalQuestions} questions, but Q${k} was not read — check the paper.`);
    }
  }
  // A section whose marks line was not read: when the paper's maximum and every other section are known, the rest follows.
  const unknown = secs.filter((s) => s.each == null);
  if (unknown.length === 1 && out.maxMarks) {
    const s = unknown[0];
    const known = secs.filter((x) => x !== s).reduce((t, x) => t + (x.total ?? (x.n ?? x.any ?? x.qs.length) * (x.each ?? 0)), 0);
    const attempt = s.any ?? s.n ?? s.qs.length;
    const rest = out.maxMarks - known;
    if (rest > 0 && attempt > 0 && Number.isInteger((rest / attempt) * 2)) {
      s.each = rest / attempt; s.n = attempt; s.total = rest;
      for (const x of s.qs) x.maxMarks = s.each;
      out.warnings.push(`${s.name}: its marks line could not be read; ${attempt} × ${s.each} = ${rest} was worked out from the maximum marks. Check it.`);
    }
  }
  for (const s of secs) {
    const attempt = s.any ?? s.n;
    if (attempt && s.qs.length > attempt) for (const x of s.qs) { x.choiceGroup = `SEC-${s.key}`; x.choiceCount = attempt; }
    if (s.any && s.n && s.any !== s.n) out.warnings.push(`${s.name}: "attempt any ${s.any}" but the marks line says ${s.n} × ${s.each}. Check this section.`);
    if (s.kind) s.name = `${s.name} — ${s.kind}`;
    for (const x of s.qs) x.section = s.name;
  }
  for (const x of all) {
    const en = x.en.join(" ").replace(/\s+([?.,])/g, "$1").trim();
    const hi = x.hi.join(" ").trim();
    x.text = en || hi;
    const { hi: _h, en: _e, ...plain } = x;
    void _h; void _e;
    out.questions.push(plain);
  }
  if (out.instructions.length) out.instructions = [out.instructions.join(" ").replace(/\s+/g, " ")];
  if (meta.totalQuestions && meta.totalQuestions !== out.questions.length) out.warnings.push(`The paper says ${meta.totalQuestions} questions, ${out.questions.length} were found.`);
  return out;
}

/** Examination details printed at the top of a question paper (any layout). Missing details stay undefined. */
export function readPaperMeta(text: string): PaperMeta & { maxMarks?: number; minMarks?: number; examination?: string; branch?: string; courseShort?: string; semesterNo?: number } {
  const lines = text.split(/\n+/).map((l) => l.replace(/\s{2,}/g, " ").trim()).filter(Boolean).slice(0, 45);
  const m: ReturnType<typeof readPaperMeta> = {};
  const ORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8 };
  for (const l of lines) {
    let x: RegExpMatchArray | null;
    if (m.maxMarks == null && (x = l.match(/max(?:imum)?\.?\s*marks?\s*[:\-]?\s*(\d+)/i))) m.maxMarks = Number(x[1]);
    if (m.minMarks == null && (x = l.match(/min(?:imum)?\.?\s*marks?\s*[:\-]?\s*(\d+)/i))) m.minMarks = Number(x[1]);
    if (m.durationHours == null && (x = l.match(/time\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*hours?/i))) m.durationHours = Number(x[1]);
    if (/examination/i.test(l) && !m.examination) {
      m.examination = l.replace(/^[|\s]+/, "");
      if ((x = l.match(/\(([A-Z./ ]{3,})\)/))) m.category = x[1].trim();
      if ((x = l.match(/\((main|supplementary|special|back|ATKT|re-?appear)\)/i))) m.examType = `${x[1][0].toUpperCase()}${x[1].slice(1).toLowerCase()}`;
      if ((x = l.match(/\b(20\d{2})\b/))) m.year = x[1];
    }
    if (!m.year && (x = l.match(/\b(20\d{2})\b/))) m.year = x[1];
    if (!m.course && (x = l.match(/\b(B|M)\.?\s?(Sc|Se|A|Com|Tech|Ed|Phil|Lib)\b\.?|\b(BCA|MCA|BBA|MBA|PGDCA|DCA|B\.?C\.?A|M\.?C\.?A)\b/i))) {
      m.course = l.replace(/^[|\s]+/, "").replace(/\s*-\s*\d+(?:st|nd|rd|th)\s*sem.*$/i, "").trim();
      m.courseShort = (x[0]).replace(/[.\s]/g, "").toUpperCase().replace(/SE$/, "SC");
      const br = l.match(/\(([A-Za-z][A-Za-z. &]{1,30})\)\s*$/); if (br && !/year|nep|reg|pvt/i.test(br[1])) m.branch = br[1].trim();
    }
    if (!m.semesterNo && (x = l.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth)\s+semester\b/i))) { m.semesterNo = ORD[x[1].toLowerCase()]; m.semester = `${x[1][0].toUpperCase()}${x[1].slice(1).toLowerCase()} Semester`; }
    if (!m.semesterNo && (x = l.match(/\b([1-8])\s*(?:st|nd|rd|th)?\s*-?\s*sem(?:ester)?\b/i))) { m.semesterNo = Number(x[1]); m.semester = `Semester ${x[1]}`; }
    const RN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
    if (!m.semesterNo && (x = l.match(/\b[Ss]em(?:ester)?\.?\s*[-–]?\s*(VIII|VII|VI|IV|V|III|II|I)\b|\b(VIII|VII|VI|IV|V|III|II|I)\s*(?:st|nd|rd|th)?\s*[Ss]em(?:ester)?\b/))) { const k = (x[1] ?? x[2]) as string; m.semesterNo = RN[k]; m.semester = `Semester ${k}`; }
    if (!m.title && /^[A-Z][A-Z ,&()'-]{6,80}$/.test(l) && !/EXAMINATION|SEMESTER|SECTION|TIME|MARKS|ROLL|UNIVERSITY|PART\b/.test(l)) m.title = l;
    if (!m.title && /^[A-Z][A-Z+ ]{2,30}$/.test(l) && !/^(MST|NOTE|TIME|PART|SECTION)/.test(l)) m.title = l;
  }
  const codes = new Map<string, number>();
  for (const l of text.split(/\n+/)) for (const c of l.matchAll(/\b([A-Z]{1,4})\s?-\s?(\d{2,4})\b/g)) { const k = `${c[1]}-${c[2]}`; codes.set(k, (codes.get(k) ?? 0) + 1); }
  const ranked = [...codes.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length) m.paperCode = ranked[0][0];
  return m;
}
