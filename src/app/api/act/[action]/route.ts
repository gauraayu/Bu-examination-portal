import { route } from "@/lib/api";
import { notFound, forbidden, badRequest } from "@/lib/errors";
import { ACTIONS } from "@/server/actions";

export const runtime = "nodejs";
export const maxDuration = 300;

/** Every write in the portal goes through here: role check, input validation, then the service (which re-checks access). */
export const POST = route<{ action: string }>({}, async ({ req, user, params }) => {
  const def = ACTIONS[params.action];
  if (!def) throw notFound("Unknown action");
  if (def.roles && !def.roles.includes(user.role)) throw forbidden();
  if (user.mustChangePassword && params.action !== "changePassword") throw forbidden("Change your temporary password first");
  let raw: unknown;
  try { raw = await req.json(); } catch { throw badRequest("Request body must be JSON"); }
  const out = await def.run(user, def.schema.parse(raw));
  return out ?? { ok: true };
});
