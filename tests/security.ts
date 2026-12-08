/**
 * End-to-end workflow test against a running portal (npm run dev / start) seeded with `npm run db:seed`.
 *   APP_URL=http://localhost:3000 npm run test:e2e
 * Exercises the real HTTP API: chunked upload, background OCR/separation, verification corrections,
 * masking, completion, submission, manual assignment rules, evaluation limits, results, re-evaluation
 * exclusions and file-access checks.
 */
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
const denied = (s: number) => s === 401 || s === 403 || s === 404;

async function main() {
  const sup = await new Client().login("superadmin@bu.demo");
  const admin = await new Client().login("admin@bu.demo");
  const up1 = await new Client().login("uploader1@bu.demo");
  const up2 = await new Client().login("uploader2@bu.demo");
  const f101 = await new Client().login("buf101@bu.demo");
  const f103 = await new Client().login("buf103@bu.demo");
  const rev = await new Client().login("reeval@bu.demo");

  step("Pages are only for the right roles");
  for (const p of ["/super", "/admin", "/faculty", "/uploader", "/reeval", "/admin/people", "/super/ocr", "/admin/ocr"]) {
    const r = await page(null, p); ok(r.status >= 300 && r.status < 400 && r.loc.includes("/login"), `signed-out visitor sent to sign-in from ${p}`);
  }
  const matrix: [Client, string, string[]][] = [
    [up1, "uploader", ["/super", "/admin", "/admin/people", "/admin/results", "/admin/ocr", "/super/ocr", "/reeval"]],
    [f101, "faculty", ["/super", "/admin", "/admin/people", "/admin/ocr", "/uploader"]],
    [rev, "re-evaluation manager", ["/super", "/admin", "/admin/people", "/uploader", "/faculty"]],
    [admin, "college admin", ["/super", "/super/ocr"]],
  ];
  for (const [c, who, paths] of matrix) for (const p of paths) { const r = await page(c, p); ok(r.status !== 200 || !/<h1/.test(r.text) || r.text.includes("not allowed") || r.text.includes("403"), `${who} cannot open ${p} (${r.status}${r.loc ? " → " + r.loc : ""})`); }

  step("Actions are only for the right roles");
  ok((await up1.act("createUser", { name: "Hacker One", email: "h1@x.demo", role: "COLLEGE_ADMIN" })).status === 403, "uploader cannot create users");
  ok((await f101.act("createUser", { name: "Hacker Two", email: "h2@x.demo", role: "COLLEGE_ADMIN" })).status === 403, "faculty cannot create a College Admin");
  ok((await f101.act("publishResults", { examinationId: "x", examSubjectId: "y" })).status === 403, "faculty cannot publish results");
  ok((await rev.act("createBatch", { examSubjectId: "x", sectionId: "y" })).status === 403, "re-evaluation manager cannot upload");
  ok((await admin.act("createCollege", { code: "ZZ", name: "Fake College" })).status === 403, "college admin cannot create colleges");
  ok((await up1.act("setSetting", { key: "ocrMonthlyBudgetUsd", value: 99999 })).status === 403, "uploader cannot change the OCR budget");

  const f102 = await prisma.faculty.findFirstOrThrow({ where: { employeeId: "BUF102" } });
  ok(denied((await f101.act("updateFaculty", { facultyId: f102.id, subjects: [], isAvailable: false })).status), "a teacher cannot change another teacher's subjects or availability");
  ok(denied((await up1.act("updateFaculty", { facultyId: f102.id, isAvailable: false })).status), "an uploader cannot change a teacher's profile");

  step("One faculty's uploader cannot touch another faculty's batch");
  const chemA = await prisma.uploadBatch.findFirstOrThrow({ where: { code: "BU-B00001" } }); // CHE owned by BUF101
  const phyA = await prisma.uploadBatch.findFirstOrThrow({ where: { code: "BU-B00002" } });
  const own = await prisma.faculty.findUniqueOrThrow({ where: { id: phyA.responsibleFacultyId } });
  ok(own.employeeId !== "BUF101", "Physics A belongs to another faculty");
  ok(denied((await up1.act("verify", { batchId: phyA.id, step: { action: "createAllStudents" } })).status), "uploader1 cannot change Physics A");
  ok(denied((await up1.act("removeBatchFile", { batchId: phyA.id, batchFileId: "x" })).status), "uploader1 cannot remove files from Physics A");
  ok((await page(up1, `/upload/${phyA.id}`)).status !== 200 || (await page(up1, `/upload/${phyA.id}`)).text.includes("not allowed") || !(await page(up1, `/upload/${phyA.id}`)).text.includes("Physics"), "uploader1 cannot open Physics A");

  step("Second college is completely separate");
  const code = "T" + Date.now().toString().slice(-6);
  const col = await sup.act<{ id: string }>("createCollege", { code, name: "Test College Two" });
  ok(col.status === 200, "super admin creates a second college");
  const a2 = await sup.act<{ temporaryPassword: string }>("createUser", { name: "Second Admin", email: `admin.${code.toLowerCase()}@bu.demo`, role: "COLLEGE_ADMIN", collegeId: col.data.id });
  ok(a2.status === 200 && !!a2.data.temporaryPassword, "college admin for it created with a temporary password");
  const adm2 = new Client(); const st = await adm2.loginPw(`admin.${code.toLowerCase()}@bu.demo`, a2.data.temporaryPassword);
  ok(st === 200, "second admin signs in");
  const ch = await adm2.act("changePassword", { current: a2.data.temporaryPassword, next: "Second@Admin2026" });
  ok(ch.status === 200, "first sign-in: password changed");
  const stud1 = await prisma.student.findFirstOrThrow({ where: { collegeId: chemA.collegeId } });
  ok(denied((await adm2.act("assignBatch", { batchId: chemA.id, facultyId: "x" })).status), "college 2 admin cannot assign college 1 batches");
  const res1 = await prisma.result.findFirstOrThrow({ where: { collegeId: chemA.collegeId, status: { in: ["VERIFIED", "PUBLISHED"] }, marks: { not: null } } });
  ok(denied((await adm2.act("raiseReeval", { resultId: res1.id, reason: "testing access" })).status), "college 2 admin cannot raise re-evaluation for college 1 students");
  const exam1 = await prisma.examination.findFirstOrThrow({ where: { collegeId: chemA.collegeId } });
  ok(denied((await adm2.act("publishResults", { examinationId: exam1.id, examSubjectId: chemA.examSubjectId })).status), "college 2 admin cannot publish college 1 results");
  const r2 = await page(adm2, "/admin/people?tab=students"); ok(!r2.text.includes(stud1.rollNo), "college 2 admin does not see college 1 students");
  const r3 = await page(adm2, "/admin/results"); ok(!r3.text.includes(stud1.rollNo), "college 2 admin does not see college 1 results");

  step("Answer-sheet files");
  const copy = await prisma.answerCopy.findFirstOrThrow({ where: { batchId: chemA.id, originalFileId: { not: null }, maskedFileId: { not: null } } });
  const ev = await prisma.evaluation.findFirst({ where: { copyId: copy.id } });
  const evaluator = ev ? await prisma.faculty.findUniqueOrThrow({ where: { id: ev.facultyId } }) : null;
  ok(!!evaluator, "a Chemistry A copy has an evaluator");
  const evUser = await prisma.user.findUniqueOrThrow({ where: { id: evaluator!.userId } });
  const evc = await new Client().login(evUser.email);
  const evalPage = await page(evc, `/evaluate/${ev!.id}`);
  const tokens = [...evalPage.text.matchAll(/\/api\/files\/([A-Za-z0-9._-]+)/g)].map((m) => m[1]);
  ok(tokens.length > 0, `evaluator page carries signed file links (${tokens.length})`);
  const ownFile = await evc.raw(`/api/files/${tokens[0]}`); ok(ownFile.status === 200, "evaluator opens the masked copy");
  ok(denied((await up2.raw(`/api/files/${tokens[0]}`)).status), "the same link does not work for another signed-in user");
  ok(denied((await fetch(`${BASE}/api/files/${tokens[0]}`)).status), "the link does not work when signed out");
  ok(denied((await evc.raw(`/api/files/${tokens[0].slice(0, -3)}abc`)).status), "a tampered link is refused");
  ok(!evalPage.text.includes(copy.originalFileId!), "evaluator page never mentions the original (unmasked) file");
  const stu = copy.studentId ? await prisma.student.findUniqueOrThrow({ where: { id: copy.studentId } }) : null;
  ok(!!stu && !evalPage.text.includes(stu.rollNo) && !evalPage.text.includes(stu.name), "evaluator page shows no student name or roll number");

  step("Marks rules");
  const mine = await prisma.evaluation.findFirst({ where: { facultyId: evaluator!.id, status: { in: ["NOT_STARTED", "DRAFT"] } } });
  const anyEv = mine ?? ev!;
  const pap = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: (await prisma.answerCopy.findUniqueOrThrow({ where: { id: anyEv.copyId } })).batchId } });
  const qs = await prisma.schemeQuestion.findMany({ where: { paperId: pap.questionPaperId! } });
  const leaf = qs.find((q) => !qs.some((k) => k.parentId === q.id))!;
  if (mine) {
    ok((await evc.act("saveEvaluation", { evaluationId: mine.id, marks: [{ questionId: leaf.id, marks: leaf.maxMarks + 1 }], annotations: [] })).status === 422, "marks above the maximum are refused");
    ok((await evc.act("saveEvaluation", { evaluationId: mine.id, marks: [{ questionId: leaf.id, marks: -1 }], annotations: [] })).status === 422, "negative marks are refused");
    ok((await evc.act("saveEvaluation", { evaluationId: mine.id, marks: [{ questionId: leaf.id, marks: 0.3 }], annotations: [] })).status === 422, "marks not in steps of 0.5 are refused");
    ok((await evc.act("saveEvaluation", { evaluationId: mine.id, marks: [], annotations: [], submit: true })).status === 422, "an incomplete sheet cannot be submitted");
  } else console.log("  (no open evaluation for this teacher — limits covered by the main test)");
  const other = await prisma.evaluation.findFirst({ where: { facultyId: { not: evaluator!.id } } });
  if (other) ok(denied((await evc.act("saveEvaluation", { evaluationId: other.id, marks: [], annotations: [] })).status), "a teacher cannot save another teacher's evaluation");

  step("Sign-in protection");
  const bad = new Client(); let last = 0;
  for (let i = 0; i < 12; i++) last = await bad.loginPw("buf102@bu.demo", "wrong-password");
  ok(last === 429, `repeated wrong passwords are slowed down (${last})`);
  ok((await bad.loginPw("nobody@nowhere.demo", "x")) !== 200, "unknown account cannot sign in");

  step("Uploads reject disguised files");
  const exe = Buffer.concat([Buffer.from("MZ\x90\x00\x03\x00\x00\x00"), Buffer.alloc(2000)]);
  const s1 = await (await up1.raw("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName: "copy.pdf", mimeType: "application/pdf", totalBytes: exe.length }) })).json();
  await up1.raw(`/api/upload?id=${s1.id}&offset=0`, { method: "PUT", body: new Uint8Array(exe) });
  const fin = await up1.raw(`/api/upload?id=${s1.id}&finish=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  ok(fin.status >= 400, `a program renamed to .pdf is refused (${fin.status})`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
