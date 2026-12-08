/**
 * Creates (or resets) the university Super Admin for a real deployment, without any demo data.
 *   npm run setup:admin -- --email coe@bubhopal.ac.in --name "Controller of Examinations"
 * Prints a temporary password, which must be changed at first sign-in.
 */
import { prisma } from "../src/lib/db";
import { hashPassword, tempPassword } from "../src/lib/auth/password";

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
async function main() {
  const email = arg("email")?.toLowerCase(); const name = arg("name") ?? "Super Admin";
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) { console.error('Usage: npm run setup:admin -- --email you@university.ac.in --name "Your Name"'); process.exit(1); }
  const password = tempPassword();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && existing.role !== "SUPER_ADMIN") { console.error(`${email} already exists with another role.`); process.exit(1); }
  if (existing) await prisma.user.update({ where: { id: existing.id }, data: { passwordHash: await hashPassword(password), mustChangePassword: true, isActive: true } });
  else await prisma.user.create({ data: { email, name, role: "SUPER_ADMIN", passwordHash: await hashPassword(password), mustChangePassword: true } });
  console.log(`\nSuper Admin ${existing ? "password reset" : "created"}.\n  Email: ${email}\n  Temporary password: ${password}\nSign in and set a new password. Then add colleges and College Admins from "Colleges & Users".\n`);
}
main().finally(() => prisma.$disconnect());
