import "server-only";
import crypto from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Role } from "@prisma/client";
import { prisma } from "@/lib/db";
import { HOME } from "@/lib/roles";

export const SESSION_COOKIE = "bu_session";
const TTL_HOURS = Number(process.env.SESSION_TTL_HOURS ?? 12);
const REMEMBER_DAYS = Number(process.env.REMEMBER_ME_DAYS ?? 30);
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");

export type SessionUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  collegeId: string | null;
  collegeName: string | null;
  /** FACULTY: own faculty id. UPLOADER: the responsible faculty they work for. */
  facultyId: string | null;
  mustChangePassword: boolean;
};

export function clientIp(h: Headers) {
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || null;
}

export async function createSession(userId: string, remember = false) {
  const token = crypto.randomBytes(32).toString("base64url");
  const h = await headers();
  const expiresAt = new Date(Date.now() + (remember ? REMEMBER_DAYS * 24 : TTL_HOURS) * 3600_000);
  await prisma.session.create({ data: { userId, tokenHash: sha(token), expiresAt, ip: clientIp(h), userAgent: h.get("user-agent")?.slice(0, 300) ?? null } });
  (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", ...(remember ? { expires: expiresAt } : {}) });
}

export async function destroySession() {
  const c = await cookies();
  const t = c.get(SESSION_COOKIE)?.value;
  if (t) await prisma.session.updateMany({ where: { tokenHash: sha(t), revokedAt: null }, data: { revokedAt: new Date() } });
  c.delete(SESSION_COOKIE);
}

export async function revokeAllSessions(userId: string) {
  await prisma.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

export async function loadUserByToken(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const s = await prisma.session.findUnique({ where: { tokenHash: sha(token) } });
  if (!s || s.revokedAt || s.expiresAt < new Date()) return null;
  const u = await prisma.user.findUnique({ where: { id: s.userId } });
  if (!u || !u.isActive) return null;
  if (Date.now() - s.lastSeenAt.getTime() > 60_000)
    await prisma.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date(), expiresAt: new Date(Math.max(s.expiresAt.getTime(), Date.now() + TTL_HOURS * 3600_000)) } });
  const [college, faculty] = await Promise.all([
    u.collegeId ? prisma.college.findUnique({ where: { id: u.collegeId } }) : null,
    u.role === "FACULTY" ? prisma.faculty.findUnique({ where: { userId: u.id } }) : null,
  ]);
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, collegeId: u.collegeId, collegeName: college?.name ?? null,
    facultyId: u.role === "FACULTY" ? faculty?.id ?? null : u.role === "UPLOADER" ? u.ownerFacultyId : null,
    mustChangePassword: u.mustChangePassword,
  };
}

export async function getSessionUser() {
  return loadUserByToken((await cookies()).get(SESSION_COOKIE)?.value);
}

/** For pages: signed-in user with one of the roles, else redirect. */
export async function requireUser(roles?: Role[]): Promise<SessionUser> {
  const u = await getSessionUser();
  if (!u) redirect("/login");
  if (u.mustChangePassword) redirect("/change-password");
  if (roles && !roles.includes(u.role)) redirect(HOME[u.role]);
  return u;
}
