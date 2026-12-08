import { z } from "zod";
import { prisma } from "@/lib/db";
import { route, body } from "@/lib/api";
import { verifyPassword } from "@/lib/auth/password";
import { createSession } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { unauthorized, AppError } from "@/lib/errors";
import { HOME } from "@/lib/roles";

const attempts = new Map<string, { n: number; until: number }>();

export const POST = route({ public: true }, async ({ req, ip }) => {
  const i = await body(req, z.object({ identifier: z.string().trim().min(2).max(120), password: z.string().min(1).max(200), remember: z.boolean().optional() }));
  const key = `${ip}:${i.identifier.toLowerCase()}`;
  const a = attempts.get(key);
  if (a && a.until > Date.now()) throw new AppError(429, "Too many attempts. Please wait a few minutes and try again.", "RATE_LIMITED");
  let user = await prisma.user.findUnique({ where: { email: i.identifier.toLowerCase() } });
  if (!user) {
    const f = await prisma.faculty.findMany({ where: { employeeId: i.identifier.toUpperCase() } });
    if (f.length === 1) user = await prisma.user.findUnique({ where: { id: f[0].userId } });
  }
  const ok = user && user.isActive && (await verifyPassword(i.password, user.passwordHash));
  if (!ok || !user) {
    const n = (a?.n ?? 0) + 1;
    attempts.set(key, { n, until: n >= 5 ? Date.now() + 10 * 60_000 : 0 });
    if (user) await audit(prisma, { user: { id: user.id, name: user.name, collegeId: user.collegeId }, action: "LOGIN_FAILED", entityType: "User", entityId: user.id, ip });
    throw unauthorized(user && !user.isActive ? "This account is deactivated. Contact your college administrator." : "The email / employee ID or password is incorrect.");
  }
  attempts.delete(key);
  await createSession(user.id, !!i.remember);
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await audit(prisma, { user: { id: user.id, name: user.name, collegeId: user.collegeId }, action: "LOGIN", entityType: "User", entityId: user.id, ip });
  return { redirect: user.mustChangePassword ? "/change-password" : HOME[user.role] };
});
