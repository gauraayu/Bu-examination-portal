import "server-only";
import { prisma } from "./db";

/**
 * Tells the people who can fix it — the college admins and the Super Admins — through the bell, when OCR or
 * Gemini stops working (quota used up, key refused, budget reached). The same alert is sent at most once a day.
 */
export async function alertAdmins(collegeId: string | null | undefined, title: string, body: string, link?: string) {
  try {
    const since = new Date(Date.now() - 24 * 3600_000);
    if (await prisma.notification.findFirst({ where: { title, createdAt: { gte: since } } })) return;
    const users = await prisma.user.findMany({ where: { OR: [{ role: "SUPER_ADMIN" }, ...(collegeId ? [{ role: "COLLEGE_ADMIN" as const, collegeId }] : [])], isActive: true }, select: { id: true, role: true } });
    if (!users.length) return;
    await prisma.notification.createMany({ data: users.map((u) => ({ userId: u.id, title, body, link: link ?? (process.env.NEXT_PUBLIC_SHOW_OCR_COST === "1" ? (u.role === "SUPER_ADMIN" ? "/super/ocr" : "/admin/ocr") : u.role === "SUPER_ADMIN" ? "/super" : "/admin") })) });
    console.warn(`[alert] ${title}: ${body}`);
  } catch (e) { console.warn(`[alert] could not send "${title}": ${(e as Error).message}`); }
}
