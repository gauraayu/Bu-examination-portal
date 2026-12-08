import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { names } from "@/server/lookup";
import { BatchTable } from "@/components/upload/batch-table";
import { Card, LinkButton, PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["UPLOADER"]);
  const batches = await prisma.uploadBatch.findMany({ where: { uploaderUserId: u.id }, orderBy: { createdAt: "desc" } });
  return <><PageHeader title="My batches" actions={<LinkButton href="/uploader/upload">Upload copies</LinkButton>} /><Card pad={false}><BatchTable batches={batches} n={await names(u.collegeId)} showOwner={false} /></Card></>;
}
