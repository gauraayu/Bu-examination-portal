import { requireUser } from "@/lib/auth/session";
import { CollegePicker, superCollege } from "@/components/admin/college-scope";
import { ExamList } from "@/components/admin/exams";
import { PageHeader } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ college?: string }> }) {
  await requireUser(["SUPER_ADMIN"]);
  const cid = await superCollege((await searchParams).college);
  return <><PageHeader title="Examinations" /><CollegePicker current={cid} base="/super/exams" /><ExamList collegeId={cid} superAdmin detailBase="/admin/exams" /></>;
}
