import { requireUser } from "@/lib/auth/session";
import { People } from "@/components/admin/people";
import { PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  return <><PageHeader title="Faculty & students" /><People collegeId={u.collegeId!} tab={(await searchParams).tab ?? "faculty"} base="/admin/people" /></>;
}
