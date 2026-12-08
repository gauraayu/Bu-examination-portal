import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth/session";
import { Badge, Card, KV, PageHeader, Table } from "@/components/ui";
import { ActionButton } from "@/components/client";
import { ProfileForm } from "./form";
import { fmtDateTime } from "@/lib/utils";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["FACULTY"]);
  const f = await prisma.faculty.findUniqueOrThrow({ where: { id: u.facultyId! } });
  const [subjects, depts, mine, uploaders, load] = await Promise.all([
    prisma.subject.findMany({ where: { collegeId: f.collegeId }, orderBy: { code: "asc" } }), prisma.department.findMany({ where: { collegeId: f.collegeId } }),
    prisma.facultySubject.findMany({ where: { facultyId: f.id } }), prisma.user.findMany({ where: { ownerFacultyId: f.id, role: "UPLOADER" }, orderBy: { createdAt: "asc" } }),
    prisma.evaluation.count({ where: { facultyId: f.id, status: { in: ["NOT_STARTED", "DRAFT"] } } }),
  ]);
  return (
    <>
      <PageHeader title="My profile" />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Account"><KV items={[["Name", u.name], ["Email", u.email], ["Employee ID", f.employeeId], ["College", u.collegeName], ["Current workload", `${load} of ${f.maxCopies} copies (limit set by the college)`]]} /></Card>
        <Card title="Teaching and availability" sub="Only teachers of the same (or an equivalent) subject who are available can be assigned a batch.">
          <ProfileForm facultyId={f.id} designation={f.designation ?? ""} departmentId={f.departmentId ?? ""} isAvailable={f.isAvailable} subjectIds={mine.map((m) => m.subjectId)} subjects={subjects.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }))} departments={depts.map((d) => ({ value: d.id, label: d.name }))} />
        </Card>
      </div>
      <Card className="mt-4" title="Authorized uploaders" sub="People who scan and upload answer sheets on your behalf. Batches they create belong to you." actions={<ActionButton action="createUser" payload={{ role: "UPLOADER" }} label="Create uploader account" variant="primary" fields={[{ name: "name", label: "Full name", required: true }, { name: "email", label: "Email (login ID)", type: "email", required: true }, { name: "mobile", label: "Mobile" }, { name: "password", label: "Password", type: "newpassword" }]} />} pad={false}>
        <Table head={["Name", "Email", "Status", "Last sign-in", ""]} empty="No uploader accounts yet.">
          {uploaders.map((x) => (
            <tr key={x.id}><td className="td">{x.name}</td><td className="td">{x.email}</td><td className="td">{x.isActive ? <Badge tone="green">Active</Badge> : <Badge>Deactivated</Badge>}</td><td className="td">{fmtDateTime(x.lastLoginAt)}</td>
              <td className="td space-x-1 text-right">
                <ActionButton action="resetPassword" payload={{ id: x.id }} label="Reset password" variant="ghost" confirm={`Give ${x.name} a new temporary password?`} />
                <ActionButton action="setUserActive" payload={{ id: x.id, isActive: !x.isActive }} label={x.isActive ? "Deactivate" : "Activate"} variant={x.isActive ? "danger" : "secondary"} confirm={x.isActive ? `Deactivate ${x.name}? They will be signed out.` : undefined} />
              </td></tr>
          ))}
        </Table>
      </Card>
    </>
  );
}
