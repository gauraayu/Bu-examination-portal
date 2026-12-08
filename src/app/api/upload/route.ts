import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { route, body } from "@/lib/api";
import { storage, newKey, sha256 } from "@/lib/files/storage";
import { pdfPageCount, imagePages } from "@/lib/pdf/render";
import { notFound, unprocessable } from "@/lib/errors";

export const runtime = "nodejs";
const MAX = Number(process.env.MAX_UPLOAD_MB ?? 1024) * 1024 * 1024;
const TYPES: Record<string, RegExp> = {
  "application/pdf": /\.pdf$/i, "image/tiff": /\.tiff?$/i, "image/jpeg": /\.jpe?g$/i, "image/png": /\.png$/i,
  "text/csv": /\.csv$/i, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": /\.xlsx$/i, "application/vnd.ms-excel": /\.csv$/i,
};
const MAGIC: [string, number[]][] = [["application/pdf", [0x25, 0x50, 0x44, 0x46]], ["image/png", [0x89, 0x50, 0x4e, 0x47]], ["image/jpeg", [0xff, 0xd8, 0xff]], ["image/tiff", [0x49, 0x49, 0x2a]], ["image/tiff", [0x4d, 0x4d, 0x00]], ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", [0x50, 0x4b, 0x03, 0x04]]];

/** Start a resumable upload. */
export const POST = route({}, async ({ req, user }) => {
  const url = new URL(req.url);
  if (url.searchParams.get("finish")) return finish(url.searchParams.get("id")!, user.id, user.collegeId);
  const i = await body(req, z.object({ fileName: z.string().min(1).max(200), mimeType: z.string(), totalBytes: z.number().int().positive(), kind: z.string().optional() }));
  const re = TYPES[i.mimeType];
  if (!re || !re.test(i.fileName)) throw unprocessable("Allowed files: PDF, TIFF, JPEG, PNG, Excel (.xlsx) and CSV");
  if (i.totalBytes > MAX) throw unprocessable(`The file is larger than the ${MAX / 1024 / 1024} MB limit`);
  const s = await prisma.uploadSession.create({ data: { userId: user.id, fileName: i.fileName, mimeType: i.mimeType, totalBytes: i.totalBytes, tempKey: newKey("tmp", "part") } });
  return { id: s.id };
});

/** How much of an upload the server already has (for resuming). */
export const GET = route({}, async ({ req, user }) => {
  const s = await prisma.uploadSession.findUnique({ where: { id: new URL(req.url).searchParams.get("id") ?? "" } });
  if (!s || s.userId !== user.id) throw notFound();
  return { received: s.received, done: !!s.fileId };
});

/** Append one part. The offset must match what the server has, so a retried part is never written twice. */
export const PUT = route({}, async ({ req, user }) => {
  const url = new URL(req.url);
  const s = await prisma.uploadSession.findUnique({ where: { id: url.searchParams.get("id") ?? "" } });
  if (!s || s.userId !== user.id || s.fileId) throw notFound("Upload not found");
  const offset = Number(url.searchParams.get("offset"));
  if (offset !== s.received) return NextResponse.json({ received: s.received });
  const buf = Buffer.from(await req.arrayBuffer());
  if (s.received + buf.length > s.totalBytes) throw unprocessable("More data than announced");
  await (await storage()).append(s.tempKey, buf);
  const r = await prisma.uploadSession.update({ where: { id: s.id }, data: { received: { increment: buf.length } } });
  return { received: r.received };
});

async function finish(id: string, userId: string, collegeId: string | null) {
  const s = await prisma.uploadSession.findUnique({ where: { id } });
  if (!s || s.userId !== userId) throw notFound();
  if (s.fileId) return { file: await prisma.storedFile.findUnique({ where: { id: s.fileId } }) };
  if (s.received !== s.totalBytes) throw unprocessable("The upload is incomplete");
  const st = await storage();
  const data = await st.get(s.tempKey);
  const magic = MAGIC.find(([, sig]) => sig.every((b, i) => data[i] === b))?.[0];
  if (s.mimeType !== "text/csv" && s.mimeType !== "application/vnd.ms-excel" && magic !== s.mimeType) { await st.remove(s.tempKey); throw unprocessable("The file content does not match its type. It may be damaged or renamed."); }
  let pageCount: number | null = null;
  if (s.mimeType === "application/pdf") {
    try { pageCount = await pdfPageCount(data); } catch { await st.remove(s.tempKey); throw unprocessable("This PDF could not be opened. It may be damaged or password-protected."); }
    if (!pageCount) throw unprocessable("This PDF has no pages");
  } else if (s.mimeType === "image/tiff") {
    try { pageCount = (await imagePages(data, s.mimeType)).length; } catch { await st.remove(s.tempKey); throw unprocessable("This TIFF image could not be read"); }
  } else if (s.mimeType.startsWith("image/")) pageCount = 1;
  const key = newKey("uploads", s.fileName.split(".").pop()?.toLowerCase());
  await st.put(key, data, s.mimeType);
  await st.remove(s.tempKey);
  const f = await prisma.storedFile.create({ data: { collegeId, storageKey: key, fileName: s.fileName, mimeType: s.mimeType, sizeBytes: data.length, sha256: sha256(data), pageCount, kind: "UPLOAD", createdById: userId } });
  await prisma.uploadSession.update({ where: { id: s.id }, data: { fileId: f.id } });
  return { file: { id: f.id, fileName: f.fileName, pageCount: f.pageCount, sizeBytes: f.sizeBytes } };
}
