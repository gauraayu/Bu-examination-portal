import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { readFileToken } from "@/lib/files/signed-url";
import { canReadFile } from "@/lib/files/access";
import { storage } from "@/lib/files/storage";
import { renderPdfPages } from "@/lib/pdf/render";
import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";
const cache = new Map<string, Buffer>();
const warned = new Set<string>();

/** The file is in the database but not in this server's storage (uploaded on another PC/folder, or a server without shared storage). */
function missing(f: { id: string; storageKey: string; fileName: string }, asImage: boolean) {
  if (!warned.has(f.id)) { warned.add(f.id); console.warn(`[files] not found in storage: ${f.storageKey} (${f.fileName}) — it was uploaded where this server cannot see it. Use shared storage (S3) or upload it again.`); }
  if (!asImage) return NextResponse.json({ error: { message: "This file is not available on this server. Upload it again." } }, { status: 404 });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300" viewBox="0 0 800 300"><rect width="800" height="300" fill="#fff7ed" stroke="#f59e0b" stroke-width="3"/><text x="400" y="130" font-family="Arial,sans-serif" font-size="28" fill="#92400e" text-anchor="middle">File not found on this server</text><text x="400" y="175" font-family="Arial,sans-serif" font-size="18" fill="#92400e" text-anchor="middle">It was uploaded on another computer or folder.</text><text x="400" y="205" font-family="Arial,sans-serif" font-size="18" fill="#92400e" text-anchor="middle">Upload it again, or use shared storage (S3).</text></svg>`;
  return new NextResponse(svg, { headers: { "content-type": "image/svg+xml", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
}
const notFound = (e: unknown) => { const x = e as { code?: string; name?: string; $metadata?: { httpStatusCode?: number } }; return x?.code === "ENOENT" || x?.name === "NoSuchKey" || x?.$metadata?.httpStatusCode === 404; };

/** Serves a private file through a short-lived signed link; ?page=N returns that PDF page as an image. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const t = await readFileToken(token);
  const user = await getSessionUser();
  if (!t || !user || user.id !== t.u) return NextResponse.json({ error: { message: "This link has expired. Reload the page." } }, { status: 403 });
  const f = await prisma.storedFile.findUnique({ where: { id: t.f } });
  if (!f || !(await canReadFile(user, f))) return NextResponse.json({ error: { message: "Access denied" } }, { status: 403 });
  const page = Number(req.nextUrl.searchParams.get("page") ?? 0);
  const headers: Record<string, string> = { "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" };
  if (page > 0 && f.mimeType === "application/pdf") {
    const dpi = Math.min(200, Math.max(60, Number(req.nextUrl.searchParams.get("dpi") ?? 130)));
    const ck = `${f.id}:${page}:${dpi}`;
    let png = cache.get(ck);
    if (!png) {
      let src: Buffer;
      try { src = await (await storage()).get(f.storageKey); } catch (e) { if (notFound(e)) return missing(f, true); throw e; }
      const [p] = await renderPdfPages(src, page, page, dpi);
      if (!p) return NextResponse.json({ error: { message: "Page not found" } }, { status: 404 });
      png = p.png;
      cache.set(ck, png);
      if (cache.size > 300) cache.delete(cache.keys().next().value!);
    }
    return new NextResponse(new Uint8Array(png), { headers: { ...headers, "content-type": "image/png" } });
  }
  let data: Buffer;
  try { data = await (await storage()).get(f.storageKey); } catch (e) { if (notFound(e)) return missing(f, f.mimeType.startsWith("image/")); throw e; }
  return new NextResponse(new Uint8Array(data), { headers: { ...headers, "content-type": f.mimeType, "content-disposition": `${t.d ? "attachment" : "inline"}; filename="${f.fileName.replace(/[^\w.\- ]/g, "_")}"` } });
}