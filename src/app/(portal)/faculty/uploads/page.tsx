import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { names } from "@/server/lookup";
import { BatchTable } from "@/components/upload/batch-table";
import { Card, LinkButton, PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["FACULTY"]);
  const batches = await prisma.uploadBatch.findMany({ where: { responsibleFacultyId: u.facultyId! }, orderBy: { createdAt: "desc" } });
  return <><PageHeader title="My uploads" sub="Batches you are responsible for, including those uploaded by your authorised uploaders." actions={<LinkButton href="/faculty/uploads/new">Upload copies</LinkButton>} /><Card pad={false}><BatchTable batches={batches} n={await names(u.collegeId)} /></Card></>;
}
