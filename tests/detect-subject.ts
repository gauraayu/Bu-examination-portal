
import { PDFDocument, StandardFonts } from "pdf-lib";
import { prisma } from "../src/lib/db";
import { detectTarget, extractSubject } from "../src/lib/detect-target";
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

async function paper(lines: string[]) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const pg = d.addPage([595, 842]);
  lines.forEach((l, i) => pg.drawText(l, { x: 50, y: 780 - i * 22, size: 13, font: f }));
  return Buffer.from(await d.save());
}

(async () => {
  step("Pure matching");
  const opts = { exams: [{ id: "e1", name: "B.Sc. Semester III Examination, November 2026", subjects: [{ id: "s1", label: "Mathematics (MAT-301)", code: "MAT-301", name: "Mathematics" }, { id: "s2", label: "Physics (PHY-301)", code: "PHY-301", name: "Physics" }], sections: [{ id: "a", label: "B.Sc. II Year — Section A" }, { id: "b", label: "B.Sc. II Year — Section B" }] }] };
  const t = detectTarget("Barkatullah University\nB.Sc. Semester III Examination November 2026\nSubject Code: PHY-301\nSection B", opts);
  ok(t?.examSubjectId === "s2" && t.sectionId === "b", "subject code and section read from the paper");
  ok(detectTarget("Subject: Botany  Code BOT-301", opts)?.examSubjectId == null, "an unknown subject is not matched to a wrong one");
  const x = extractSubject("Subject Code: BOT-301\nSubject: Plant Physiology\nMax Marks 30");
  ok(x.code === "BOT-301" && x.name === "Plant Physiology", "new subject code and name extracted");

  step("Through the portal");
  const up = await new Client().login("uploader1@bu.demo");
  const pdf = await paper(["Barkatullah University, Bhopal", "B.Sc. Semester III Examination, November 2026", "Subject Code: MAT-301", "Subject: Mathematics", "Q1. Prove that root 2 is irrational. [5]"]);
  const f = await up.upload(pdf, "qp-math.pdf", "application/pdf");
  const d = await up.act<{ target: { examSubjectId: string | null; examId: string } | null }>("detectUploadTarget", { fileId: f.id, kind: "PAPER" });
  const mat = await prisma.examSubject.findFirst({ where: { subjectId: (await prisma.subject.findFirstOrThrow({ where: { code: "MAT-301" } })).id } });
  ok(d.status === 200 && d.data.target?.examSubjectId === mat?.id, `existing subject detected (${d.status} ${d.data.error?.message ?? ""})`);

  const pdf2 = await paper(["Barkatullah University, Bhopal", "B.Sc. Semester III Examination, November 2026", "Subject Code: BOT-301", "Subject: Plant Physiology", "Q1. Explain photosynthesis. [10]"]);
  const f2 = await up.upload(pdf2, "qp-bot.pdf", "application/pdf");
  const d2 = await up.act<{ target: { examId: string; examSubjectId: string | null } | null; newSubject: { code: string | null; name: string | null } | null }>("detectUploadTarget", { fileId: f2.id, kind: "PAPER" });
  ok(d2.data.newSubject?.code === "BOT-301" && d2.data.newSubject?.name === "Plant Physiology", `new subject offered: ${JSON.stringify(d2.data.newSubject)}`);
  ok(!!d2.data.target?.examId, "the examination is still picked for the new subject");
  const add = await up.act<{ examSubjectId: string }>("addSubjectFromPaper", { examinationId: d2.data.target!.examId, code: "BOT-301", name: "Plant Physiology" });
  ok(add.status === 200, `subject added to the examination ${add.data.error?.message ?? ""}`);
  const again = await up.act<{ examSubjectId: string }>("addSubjectFromPaper", { examinationId: d2.data.target!.examId, code: "BOT-301", name: "Plant Physiology" });
  ok(again.data.examSubjectId === add.data.examSubjectId && (await prisma.subject.count({ where: { code: "BOT-301" } })) === 1, "adding it again does not create a duplicate");
  const secA = await prisma.section.findFirstOrThrow({ where: { name: "A" } });
  const nb = await up.act<{ id: string }>("createBatch", { examSubjectId: add.data.examSubjectId, sectionId: secA.id });
  ok(nb.status === 200, `a batch can be created for the new subject ${nb.data.error?.message ?? ""}`);
  const pp = await up.act("uploadPaper", { examSubjectId: add.data.examSubjectId, fileId: f2.id, batchId: nb.data.id });
  ok(pp.status === 200, "the same paper is attached to the new batch");
  const rev = await new Client().login("reeval@bu.demo");
  ok((await rev.act("addSubjectFromPaper", { examinationId: d2.data.target!.examId, code: "ZZZ-999", name: "Nope" })).status === 403, "re-evaluation manager cannot add subjects");
  const other = await prisma.storedFile.findFirstOrThrow({ where: { createdById: { not: (await prisma.user.findFirstOrThrow({ where: { email: "uploader1@bu.demo" } })).id } } });
  ok((await up.act("detectUploadTarget", { fileId: other.id, kind: "PAPER" })).status === 404, "cannot read another user's file");

  console.log(`\n${pass} passed, ${fail} failed`);
  await prisma.$disconnect(); process.exit(fail ? 1 : 0);
})();
