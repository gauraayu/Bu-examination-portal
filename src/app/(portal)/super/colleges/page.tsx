import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { ActionButton } from "@/components/client";
import { CollegePicker, superCollege } from "@/components/admin/college-scope";
import { People } from "@/components/admin/people";

export const dynamic = "force-dynamic";
export default async function Page({ searchParams }: { searchParams: Promise<{ college?: string; tab?: string }> }) {
  await requireUser(["SUPER_ADMIN"]);
  const sp = await searchParams;
  const colleges = await prisma.college.findMany({ orderBy: { code: "asc" } });
  const cid = await superCollege(sp.college);
  return (
    <>
      <PageHeader title="Colleges & users" />
      <Card title="Colleges" className="mb-6" actions={<ActionButton action="createCollege" label="Add college" variant="primary" fields={[{ name: "code", label: "College code", required: true }, { name: "name", label: "College name", required: true }, { name: "address", label: "Address" }]} />} pad={false}>
        <Table head={["Code", "Name", "Address", "Status", ""]}>
          {colleges.map((c) => <tr key={c.id}><td className="td">{c.code}</td><td className="td">{c.name}</td><td className="td">{c.address}</td><td className="td">{c.isActive ? <Badge tone="green">Active</Badge> : <Badge>Inactive</Badge>}</td><td className="td text-right"><ActionButton action="setCollegeActive" payload={{ id: c.id, isActive: !c.isActive }} label={c.isActive ? "Deactivate" : "Activate"} variant="ghost" confirm={c.isActive ? `Deactivate ${c.name}?` : undefined} /></td></tr>)}
        </Table>
      </Card>
      <h2 className="mb-2 text-base font-semibold">Users of a college</h2>
      <CollegePicker current={cid} base={`/super/colleges?tab=${sp.tab ?? "admins"}`} />
      <People collegeId={cid} tab={sp.tab ?? "admins"} base={`/super/colleges?college=${cid}`} superAdmin />
    </>
  );
}
