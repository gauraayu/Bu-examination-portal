export class AppError extends Error {
  constructor(public status: number, message: string, public code = "ERROR", public details?: unknown) { super(message); }
}
export const badRequest = (m: string, d?: unknown) => new AppError(400, m, "BAD_REQUEST", d);
export const unauthorized = (m = "Please sign in") => new AppError(401, m, "UNAUTHORIZED");
export const forbidden = (m = "You do not have permission to do this") => new AppError(403, m, "FORBIDDEN");
export const notFound = (m = "Not found") => new AppError(404, m, "NOT_FOUND");
export const conflict = (m: string, d?: unknown) => new AppError(409, m, "CONFLICT", d);
export const unprocessable = (m: string, d?: unknown) => new AppError(422, m, "UNPROCESSABLE", d);

export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const err = e as { code?: string; message?: string; issues?: { path: (string | number)[]; message: string }[] };
  if (err?.issues) return unprocessable(err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; "));
  if (err?.code === "P2002" || /duplicate key/i.test(String(err?.message))) return conflict("A record with these details already exists");
  if (err?.code === "P2025") return notFound();
  console.error(e);
  return new AppError(500, "Something went wrong on the server. Please try again.", "SERVER_ERROR");
}
