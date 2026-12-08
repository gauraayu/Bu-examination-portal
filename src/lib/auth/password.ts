import bcrypt from "bcryptjs";
import { randomInt } from "node:crypto";
export const hashPassword = (p: string) => bcrypt.hash(p, 12);
export const verifyPassword = (p: string, h: string) => bcrypt.compare(p, h);
/** University password rule: 10+ characters with upper-case, lower-case and a digit. */
export function passwordPolicyError(p: string): string | null {
  if (p.length < 10) return "Password must be at least 10 characters.";
  if (!/[A-Z]/.test(p) || !/[a-z]/.test(p) || !/\d/.test(p)) return "Password must include an upper-case letter, a lower-case letter and a digit.";
  return null;
}
/** Readable, cryptographically random password for new accounts (no look-alike characters such as 0/O, 1/l). */
export function tempPassword() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZ", b = "abcdefghijkmnpqrstuvwxyz", d = "23456789", sym = "@#$%&*";
  const pick = (set: string, n: number) => Array.from({ length: n }, () => set[randomInt(set.length)]).join("");
  return `${pick(a, 2)}${pick(b, 5)}${pick(sym, 1)}${pick(d, 4)}`;
}
