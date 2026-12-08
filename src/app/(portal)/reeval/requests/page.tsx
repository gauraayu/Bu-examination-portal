import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { Card, LinkButton, PageHeader } from "@/components/ui";
import { RequestTable } from "@/components/reeval/request-table";
export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["REEVAL_MANAGER", "COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const reqs = await prisma.reevalRequest.findMany({ where: u.role === "SUPER_ADMIN" ? {} : { collegeId: u.collegeId! }, orderBy: { createdAt: "desc" } });
  return <><PageHeader title="Re-evaluation requests" actions={u.role === "REEVAL_MANAGER" ? undefined : <LinkButton href="/reeval/search">New request</LinkButton>} /><Card pad={false}><RequestTable requests={reqs} /></Card></>;
}
