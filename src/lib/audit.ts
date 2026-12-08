import "server-only";
import type { Db } from "@/lib/db";
import type { SessionUser } from "@/lib/auth/session";

export async function audit(db: Db, a: { user?: Pick<SessionUser, "id" | "name" | "collegeId"> | null; collegeId?: string | null; action: string; entityType: string; entityId?: string | null; summary?: string; metadata?: unknown; ip?: string | null }) {
  await db.auditLog.create({
    data: {
      collegeId: a.collegeId ?? a.user?.collegeId ?? null, actorId: a.user?.id ?? null, actorName: a.user?.name ?? null,
      action: a.action, entityType: a.entityType, entityId: a.entityId ?? null, summary: a.summary ?? null,
      metadata: (a.metadata ?? undefined) as never, ip: a.ip ?? null,
    },
  });
}

export async function notify(db: Db, userIds: (string | null | undefined)[], n: { title: string; body: string; link?: string }) {
  const ids = [...new Set(userIds.filter(Boolean))] as string[];
  if (ids.length) await db.notification.createMany({ data: ids.map((userId) => ({ userId, ...n })) });
}
