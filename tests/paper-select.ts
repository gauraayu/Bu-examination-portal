/** Choosing a question paper straight from the list (no separate review when the marks are complete). */
import { prisma } from "../src/lib/db";


const BASE = process.env.APP_URL ?? "http://localhost:3000";
const PW = process.env.DEMO_PASSWORD ?? "Demo@12345";
let pass = 0, fail = 0;
const ok = (c: unknown, m: string) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}`); } };
const step = (s: string) => console.log(`\n▶ ${s}`);

class Client {
  cookie = "";
  async loginPw(email: string, pw: string) { const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password: pw }) }); this.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; return r.status; }
  async login(email: string) { const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password: PW }) }); this.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; if (!r.ok) throw new Error(`login ${email} ${r.status}`); return this; }
  async raw(path: string, init: RequestInit = {}) { return fetch(`${BASE}${path}`, { ...init, headers: { origin: BASE, ...(init.headers ?? {}), cookie: this.cookie } }); }
  async act<T = Record<string, unknown>>(name: string, body: unknown): Promise<{ status: number; data: T & { error?: { message: string } } }> { const r = await this.raw(`/api/act/${name}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; }
  async upload(buf: Buffer, fileName: string, mimeType: string) {
    const s = await (await this.raw("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName, mimeType, totalBytes: buf.length }) })).json();
    const CH = 64 * 1024; let off = 0;
    while (off < buf.length) { const r = await this.raw(`/api/upload?id=${s.id}&offset=${off}`, { method: "PUT", body: new Uint8Array(buf.subarray(off, off + CH)) }); off = (await r.json()).received; }
    // resend an old part: must be ignored (offset mismatch), not duplicated
    const again = await (await this.raw(`/api/upload?id=${s.id}&offset=0`, { method: "PUT", body: new Uint8Array(buf.subarray(0, 10)) })).json();
    if (again.received !== buf.length) throw new Error("resend duplicated data");
    const f = await (await this.raw(`/api/upload?id=${s.id}&finish=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json();
    return f.file as { id: string; pageCount: number };
  }
}
const wait = async (fn: () => Promise<boolean>, label: string, secs = 240) => { for (let i = 0; i < secs; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 1000)); } throw new Error(`timeout: ${label}`); };


async function page(c: Client | null, path: string) { const r = await fetch(`${BASE}${path}`, { redirect: "manual", headers: c ? { cookie: c.cookie } : {} }); return { status: r.status, loc: r.headers.get("location") ?? "", text: r.status === 200 ? await r.text() : "" }; }

async function startBatch(c: Client, code: string, section: string) {
  const sub = await prisma.subject.findFirstOrThrow({ where: { code } });
  const es = await prisma.examSubject.findFirstOrThrow({ where: { subjectId: sub.id } });
  const ex = await prisma.examination.findUniqueOrThrow({ where: { id: es.examinationId } });
  const sec = await prisma.section.findFirstOrThrow({ where: { name: section, classId: ex.classId } });
  const r = await c.act<{ id: string }>("createBatch", { examSubjectId: es.id, sectionId: sec.id });
  return { id: r.data.id, es, sub, sec, status: r.status };
}
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n"));

async function main() {
  const up1 = await new Client().login("uploader3@bu.demo"); // MAT-301 belongs to BUF103, whose uploader this is
  const b = await startBatch(up1, "MAT-301", "A");
  ok(b.status === 200, "batch created");
  const anyFile = await prisma.questionPaper.findFirstOrThrow({ where: { examSubjectId: b.es.id } });
  const mk = async (status: "NEEDS_REVIEW" | "PROCESSING", marks: number[] | null, ageMin = 0) => {
    const p = await prisma.questionPaper.create({ data: { collegeId: b.es.collegeId, examSubjectId: b.es.id, fileId: anyFile.fileId, uploadedById: anyFile.uploadedById, status, totalMarks: b.es.maxMarks, createdAt: new Date(Date.now() - ageMin * 60_000) } as never });
    if (ageMin) await prisma.questionPaper.update({ where: { id: p.id }, data: { createdAt: new Date(Date.now() - ageMin * 60_000) } });
    if (marks) for (const [i, m] of marks.entries()) await prisma.schemeQuestion.create({ data: { paperId: p.id, number: `Q${i + 1}`, text: `Question ${i + 1}`, maxMarks: m, orderIndex: i } as never });
    return p;
  };
  const per = b.es.maxMarks / 3;
  const extra: string[] = [];

  step("Choose a 'Needs review' paper whose marks are complete → approved in one click");
  const good = await mk("NEEDS_REVIEW", [per, per, per]);
  const r1 = await up1.act<{ message: string }>("selectPaper", { batchId: b.id, paperId: good.id });
  ok(r1.status === 200 && /approved/i.test(r1.data.message), `chosen: "${r1.data.message}"`);
  ok((await prisma.questionPaper.findUniqueOrThrow({ where: { id: good.id } })).status === "VERIFIED", "paper is now Verified — no review screen needed");
  ok((await prisma.uploadBatch.findUniqueOrThrow({ where: { id: b.id } })).questionPaperId === good.id, "batch uses this paper");

  step("Choose a paper with missing marks → chosen, but the exact problem is shown");
  const bad = await mk("NEEDS_REVIEW", [per, 0, per]);
  const r2 = await up1.act<{ message: string; problems: string[] }>("selectPaper", { batchId: b.id, paperId: bad.id });
  ok(r2.status === 200 && /fix/i.test(r2.data.message) && r2.data.problems.length > 0, `message names the problem: "${r2.data.message.slice(0, 110)}"`);
  ok((await prisma.questionPaper.findUniqueOrThrow({ where: { id: bad.id } })).status === "NEEDS_REVIEW", "a paper with missing marks is not approved (evaluation would be wrong)");

  step("A paper still being read cannot be chosen; a stuck one can be read again");
  const stuck = await mk("PROCESSING", null, 10);
  const r3 = await up1.act("selectPaper", { batchId: b.id, paperId: stuck.id });
  ok(r3.status === 409, "choosing a paper that is still being read is refused with a reason");
  const view = await (await up1.raw(`/upload/${b.id}?step=2`)).text();
  const view1 = await (await up1.raw(`/upload/${b.id}?step=1`)).text();
  ok((view + view1).includes(`${stuck.id}`) && /stuck\\":true/.test(view + view1), "stuck paper is marked Stopped (shows a Read again button)");
  const r4 = await up1.act<{ message: string }>("rereadPaper", { paperId: stuck.id });
  ok(r4.status === 200, "Read again queued");
  const jobs = (await prisma.job.findMany({ where: { type: "PROCESS_PAPER" } })).filter((j) => (j.payload as { paperId?: string }).paperId === stuck.id);
  ok(jobs.length === 1, "one reading job (pressing twice does not add duplicates)");
  await up1.act("rereadPaper", { paperId: stuck.id });
  ok((await prisma.job.findMany({ where: { type: "PROCESS_PAPER" } })).filter((j) => (j.payload as { paperId?: string }).paperId === stuck.id).length === 1, "second press: still one job");
  const other = await new Client().login("reeval@bu.demo");
  const r5 = await other.act("rereadPaper", { paperId: stuck.id });
  ok(r5.status === 403, `a user who does not upload cannot re-read it (${r5.status})`);

  step("Marks filled automatically (your DBMS paper: Q1 = 10, parts (a), (b) unread)");
  const { autofillMarks } = await import("../src/lib/scheme");
  const f = autofillMarks([{ key: "1", number: "Q1", maxMarks: 10 }, { key: "1a", parentKey: "1", number: "Q1(a)", maxMarks: null }, { key: "1b", parentKey: "1", number: "Q1(b)", maxMarks: null },
    { key: "2", number: "Q2", maxMarks: null, choiceGroup: "G" }, { key: "2a", parentKey: "2", number: "Q2(a)", maxMarks: 6 }, { key: "2b", parentKey: "2", number: "Q2(b)", maxMarks: 4 },
    { key: "3", number: "Q3", maxMarks: null, choiceGroup: "G" }, { key: "4", number: "Q4", maxMarks: 10 }, { key: "4a", parentKey: "4", number: "Q4(a)", maxMarks: 4 }, { key: "4b", parentKey: "4", number: "Q4(b)", maxMarks: null }]);
  const mk2 = (k: string) => f.rows.find((r) => r.key === k)!.maxMarks;
  ok(mk2("1a") === 5 && mk2("1b") === 5, "Q1(a), Q1(b) = 5 each (Q1's 10 shared)");
  ok(mk2("2") === 10, "Q2 = 10 (sum of its parts)");
  ok(mk2("3") === 10, "Q3 = 10 (same as Q2, its alternative)");
  ok(mk2("4b") === 6, "Q4(b) = 6 (what is left of Q4's 10)");
  ok(f.notes.length === 4 && f.notes.every((n) => /marks/.test(n)), `every filled value is explained (${f.notes.length} notes)`);
  const none = autofillMarks([{ key: "1", number: "Q1", maxMarks: null }, { key: "2", number: "Q2", maxMarks: 10 }]);
  ok(none.rows[0].maxMarks === null, "a question with nothing to go on is NOT guessed");

  step("Confirm and verify is always clickable: 'verify anyway' with problems");
  const fx = await mk("NEEDS_REVIEW", [per, 0, per]);
  const qsF = [{ key: "a", number: "Q1", maxMarks: per }, { key: "b", number: "Q2", maxMarks: 0 }, { key: "c", number: "Q3", maxMarks: per }];
  const v1 = await up1.act("saveScheme", { paperId: fx.id, verify: true, maxMarks: b.es.maxMarks, questions: qsF });
  ok(v1.status === 422, "without confirming, the problems are shown");
  const v2 = await up1.act<{ message: string }>("saveScheme", { paperId: fx.id, verify: true, force: true, maxMarks: b.es.maxMarks, questions: qsF });
  ok(v2.status === 200 && (await prisma.questionPaper.findUniqueOrThrow({ where: { id: fx.id } })).status === "VERIFIED", "after 'Yes, verify anyway' the scheme is verified");
  const v3 = await up1.act("saveScheme", { paperId: (await mk("NEEDS_REVIEW", [0])).id, verify: true, force: true, maxMarks: b.es.maxMarks, questions: [{ key: "a", number: "Q1", maxMarks: 0 }] });
  ok(v3.status === 422, "but never a scheme where no marks can be given at all");

  step("Paper out of 20, examination set to 30 → examination updated on verify (no marks given yet)");
  const subT = await prisma.subject.create({ data: { collegeId: b.es.collegeId, code: `TST-${Date.now() % 100000}`, name: "Test subject", equivalents: [] } });
  const esT = await prisma.examSubject.create({ data: { examinationId: b.es.examinationId, collegeId: b.es.collegeId, subjectId: subT.id, examDate: b.es.examDate, maxMarks: 30, passMarks: 12, deadline: b.es.deadline } });
  const up3 = await prisma.user.findFirstOrThrow({ where: { email: "uploader3@bu.demo" } });
  const fsT = await prisma.facultySubject.create({ data: { facultyId: (up3 as unknown as { ownerFacultyId: string }).ownerFacultyId, subjectId: subT.id } });
  const twenty = await prisma.questionPaper.create({ data: { collegeId: b.es.collegeId, examSubjectId: esT.id, fileId: anyFile.fileId, uploadedById: anyFile.uploadedById, status: "NEEDS_REVIEW", totalMarks: 20 } as never });
  const v4 = await up1.act<{ message: string }>("saveScheme", { paperId: twenty.id, verify: true, maxMarks: 20, questions: [{ key: "a", number: "Q1", maxMarks: 10 }, { key: "b", number: "Q2", maxMarks: 10 }] });
  const es1 = await prisma.examSubject.findUniqueOrThrow({ where: { id: esT.id } });
  ok(v4.status === 200 && es1.maxMarks === 20, `verified; examination maximum 30 → ${es1.maxMarks}`);
  ok(es1.passMarks === 8, `pass marks scaled 12 → ${es1.passMarks}`);
  ok(/changed from 30 to 20/.test(v4.data.message ?? ""), `message tells the user: "${v4.data.message}"`);
  const v5 = await up1.act("saveScheme", { paperId: fx.id, verify: true, force: true, maxMarks: 20, questions: qsF });
  ok(v5.status === 409, "once marks have been given (MAT-301), the examination maximum is not changed — refused with a reason");
  await prisma.schemeQuestion.deleteMany({ where: { paperId: twenty.id } }); await prisma.questionPaper.delete({ where: { id: twenty.id } });
  await prisma.facultySubject.delete({ where: { id: fsT.id } }); await prisma.examSubject.delete({ where: { id: esT.id } }); await prisma.subject.delete({ where: { id: subT.id } });
  extra.push(fx.id);

  // tidy up
  const all = [good.id, bad.id, stuck.id, ...extra, ...(await prisma.questionPaper.findMany({ where: { examSubjectId: b.es.id, createdAt: { gte: new Date(Date.now() - 10 * 60_000) } } })).map((p) => p.id)];
  await prisma.schemeQuestion.deleteMany({ where: { paperId: { in: all } } });
  await prisma.job.deleteMany({ where: { id: { in: jobs.map((j) => j.id) } } });
  await prisma.uploadBatch.delete({ where: { id: b.id } }).catch(() => undefined);
  await prisma.questionPaper.deleteMany({ where: { id: { in: all } } });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
