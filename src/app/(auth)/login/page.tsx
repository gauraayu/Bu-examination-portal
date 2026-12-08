import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { HOME } from "@/lib/roles";
import { AuthLayout } from "@/components/auth/brand-panel";
import { LoginForm } from "@/components/auth/login-form";

export const metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const u = await getSessionUser();
  if (u) redirect(u.mustChangePassword ? "/change-password" : HOME[u.role]);
  const demo = process.env.SHOW_DEMO_LOGINS === "true" || (process.env.NODE_ENV !== "production" && process.env.SHOW_DEMO_LOGINS !== "false");
  return <AuthLayout><LoginForm demo={demo} /></AuthLayout>;
}
