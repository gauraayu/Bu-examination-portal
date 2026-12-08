import Link from "next/link";
import { prisma } from "@/lib/db";
import { Badge, Card, Table } from "../ui";
import { ActionButton } from "../client";
import { cn, fmtDateTime } from "@/lib/utils";
import { academicTree } from "@/services/org";

/** Faculty, uploaders, re-evaluation managers and students of one college (used by College Admin and Super Admin). */
export async function People({ collegeId, tab, base, superAdmin }: { collegeId: string; tab: string; base: string; superAdmin?: boolean }) {
  const t = await academicTree(collegeId);
  const users = await prisma.user.findMany({ where: { collegeId }, orderBy: { name: "asc" } });
  const faculty = await prisma.faculty.findMany({ where: { collegeId } });
  const fs = await prisma.facultySubject.findMany({ where: { facultyId: { in: faculty.map((f) => f.id) } } });
  const loads = await prisma.evaluation.groupBy({ by: ["facultyId"], where: { facultyId: { in: faculty.map((f) => f.id) }, status: { in: ["NOT_STARTED", "DRAFT"] } }, _count: true });
  const load = new Map(loads.map((l) => [l.facultyId, l._count]));
  const uById = new Map(users.map((u) => [u.id, u]));
  const facName = (id: string | null) => { const f = faculty.find((x) => x.id === id); return f ? uById.get(f.userId)?.name : null; };
  const subjOpts = t.subjects.map((s) => ({ value: s.id, label: `${s.code} — ${s.name}` }));
  const secOpts = t.sections.map((x) => ({ value: x.id, label: `${t.classes.find((c) => c.id === x.classId)?.name ?? ""} — Section ${x.name}` }));
  const cid: Record<string, string> = superAdmin ? { collegeId } : {};
  const tabs = [["faculty", `Faculty (${faculty.length})`], ["uploaders", `Uploaders (${users.filter((u) => u.role === "UPLOADER").length})`], ["managers", "Re-evaluation managers"], ["students", "Students"], ...(superAdmin ? [["admins", "College admins"]] : [])];
  const userActions = (x: { id: string; name: string; isActive: boolean }) => (
    <span className="space-x-1 whitespace-nowrap">
      <ActionButton action="resetPassword" payload={{ id: x.id }} label="Reset password" variant="ghost" confirm={`Give ${x.name} a new temporary password? Their current sessions end.`} />
      <ActionButton action="setUserActive" payload={{ id: x.id, isActive: !x.isActive }} label={x.isActive ? "Deactivate" : "Activate"} variant={x.isActive ? "danger" : "secondary"} confirm={x.isActive ? `Deactivate ${x.name}?` : undefined} />
    </span>
  );
  const active = (a: boolean) => (a ? <Badge tone="green">Active</Badge> : <Badge>Deactivated</Badge>);
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-1 border-b border-line">
        {tabs.map(([k, l]) => <Link key={k} href={`${base}${base.includes("?") ? "&" : "?"}tab=${k}`} className={cn("-mb-px border-b-2 px-3 py-2 text-sm", tab === k ? "border-burgundy-600 font-semibold text-burgundy-700" : "border-transparent text-ink-muted hover:text-ink")}>{l}</Link>)}
      </div>
      {tab === "faculty" && (
        <Card title="Faculty" sub="Subjects, availability and workload limit decide automatic assignment." actions={<>
          <ActionButton action="importFaculty" payload={cid} label="Import from Excel / CSV" fields={[{ name: "fileId", label: "File (.xlsx or .csv)", type: "file", accept: ".xlsx,.csv", required: true, hint: "Columns: Name, Email, Employee ID, Department (code), Branch (code), Designation, Subjects (codes separated by ;)" }]} />
          <a href="/templates/faculty.csv" className="link text-sm">Template</a>
          <ActionButton action="createUser" payload={{ role: "FACULTY", ...cid }} label="Add faculty" variant="primary" fields={[{ name: "name", label: "Full name", required: true }, { name: "email", label: "Email (login ID)", type: "email", required: true }, { name: "employeeId", label: "Employee ID", required: true }, { name: "designation", label: "Designation" }, { name: "departmentId", label: "Department", type: "select", options: t.departments.map((d) => ({ value: d.id, label: d.name })) }, { name: "subjects", label: "Subjects taught", type: "multiselect", options: subjOpts, hint: "Tick every subject this teacher evaluates. Copies of a subject go only to its teachers." }, { name: "sectionIds", label: "Classes and sections", type: "multiselect", options: secOpts, hint: "The classes / sections this teacher teaches (optional)." }, { name: "branchId", label: "Branch", type: "select", options: t.branches.map((b) => ({ value: b.id, label: b.name })) }, { name: "maxCopies", label: "Workload limit (copies)", type: "number", defaultValue: 120 }, { name: "mobile", label: "Mobile" }, { name: "password", label: "Password", type: "newpassword" }]} />
        </>} pad={false}>
          <Table head={["Name", "Employee ID", "Dept.", "Subjects", "Workload", "Status", ""]}>
            {faculty.map((f) => { const u = uById.get(f.userId)!; const mine = fs.filter((x) => x.facultyId === f.id); return (
              <tr key={f.id}>
                <td className="td">{u.name}<div className="text-xs text-ink-muted">{u.email}</div></td><td className="td">{f.employeeId}</td><td className="td">{t.departments.find((d) => d.id === f.departmentId)?.code ?? "—"}</td>
                <td className="td"><div className="flex max-w-[220px] flex-wrap gap-1">{mine.length ? mine.map((m) => <Badge key={m.id} tone="blue">{t.subjects.find((s) => s.id === m.subjectId)?.code}</Badge>) : <Badge tone="amber">No subject — click Edit</Badge>}</div></td>
                <td className="td"><span className="num">{load.get(f.id) ?? 0} / {f.maxCopies}</span>{!f.isAvailable && <div className="mt-1"><Badge tone="amber">Not available</Badge></div>}</td><td className="td">{active(u.isActive)}</td>
                <td className="td text-right"><span className="flex flex-col items-end gap-1 [&>span]:flex [&>span]:flex-col [&>span]:items-end [&>span]:gap-1 [&>span]:space-x-0"><ActionButton action="updateFaculty" payload={{ facultyId: f.id }} label="Edit" variant="ghost" title={`Edit ${u.name}`} fields={[{ name: "subjects", label: "Subjects taught", type: "multiselect", options: subjOpts, defaultValue: mine.map((m) => m.subjectId) }, { name: "maxCopies", label: "Workload limit (copies)", type: "number", defaultValue: f.maxCopies }, { name: "isAvailable", label: "Available for assignments", type: "checkbox", defaultValue: f.isAvailable }]} />{userActions(u)}</span></td>
              </tr>); })}
          </Table>
        </Card>
      )}
      {tab === "uploaders" && (
        <Card title="Authorized uploaders" sub="Each uploader works on behalf of one faculty member; their batches belong to that faculty member." actions={<ActionButton action="createUser" payload={{ role: "UPLOADER", ...cid }} label="Add uploader" variant="primary" fields={[{ name: "name", label: "Full name", required: true }, { name: "email", label: "Email (login ID)", type: "email", required: true }, { name: "mobile", label: "Mobile" }, { name: "password", label: "Password", type: "newpassword" }]} />} pad={false}>
          <Table head={["Name", "Email", "Works for", "Status", "Last sign-in", ""]}>
            {users.filter((u) => u.role === "UPLOADER").map((u) => (
              <tr key={u.id}><td className="td">{u.name}</td><td className="td">{u.email}</td><td className="td">{facName(u.ownerFacultyId) ?? <Badge tone="amber">Not linked</Badge>} <ActionButton action="setUploaderOwner" payload={{ uploaderId: u.id }} label="Change" variant="ghost" fields={[{ name: "facultyId", label: "Faculty member", type: "select", required: true, options: faculty.map((f) => ({ value: f.id, label: uById.get(f.userId)?.name ?? "" })) }]} /></td><td className="td">{active(u.isActive)}</td><td className="td">{fmtDateTime(u.lastLoginAt)}</td><td className="td text-right">{userActions(u)}</td></tr>
            ))}
          </Table>
        </Card>
      )}
      {(tab === "managers" || tab === "admins") && (
        <Card title={tab === "admins" ? "College administrators" : "Re-evaluation managers"} actions={<ActionButton action="createUser" payload={{ role: tab === "admins" ? "COLLEGE_ADMIN" : "REEVAL_MANAGER", ...cid }} label="Add account" variant="primary" fields={[{ name: "name", label: "Full name", required: true }, { name: "email", label: "Email (login ID)", type: "email", required: true }, { name: "mobile", label: "Mobile" }, { name: "password", label: "Password", type: "newpassword" }]} />} pad={false}>
          <Table head={["Name", "Email", "Status", "Last sign-in", ""]}>
            {users.filter((u) => u.role === (tab === "admins" ? "COLLEGE_ADMIN" : "REEVAL_MANAGER")).map((u) => <tr key={u.id}><td className="td">{u.name}</td><td className="td">{u.email}</td><td className="td">{active(u.isActive)}</td><td className="td">{fmtDateTime(u.lastLoginAt)}</td><td className="td text-right">{userActions(u)}</td></tr>)}
          </Table>
        </Card>
      )}
      {tab === "students" && <Students collegeId={collegeId} cid={cid} />}
    </>
  );
}

async function Students({ collegeId, cid }: { collegeId: string; cid: Record<string, string> }) {
  const [students, t] = await Promise.all([prisma.student.findMany({ where: { collegeId }, orderBy: { rollNo: "asc" } }), academicTree(collegeId)]);
  return (
    <Card title={`Students (${students.length})`} actions={<><ActionButton action="importStudents" payload={cid} label="Import from Excel / CSV" variant="primary" fields={[{ name: "fileId", label: "File (.xlsx or .csv)", type: "file", accept: ".xlsx,.csv", required: true, hint: "Columns: Name, Enrollment No, Roll No, Class, Section, Subjects (codes separated by ;). Existing students are skipped." }]} /><a href="/templates/students.csv" className="link text-sm">Template</a></>} pad={false}>
      <Table head={["Roll No", "Enrollment No", "Name", "Class", "Section", "Subjects"]} empty="No students yet. Import them from Excel or CSV.">
        {students.map((s) => <tr key={s.id}><td className="td">{s.rollNo}</td><td className="td">{s.enrollmentNo.startsWith("PENDING-") ? <Badge tone="amber">Enrollment pending</Badge> : s.enrollmentNo}</td><td className="td">{s.name}</td><td className="td">{t.classes.find((c) => c.id === s.classId)?.name}</td><td className="td">{t.sections.find((x) => x.id === s.sectionId)?.name}</td><td className="td text-xs">{s.subjectIds.map((id) => t.subjects.find((x) => x.id === id)?.code).join(", ")}</td></tr>)}
      </Table>
    </Card>
  );
}
