import "server-only";
import { z } from "zod";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { prisma, withTx } from "@/lib/db";
import { audit, notify } from "@/lib/audit";
import { conflict, forbidden, notFound, unprocessable } from "@/lib/errors";
import { storage, newKey, sha256 } from "@/lib/files/storage";
import { renderPdfPages, imagesToPdf } from "@/lib/pdf/render";
import { computeTotal, validateMark, type SchemeQ } from "@/lib/marking";
import { getSetting } from "@/lib/settings";
import { registerJob, enqueue } from "@/lib/jobs";
import type { SessionUser } from "@/lib/auth/session";

/** The evaluator may open only their own evaluations while the assignment is active. */
export async function evaluationAccess(user: SessionUser, evaluationId: string) {
  const ev = await prisma.evaluation.findUnique({ where: { id: evaluationId } });
  if (!ev) throw notFound("Evaluation not found");
  if (user.role !== "FACULTY" || user.facultyId !== ev.facultyId) throw forbidden("This answer sheet is not assigned to you");
  if (ev.batchAssignmentId) { const a = await prisma.batchAssignment.findUnique({ where: { id: ev.batchAssignmentId } }); if (!a?.isActive) throw forbidden("This assignment is no longer active"); }
  if (ev.reevalAssignmentId) { const a = await prisma.reevalAssignment.findUnique({ where: { id: ev.reevalAssignmentId } }); if (!a?.isActive) throw forbidden("This re-evaluation assignment is no longer active"); }
  if (ev.status === "SUPERSEDED") throw forbidden("This evaluation was replaced");
  return ev;
}

export async function schemeForCopy(copyId: string) {
  const c = await prisma.answerCopy.findUniqueOrThrow({ where: { id: copyId } });
  const b = await prisma.uploadBatch.findUniqueOrThrow({ where: { id: c.batchId } });
  const paper = b.questionPaperId ? await prisma.questionPaper.findUnique({ where: { id: b.questionPaperId } }) : null;
  if (!paper || paper.status !== "VERIFIED") throw conflict("The marking scheme for this answer sheet is not verified");
  const questions = await prisma.schemeQuestion.findMany({ where: { paperId: paper.id }, orderBy: { orderIndex: "asc" } });
  return { paper, questions, copy: c, batch: b };
}

const annotationSchema = z.object({ clientId: z.string().max(60), page: z.number().int().min(1), type: z.enum(["pen", "bluepen", "highlight", "tick", "cross", "underline", "arrow", "circle", "rect", "text", "comment", "stamp"]), data: z.record(z.string(), z.unknown()) });
export const saveInput = z.object({
  marks: z.array(z.object({ questionId: z.string(), marks: z.number().nullable(), notAttempted: z.boolean().optional(), remarks: z.string().max(500).optional().nullable() })),
  annotations: z.array(annotationSchema).max(3000),
  overallRemarks: z.string().max(2000).optional().nullable(),
  submit: z.boolean().optional(),
});

/** Saves a draft or submits. Marks are checked against each question's maximum on the server. Ticks/crosses never set marks. */
export async function saveEvaluation(user: SessionUser, evaluationId: string, i: z.infer<typeof saveInput>) {
  const ev = await evaluationAccess(user, evaluationId);
  if (ev.status === "SUBMITTED") throw conflict("This answer sheet has already been submitted");
  const { questions, copy, batch } = await schemeForCopy(ev.copyId);
  const step = await getSetting("markStep", copy.collegeId);
  const scheme: SchemeQ[] = questions.map((q) => ({ id: q.id, parentId: q.parentId, number: q.number, maxMarks: q.maxMarks, choiceGroup: q.choiceGroup, choiceCount: q.choiceCount, orderIndex: q.orderIndex }));
  const leaves = scheme.filter((q) => !scheme.some((k) => k.parentId === q.id));
  const errs: string[] = [];
  for (const m of i.marks) {
    const q = scheme.find((s) => s.id === m.questionId);
    if (!q) { errs.push("Unknown question"); continue; }
    if (!leaves.includes(q)) { errs.push(`${q.number}: enter marks for its parts`); continue; }
    const e = validateMark(q, m, step);
    if (e) errs.push(e);
  }
  // "Attempt any N": marks may be given in at most N questions of a choice group (checked here, not only on screen).
  {
    const groupTop = (q: SchemeQ): SchemeQ => (q.parentId ? groupTop(scheme.find((s) => s.id === q.parentId)!) : q);
    const markedTops = new Map<string, Set<string>>();
    for (const m of i.marks) {
      if (m.marks == null || m.notAttempted) continue;
      const q = scheme.find((s) => s.id === m.questionId); if (!q) continue;
      const top = groupTop(q);
      if (!top.choiceGroup || !top.choiceCount) continue;
      markedTops.set(top.choiceGroup, (markedTops.get(top.choiceGroup) ?? new Set()).add(top.id));
    }
    for (const [g, ids] of markedTops) {
      const n = scheme.find((s) => s.choiceGroup === g)?.choiceCount ?? 0;
      if (n && ids.size > n) errs.push(`Only ${n} question${n === 1 ? "" : "s"} can be marked in this choice group (attempt any ${n}); marks were entered in ${ids.size}: ${[...ids].map((id) => scheme.find((s) => s.id === id)?.number).join(", ")}.`);
    }
  }
  if (errs.length) throw unprocessable(errs.join(" "), { errors: errs });
  if (i.submit) {
    const byQ = new Map(i.marks.map((m) => [m.questionId, m]));
    const groupOf = (q: SchemeQ): SchemeQ => (q.parentId ? groupOf(scheme.find((s) => s.id === q.parentId)!) : q);
    const missing = leaves.filter((l) => { const m = byQ.get(l.id); return !m || (m.marks == null && !m.notAttempted); }).filter((l) => !groupOf(l).choiceGroup);
    if (missing.length) throw unprocessable(`Enter marks or mark "Not attempted" for: ${missing.map((q) => q.number).join(", ")}`);
  }
  const t = computeTotal(scheme, i.marks.map((m) => ({ questionId: m.questionId, marks: m.marks, notAttempted: m.notAttempted })));
  await withTx(async (tx) => {
    await tx.questionMark.deleteMany({ where: { evaluationId } });
    if (i.marks.length) await tx.questionMark.createMany({ data: i.marks.map((m) => ({ evaluationId, questionId: m.questionId, marks: m.notAttempted ? null : m.marks, notAttempted: !!m.notAttempted, remarks: m.remarks ?? null })) });
    await tx.annotation.deleteMany({ where: { evaluationId } });
    if (i.annotations.length) await tx.annotation.createMany({ data: i.annotations.map((a) => ({ evaluationId, clientId: a.clientId, page: a.page, type: a.type, data: a.data as never })) });
    await tx.evaluation.update({ where: { id: evaluationId }, data: { status: i.submit ? "SUBMITTED" : "DRAFT", totalMarks: t.total, overallRemarks: i.overallRemarks ?? null, startedAt: ev.startedAt ?? new Date(), submittedAt: i.submit ? new Date() : null } });
    if (ev.kind === "ORIGINAL" && (batch.status === "ASSIGNED")) await tx.uploadBatch.update({ where: { id: batch.id }, data: { status: "IN_EVALUATION" } });
  });
  if (i.submit) await afterSubmit(user, evaluationId, t.total);
  return { total: t.total, maxTotal: t.maxTotal, status: i.submit ? "SUBMITTED" : "DRAFT" };
}

async function afterSubmit(user: SessionUser, evaluationId: string, total: number) {
  const ev = await prisma.evaluation.findUniqueOrThrow({ where: { id: evaluationId } });
  const copy = await prisma.answerCopy.findUniqueOrThrow({ where: { id: ev.copyId } });
  await enqueue(prisma, "ANNOTATE", { evaluationId });
  if (ev.kind === "ORIGINAL") {
    const es = await prisma.examSubject.findUniqueOrThrow({ where: { id: copy.examSubjectId } });
    const st = await prisma.student.findUniqueOrThrow({ where: { id: copy.studentId! } });
    await prisma.result.upsert({
      where: { examSubjectId_studentId: { examSubjectId: es.id, studentId: st.id } },
      create: { collegeId: copy.collegeId, examinationId: es.examinationId, examSubjectId: es.id, studentId: st.id, sectionId: st.sectionId, copyId: copy.id, evaluationId, marks: total, maxMarks: es.maxMarks, isPass: total >= es.passMarks, status: "SUBMITTED" },
      update: { copyId: copy.id, evaluationId, marks: total, isPass: total >= es.passMarks, isAbsent: false, status: "SUBMITTED" },
    });
    const left = await prisma.evaluation.count({ where: { batchAssignmentId: ev.batchAssignmentId, status: { not: "SUBMITTED" } } });
    if (!left) {
      const b = await prisma.uploadBatch.update({ where: { id: copy.batchId }, data: { status: "EVALUATED" } });
      const owner = await prisma.faculty.findUniqueOrThrow({ where: { id: b.responsibleFacultyId } });
      const admins = await prisma.user.findMany({ where: { collegeId: b.collegeId, role: "COLLEGE_ADMIN" } });
      await notify(prisma, [owner.userId, ...admins.map((a) => a.id)], { title: `Batch ${b.code} evaluated`, body: "All answer sheets of this batch have been evaluated. Results are awaiting verification and publication.", link: "/faculty/results" });
    }
  } else {
    const ra = await prisma.reevalAssignment.findUniqueOrThrow({ where: { id: ev.reevalAssignmentId! } });
    const r = await prisma.reevalRequest.update({ where: { id: ra.requestId }, data: { status: "EVALUATED", revisedMarks: total } });
    const mgrs = await prisma.user.findMany({ where: { collegeId: r.collegeId, role: { in: ["REEVAL_MANAGER", "COLLEGE_ADMIN"] } } });
    await notify(prisma, mgrs.map((m) => m.id), { title: `Re-evaluation ${r.code} completed`, body: "The comparison report is ready for approval.", link: `/reeval/requests/${r.id}` });
  }
  await audit(prisma, { user, collegeId: copy.collegeId, action: ev.kind === "ORIGINAL" ? "EVALUATION_SUBMITTED" : "REEVALUATION_SUBMITTED", entityType: "Evaluation", entityId: evaluationId, summary: `${copy.anonymousId}: ${total}` });
}

// ───────── Annotated PDF ─────────

type Ann = { page: number; type: string; data: Record<string, unknown> };
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Draws saved annotations (stored in page-relative 0..1 coordinates) on top of the masked pages. */
export async function buildAnnotatedPdf(evaluationId: string) {
  const ev = await prisma.evaluation.findUniqueOrThrow({ where: { id: evaluationId } });
  const copy = await prisma.answerCopy.findUniqueOrThrow({ where: { id: ev.copyId } });
  const masked = await prisma.storedFile.findUniqueOrThrow({ where: { id: copy.maskedFileId! } });
  const st = await storage();
  const pages = await renderPdfPages(await st.get(masked.storageKey), 1, masked.pageCount ?? copy.pageCount, 110);
  const anns = (await prisma.annotation.findMany({ where: { evaluationId } })) as unknown as Ann[];
  const marks = await prisma.questionMark.findMany({ where: { evaluationId } });
  const qs = await prisma.schemeQuestion.findMany({ where: { id: { in: marks.map((m) => m.questionId) } } });
  const out: { png: Buffer; width: number; height: number }[] = [];
  for (const [i, p] of pages.entries()) {
    const img = await loadImage(p.png);
    const cv = createCanvas(p.width, p.height);
    const g = cv.getContext("2d");
    g.drawImage(img, 0, 0);
    const W = p.width, H = p.height, lw = Math.max(2, W / 400);
    for (const a of anns.filter((x) => x.page === i + 1)) {
      const d = a.data;
      const color = a.type === "bluepen" ? "#1d4ed8" : a.type === "highlight" ? "rgba(250,204,21,0.35)" : "#c81e1e";
      g.strokeStyle = color; g.fillStyle = color; g.lineWidth = a.type === "highlight" ? lw * 7 : lw; g.lineCap = "round"; g.lineJoin = "round";
      const pts = (Array.isArray(d.points) ? d.points : []) as number[];
      if (["pen", "bluepen", "highlight"].includes(a.type) && pts.length >= 4) { g.beginPath(); g.moveTo(pts[0] * W, pts[1] * H); for (let k = 2; k < pts.length; k += 2) g.lineTo(pts[k] * W, pts[k + 1] * H); g.stroke(); }
      const x = num(d.x) * W, y = num(d.y) * H, s = num(d.size, 0.03) * W;
      if (a.type === "tick") { g.lineWidth = lw * 1.6; g.beginPath(); g.moveTo(x - s * 0.5, y); g.lineTo(x - s * 0.1, y + s * 0.45); g.lineTo(x + s * 0.6, y - s * 0.55); g.stroke(); }
      if (a.type === "cross") { g.lineWidth = lw * 1.6; g.beginPath(); g.moveTo(x - s / 2, y - s / 2); g.lineTo(x + s / 2, y + s / 2); g.moveTo(x + s / 2, y - s / 2); g.lineTo(x - s / 2, y + s / 2); g.stroke(); }
      if (a.type === "underline") { g.beginPath(); g.moveTo(num(d.x1) * W, num(d.y1) * H); g.lineTo(num(d.x2) * W, num(d.y2) * H); g.stroke(); }
      if (a.type === "arrow") {
        const ax1 = num(d.x1) * W, ay1 = num(d.y1) * H, ax2 = num(d.x2) * W, ay2 = num(d.y2) * H, ang = Math.atan2(ay2 - ay1, ax2 - ax1), h = lw * 6;
        g.beginPath(); g.moveTo(ax1, ay1); g.lineTo(ax2, ay2); g.moveTo(ax2 - h * Math.cos(ang - 0.45), ay2 - h * Math.sin(ang - 0.45)); g.lineTo(ax2, ay2); g.lineTo(ax2 - h * Math.cos(ang + 0.45), ay2 - h * Math.sin(ang + 0.45)); g.stroke();
      }
      if (a.type === "rect") g.strokeRect(x, y, num(d.w) * W, num(d.h) * H);
      if (a.type === "circle") { g.beginPath(); g.ellipse(x + (num(d.w) * W) / 2, y + (num(d.h) * H) / 2, Math.abs(num(d.w) * W) / 2, Math.abs(num(d.h) * H) / 2, 0, 0, Math.PI * 2); g.stroke(); }
      if (a.type === "text" || a.type === "comment" || a.type === "stamp") {
        const fs = Math.round(W / (a.type === "stamp" ? 30 : 48));
        g.font = `${a.type === "stamp" ? "bold " : ""}${fs}px sans-serif`;
        const t = String(d.text ?? "");
        if (a.type === "comment") { g.fillStyle = "rgba(254,243,199,0.95)"; const w = g.measureText(t).width + fs; g.fillRect(x, y - fs, w, fs * 1.5); g.fillStyle = "#92400e"; }
        if (a.type === "stamp") { const w = g.measureText(t).width + fs; g.strokeRect(x - fs / 2, y - fs * 1.1, w, fs * 1.6); }
        g.fillText(t, x, y);
      }
    }
    if (i === 0) {
      // Marks summary inside the cover's "For examiner's use only" box.
      const bx = W * 0.09, by = H * 0.75, bw = W * 0.82, bh = H * 0.13;
      g.fillStyle = "rgba(255,255,255,0.94)"; g.fillRect(bx, by, bw, bh);
      g.strokeStyle = "#c81e1e"; g.lineWidth = lw; g.strokeRect(bx, by, bw, bh);
      g.fillStyle = "#c81e1e"; const fs = Math.round(W / 55); g.font = `bold ${fs}px sans-serif`;
      g.fillText(`Total marks: ${ev.totalMarks ?? 0}`, bx + fs * 0.6, by + fs * 1.4);
      g.font = `${Math.round(fs * 0.75)}px sans-serif`;
      const ordered = marks.map((m) => ({ m, q: qs.find((x) => x.id === m.questionId) })).sort((a, b) => (a.q?.orderIndex ?? 0) - (b.q?.orderIndex ?? 0));
      ordered.slice(0, 24).forEach(({ m, q }, k) => g.fillText(`${q?.number ?? "?"}: ${m.notAttempted ? "NA" : m.marks ?? "-"}`, bx + fs * 0.6 + (k % 6) * (bw / 6), by + fs * 2.9 + Math.floor(k / 6) * fs * 1.05));
    }
    out.push({ png: await cv.encode("png"), width: W, height: H });
  }
  const pdf = await imagesToPdf(out, `${copy.anonymousId} evaluated`);
  const key = newKey("annotated");
  await st.put(key, pdf, "application/pdf");
  const f = await prisma.storedFile.create({ data: { collegeId: copy.collegeId, storageKey: key, fileName: `${copy.anonymousId}-${ev.kind === "ORIGINAL" ? "evaluated" : "re-evaluated"}.pdf`, mimeType: "application/pdf", sizeBytes: pdf.length, sha256: sha256(pdf), pageCount: out.length, kind: "ANNOTATED", refId: ev.id } });
  await prisma.evaluation.update({ where: { id: ev.id }, data: { annotatedFileId: f.id } });
}
registerJob("ANNOTATE", async (job) => buildAnnotatedPdf(job.payload.evaluationId as string));

/** Ordered list of an evaluator's copies within one assignment, for "Evaluating Copy 12 of 60". */
export async function queueFor(ev: { facultyId: string; batchAssignmentId: string | null; reevalAssignmentId: string | null; kind: string }) {
  const list = ev.batchAssignmentId
    ? await prisma.evaluation.findMany({ where: { batchAssignmentId: ev.batchAssignmentId }, select: { id: true, copyId: true, status: true } })
    : await prisma.evaluation.findMany({ where: { facultyId: ev.facultyId, kind: "REEVAL", status: { not: "SUPERSEDED" } }, select: { id: true, copyId: true, status: true } });
  const copies = new Map((await prisma.answerCopy.findMany({ where: { id: { in: list.map((l) => l.copyId) } }, select: { id: true, anonymousId: true } })).map((c) => [c.id, c.anonymousId ?? ""]));
  return list.map((l) => ({ id: l.id, status: l.status, anonymousId: copies.get(l.copyId) ?? "" })).sort((a, b) => a.anonymousId.localeCompare(b.anonymousId));
}
