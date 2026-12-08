import { requireUser } from "@/lib/auth/session";
import { ResultsAdmin } from "@/components/admin/results";
import { PageHeader } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ exam?: string; es?: string; section?: string; view?: string }> }) {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  return <><PageHeader title="Results & reports" /><ResultsAdmin collegeId={u.collegeId!} q={await searchParams} base="/admin/results" /></>;
}
