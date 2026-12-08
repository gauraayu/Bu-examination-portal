import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { HOME } from "@/lib/roles";
import { AuthLayout } from "@/components/auth/brand-panel";
import { ChangePasswordForm } from "./form";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await getSessionUser();
  if (!u) redirect("/login");
  return <AuthLayout><ChangePasswordForm forced={u.mustChangePassword} home={HOME[u.role]} /></AuthLayout>;
}
