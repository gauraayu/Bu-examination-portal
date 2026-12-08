import Link from "next/link";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { Card, PageHeader, Table, btnClass } from "@/components/ui";
import { fmtDateTime, humanize } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  await requireUser(["SUPER_ADMIN"]);
  const sp = await searchParams; const page = Math.max(1, Number(sp.page) || 1);
  const where = sp.q ? { OR: [{ action: { contains: sp.q.toUpperCase() } }, { summary: { contains: sp.q, mode: "insensitive" as const } }, { actorName: { contains: sp.q, mode: "insensitive" as const } }] } : {};
  const rows = await prisma.auditLog.findMany({ where, orderBy: { createdAt: "desc" }, take: 100, skip: (page - 1) * 100 });
  const colleges = new Map((await prisma.college.findMany()).map((c) => [c.id, c.code]));
  return (
    <>
      <PageHeader title="Audit log" back={{ href: "/super/settings", label: "System settings" }} />
      <form className="mb-3 flex gap-2"><input name="q" defaultValue={sp.q} className="field max-w-sm" placeholder="Search action, person or text" /><button className={btnClass("secondary")}>Search</button></form>
      <Card pad={false}>
        <Table head={["When", "College", "Who", "Action", "Details", "IP"]}>
          {rows.map((r) => <tr key={r.id}><td className="td whitespace-nowrap">{fmtDateTime(r.createdAt)}</td><td className="td">{colleges.get(r.collegeId ?? "") ?? "—"}</td><td className="td">{r.actorName ?? "System"}</td><td className="td">{humanize(r.action)}</td><td className="td max-w-lg text-[13px]">{r.summary}</td><td className="td text-xs">{r.ip}</td></tr>)}
        </Table>
      </Card>
      <div className="mt-3 flex gap-2">{page > 1 && <Link className={btnClass("secondary", "sm")} href={`?page=${page - 1}${sp.q ? `&q=${sp.q}` : ""}`}>Newer</Link>}{rows.length === 100 && <Link className={btnClass("secondary", "sm")} href={`?page=${page + 1}${sp.q ? `&q=${sp.q}` : ""}`}>Older</Link>}</div>
    </>
  );
}
