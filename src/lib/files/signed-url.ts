import "server-only";
import { SignJWT, jwtVerify } from "jose";

const secret = () => {
  const s = process.env.FILE_URL_SECRET;
  if (!s || s.length < 24) throw new Error("FILE_URL_SECRET must be set (24+ random characters)");
  return new TextEncoder().encode(s);
};
export type FileToken = { f: string; u: string; d?: 1 };

/** Short-lived link to a file, bound to one user; access is re-checked on every request. */
export async function signedFileUrl(fileId: string, userId: string, opts?: { download?: boolean; ttl?: number }) {
  const t = await new SignJWT({ f: fileId, u: userId, ...(opts?.download ? { d: 1 } : {}) }).setProtectedHeader({ alg: "HS256" })
    .setExpirationTime(`${opts?.ttl ?? Number(process.env.FILE_URL_TTL_SECONDS ?? 600)}s`).sign(secret());
  return `/api/files/${t}`;
}
export async function readFileToken(t: string): Promise<FileToken | null> {
  try { const { payload } = await jwtVerify(t, secret(), { algorithms: ["HS256"] }); return payload as unknown as FileToken; } catch { return null; }
}
