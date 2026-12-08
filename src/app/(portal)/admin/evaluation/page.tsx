import { requireUser } from "@/lib/auth/session";
import { EvaluationAdmin } from "@/components/admin/evaluation";
import { PageHeader } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  return <><PageHeader title="Evaluation" sub="Assign submitted batches to evaluators and follow their progress." /><EvaluationAdmin collegeId={u.collegeId!} /></>;
}
