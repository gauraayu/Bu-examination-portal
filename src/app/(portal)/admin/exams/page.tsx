import { requireUser } from "@/lib/auth/session";
import { ExamList } from "@/components/admin/exams";
import { PageHeader } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  return <><PageHeader title="Examinations" sub="Create examinations with subject-wise dates, marks and evaluation deadlines." /><ExamList collegeId={u.collegeId!} detailBase="/admin/exams" /></>;
}
