import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { readFileToken } from "@/lib/files/signed-url";
import { canReadFile } from "@/lib/files/access";
import { storage } from "@/lib/files/storage";
import { renderPdfPages } from "@/lib/pdf/render";
import { getSessionUser } from "@/lib/auth/session";

export const runtime = "nodejs";
const cache = new Map<string, Buffer>();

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
      const [p] = await renderPdfPages(await (await storage()).get(f.storageKey), page, page, dpi);
      if (!p) return NextResponse.json({ error: { message: "Page not found" } }, { status: 404 });
      png = p.png;
      cache.set(ck, png);
      if (cache.size > 300) cache.delete(cache.keys().next().value!);
    }
    return new NextResponse(new Uint8Array(png), { headers: { ...headers, "content-type": "image/png" } });
  }
  const data = await (await storage()).get(f.storageKey);
  return new NextResponse(new Uint8Array(data), { headers: { ...headers, "content-type": f.mimeType, "content-disposition": `${t.d ? "attachment" : "inline"}; filename="${f.fileName.replace(/[^\w.\- ]/g, "_")}"` } });
}
