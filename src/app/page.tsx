import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { HOME } from "@/lib/roles";

export const dynamic = "force-dynamic";
export default async function Root() {
  const u = await getSessionUser();
  redirect(u ? (u.mustChangePassword ? "/change-password" : HOME[u.role]) : "/login");
}
