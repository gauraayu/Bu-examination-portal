import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { names } from "@/server/lookup";
import { BatchTable } from "@/components/upload/batch-table";
import { Card, LinkButton, PageHeader } from "@/components/ui";
import { cn } from "@/lib/utils";
import type { BatchStatus } from "@prisma/client";

export const dynamic = "force-dynamic";
const ST = ["DRAFT", "PROCESSING", "VERIFICATION", "READY", "COMPLETED", "SUBMITTED", "ASSIGNED", "IN_EVALUATION", "EVALUATED"];
export default async function Page({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  const { status } = await searchParams;
  const batches = await prisma.uploadBatch.findMany({ where: { collegeId: u.collegeId!, ...(status && ST.includes(status) ? { status: status as BatchStatus } : {}) }, orderBy: { createdAt: "desc" } });
  return (
    <>
      <PageHeader title="Copy management" sub="All upload batches of the college: scanning, verification, masking and submission." actions={<LinkButton href="/admin/copies/new">Upload on behalf of faculty</LinkButton>} />
      <div className="mb-3 flex flex-wrap gap-1 text-sm">{["", ...ST].map((s) => <Link key={s} href={s ? `/admin/copies?status=${s}` : "/admin/copies"} className={cn("rounded border px-2.5 py-1", (status ?? "") === s ? "border-navy-600 bg-navy-50 text-navy-700" : "border-line bg-white")}>{s ? s.replace("_", " ").toLowerCase() : "all"}</Link>)}</div>
      <Card pad={false}><BatchTable batches={batches} n={await names(u.collegeId)} /></Card>
    </>
  );
}
