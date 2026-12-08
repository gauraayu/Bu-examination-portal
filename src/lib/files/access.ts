import "server-only";
import type { StoredFile } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";

/**
 * Who may open which stored file. Checked on every request, even with a valid signed link.
 *  - Masked copies: the assigned evaluator / re-evaluator (while assigned), the batch's uploader and owner, admins.
 *  - Original scans, page images, registers, original copies: the batch's uploader and owner, and admins.
 *  - Annotated copies: their evaluator; the batch owner after submission; admins and re-evaluation managers.
 *  - Question papers / model answers: staff of the same college.
 */
export async function canReadFile(user: SessionUser, f: StoredFile): Promise<boolean> {
  if (user.role === "SUPER_ADMIN") return true;
  if (f.collegeId && user.collegeId !== f.collegeId) return false;
  if (user.role === "COLLEGE_ADMIN") return true;
  if (f.createdById === user.id && !["COPY_MASKED", "ANNOTATED"].includes(f.kind)) return true;

  const batchRole = async (batchId: string | null | undefined) => {
    if (!batchId) return false;
    const b = await prisma.uploadBatch.findUnique({ where: { id: batchId } });
    return !!b && (b.uploaderUserId === user.id || (!!user.facultyId && (user.role === "FACULTY" || user.role === "UPLOADER") && b.responsibleFacultyId === user.facultyId));
  };

  switch (f.kind) {
    case "QUESTION_PAPER": case "MODEL_ANSWER": return true;
    case "SCAN": case "MAPPING": case "PAGE_IMAGE": return batchRole(f.refId);
    case "COPY_ORIGINAL": { const c = f.refId ? await prisma.answerCopy.findUnique({ where: { id: f.refId } }) : null; return batchRole(c?.batchId); }
    case "COPY_MASKED": {
      const c = f.refId ? await prisma.answerCopy.findUnique({ where: { id: f.refId } }) : null;
      if (!c) return false;
      if (user.role === "REEVAL_MANAGER") return true;
      if (user.role === "FACULTY" && (await prisma.evaluation.findFirst({ where: { copyId: c.id, facultyId: user.facultyId!, status: { not: "SUPERSEDED" } } }))) return true;
      return batchRole(c.batchId);
    }
    case "ANNOTATED": {
      const ev = f.refId ? await prisma.evaluation.findUnique({ where: { id: f.refId } }) : null;
      if (!ev) return false;
      if (user.role === "REEVAL_MANAGER") return true;
      if (user.role === "FACULTY" && ev.facultyId === user.facultyId) return true;
      const c = await prisma.answerCopy.findUnique({ where: { id: ev.copyId } });
      if (!c || ev.status !== "SUBMITTED") return false;
      const b = await prisma.uploadBatch.findUnique({ where: { id: c.batchId } });
      return !!b && user.role === "FACULTY" && b.responsibleFacultyId === user.facultyId && ev.kind === "ORIGINAL";
    }
    case "SUPPORTING_DOC": return user.role === "REEVAL_MANAGER";
    default: return false;
  }
}
