import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { ExamDetail } from "@/components/admin/exams";
import { PageHeader, Status } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser(["COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const e = await prisma.examination.findUnique({ where: { id: (await params).id } });
  if (!e || (u.role !== "SUPER_ADMIN" && e.collegeId !== u.collegeId)) notFound();
  return <><PageHeader title={e.name} sub={`${e.type} · Session ${e.session}`} back={{ href: u.role === "SUPER_ADMIN" ? `/super/exams?college=${e.collegeId}` : "/admin/exams", label: "Examinations" }} actions={<Status s={e.status} />} /><ExamDetail examId={e.id} /></>;
}
