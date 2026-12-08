import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import type { Role } from "@prisma/client";
import type { ZodType } from "zod";
import { AppError, forbidden, toAppError, unauthorized, badRequest } from "@/lib/errors";
import { clientIp, getSessionUser, type SessionUser } from "@/lib/auth/session";

export type Ctx<P> = { req: NextRequest; user: SessionUser; params: P; ip: string | null };

export function errorResponse(e: unknown) {
  const err = toAppError(e);
  return NextResponse.json({ error: { message: err.message, code: err.code, details: err.details } }, { status: err.status });
}

/** API route wrapper: auth, role check, same-origin check for writes, JSON errors. */
export function route<P = Record<string, string>>(opts: { roles?: Role[]; public?: boolean }, handler: (ctx: Ctx<P>) => Promise<unknown>) {
  return async (req: NextRequest, ctx: { params: Promise<P> }) => {
    try {
      if (req.method !== "GET" && req.method !== "HEAD") {
        const origin = req.headers.get("origin");
        if (origin && new URL(origin).host !== req.headers.get("host")) throw forbidden("Cross-site request blocked");
      }
      const user = opts.public ? (null as unknown as SessionUser) : await getSessionUser();
      if (!opts.public) {
        if (!user) throw unauthorized();
        if (opts.roles && !opts.roles.includes(user.role)) throw forbidden();
      }
      const out = await handler({ req, user: user as SessionUser, params: await ctx.params, ip: clientIp(req.headers) });
      if (out instanceof Response) return out;
      return NextResponse.json(out ?? { ok: true });
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export async function body<T>(req: NextRequest, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try { raw = await req.json(); } catch { throw badRequest("Request body must be JSON"); }
  return schema.parse(raw);
}

/** College scope a request acts on: own college, or ?collegeId= for Super Admin. */
export function scopeCollege(user: SessionUser, requested?: string | null): string {
  if (user.role === "SUPER_ADMIN") { if (!requested) throw badRequest("collegeId is required"); return requested; }
  if (!user.collegeId) throw forbidden("No college assigned to this account");
  if (requested && requested !== user.collegeId) throw forbidden("You can only access your own college");
  return user.collegeId;
}
export { AppError };
