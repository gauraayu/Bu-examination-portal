import { requireUser } from "@/lib/auth/session";
import { CollegePicker, superCollege } from "@/components/admin/college-scope";
import { ResultsAdmin } from "@/components/admin/results";
import { PageHeader } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ college?: string; exam?: string; es?: string; section?: string; view?: string }> }) {
  await requireUser(["SUPER_ADMIN"]);
  const sp = await searchParams;
  const cid = await superCollege(sp.college);
  return <><PageHeader title="Results & reports" /><CollegePicker current={cid} base="/super/results" /><ResultsAdmin collegeId={cid} q={sp} base={`/super/results?college=${cid}`} /></>;
}
