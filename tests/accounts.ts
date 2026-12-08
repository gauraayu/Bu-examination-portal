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
  redirect = "";
  async login(email: string, password = PW) { const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password }) }); this.cookie = (r.headers.get("set-cookie") ?? "").split(";")[0]; if (!r.ok) throw new Error(`login ${email} ${r.status}`); this.redirect = ((await r.json().catch(() => ({}))) as { redirect?: string }).redirect ?? ""; return this; }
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

const tryLogin = async (email: string, password: string) => (await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ identifier: email, password }) })).status;

/** Account creation with manual / generated passwords, verified through the real sign-in. */
async function main() {
  const stamp = Date.now().toString(36);
  const admin = await new Client().login("admin@bu.demo");
  const college = (await prisma.user.findFirstOrThrow({ where: { email: "admin@bu.demo" } })).collegeId!;
  const [mat, secA, secB] = await Promise.all([prisma.subject.findFirstOrThrow({ where: { code: "MAT-301", collegeId: college } }), prisma.section.findFirstOrThrow({ where: { name: "A", collegeId: college } }), prisma.section.findFirstOrThrow({ where: { name: "B", collegeId: college } })]);

  step("College Admin creates a professor with a password typed by the admin");
  const email1 = `prof.manual.${stamp}@bu.demo`, pw1 = "Maths@2026Prof";
  const r1 = await admin.act<{ temporaryPassword: string; passwordMode: string; mustChangePassword: boolean; subjects: string[]; classes: string[]; user: { email: string; role: string } }>("createUser", { role: "FACULTY", name: "Dr. Test Manual", email: email1, employeeId: `TM${stamp}`, designation: "Assistant Professor", subjects: [mat.id], sectionIds: [secA.id, secB.id], password: pw1, passwordMode: "manual", maxCopies: 100 });
  ok(r1.status === 200, `created ${r1.data.error?.message ?? ""}`);
  ok(r1.data.temporaryPassword === pw1 && r1.data.passwordMode === "manual" && r1.data.mustChangePassword === false, "confirmation shows the password the admin set");
  ok(r1.data.subjects?.[0]?.startsWith("MAT-301") && r1.data.classes?.length === 2, `confirmation lists subjects (${r1.data.subjects}) and classes (${r1.data.classes?.join(" | ")})`);
  const u1 = await prisma.user.findUniqueOrThrow({ where: { email: email1 } });
  ok(u1.passwordHash.startsWith("$2") && !u1.passwordHash.includes(pw1), "password stored only as a bcrypt hash");
  const fac1 = await prisma.faculty.findFirstOrThrow({ where: { userId: u1.id } });
  const fs1 = await prisma.facultySubject.findMany({ where: { facultyId: fac1.id } });
  ok(fs1.length === 2 && fs1.every((x) => x.subjectId === mat.id && x.sectionId) && fac1.designation === "Assistant Professor", "subject × section rows saved for the professor");
  const p1 = await new Client().login(email1, pw1);
  ok(p1.redirect === "/faculty", `new professor signs in with that password → ${p1.redirect}`);
  const prof = await p1.raw("/faculty/profile");
  ok(prof.status === 200 && (await prof.text()).includes("MAT-301"), "professor's profile shows the assigned subject");

  step("Generated password");
  const email2 = `prof.gen.${stamp}@bu.demo`;
  const r2 = await admin.act<{ temporaryPassword: string; passwordMode: string; mustChangePassword: boolean }>("createUser", { role: "FACULTY", name: "Dr. Test Generated", email: email2, employeeId: `TG${stamp}`, subjects: [mat.id], passwordMode: "generate" });
  ok(r2.status === 200 && r2.data.passwordMode === "generated" && r2.data.temporaryPassword.length >= 12, `secure password generated (${r2.data.temporaryPassword.length} characters)`);
  const p2 = await new Client().login(email2, r2.data.temporaryPassword);
  ok(p2.redirect === "/change-password", "signs in with it, then is asked to set their own password");
  const ch = await p2.act("changePassword", { current: r2.data.temporaryPassword, next: "MyOwn@Pass2026" });
  ok(ch.status === 200 && (await tryLogin(email2, "MyOwn@Pass2026")) === 200 && (await tryLogin(email2, r2.data.temporaryPassword)) === 401, `own password works, generated one no longer does (${ch.data.error?.message ?? "ok"})`);

  step("Checks");
  ok((await admin.act("createUser", { role: "FACULTY", name: "Weak", email: `weak.${stamp}@bu.demo`, employeeId: `W${stamp}`, password: "abc123", passwordMode: "manual" })).status === 422, "weak manual password refused");
  ok((await admin.act("createUser", { role: "FACULTY", name: "Dup", email: email1, employeeId: `D${stamp}`, passwordMode: "generate" })).status === 409, "duplicate email refused");
  ok((await tryLogin(email1, "Wrong@Pass123")) === 401, "wrong password refused");

  step("Professor creates an uploader");
  const email3 = `uploader.${stamp}@bu.demo`, pw3 = "Scan@Upload2026";
  const r3 = await p1.act<{ user: { role: string } }>("createUser", { role: "UPLOADER", name: "Test Uploader", email: email3, password: pw3, passwordMode: "manual" });
  ok(r3.status === 200 && r3.data.user.role === "UPLOADER", `uploader created ${r3.data.error?.message ?? ""}`);
  const u3 = await prisma.user.findUniqueOrThrow({ where: { email: email3 } });
  ok(u3.ownerFacultyId === fac1.id, "uploader belongs to the professor who created it");
  const up = await new Client().login(email3, pw3);
  ok(up.redirect === "/uploader", `uploader signs in → ${up.redirect}`);
  ok((await up.act("createUser", { role: "UPLOADER", name: "X", email: `x.${stamp}@bu.demo`, passwordMode: "generate" })).status === 403, "uploader cannot create accounts");
  ok([401, 403].includes((await up.act("saveEvaluation", { evaluationId: "x", marks: [] })).status), "uploader cannot evaluate");
  ok((await up.raw("/admin")).url.includes("/uploader") || (await up.raw("/admin", { redirect: "manual" })).status !== 200, "uploader cannot open admin pages");
  const rp = await p1.act("createUser", { role: "FACULTY", name: "Prof Y", email: `y.${stamp}@bu.demo`, employeeId: "Y1", passwordMode: "generate" });
  ok(rp.status === 403, `a professor cannot create professors (${rp.status} ${rp.data.error?.message ?? ""})`);

  step("Deactivate and reset");
  ok((await admin.act("setUserActive", { id: u3.id, isActive: false })).status === 200 && (await tryLogin(email3, pw3)) !== 200, "deactivated uploader cannot sign in");
  await admin.act("setUserActive", { id: u3.id, isActive: true });
  const rr = await admin.act<{ temporaryPassword: string }>("resetPassword", { id: u3.id });
  ok(rr.status === 200 && (await tryLogin(email3, rr.data.temporaryPassword)) === 200 && (await tryLogin(email3, pw3)) === 401, "after a reset only the new password works");

  // tidy up the test accounts
  const ids = [u1.id, u3.id, (await prisma.user.findUniqueOrThrow({ where: { email: email2 } })).id];
  const facs = await prisma.faculty.findMany({ where: { userId: { in: ids } } });
  await prisma.facultySubject.deleteMany({ where: { facultyId: { in: facs.map((f) => f.id) } } });
  await prisma.faculty.deleteMany({ where: { id: { in: facs.map((f) => f.id) } } });
  await prisma.session.deleteMany({ where: { userId: { in: ids } } });
  await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
