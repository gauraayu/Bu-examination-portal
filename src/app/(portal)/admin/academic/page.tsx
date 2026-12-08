import { requireUser } from "@/lib/auth/session";
import { academicTree } from "@/services/org";
import { Badge, Card, PageHeader, Table } from "@/components/ui";
import { ActionButton } from "@/components/client";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  const t = await academicTree(u.collegeId!);
  const o = <T extends { id: string; name: string }>(a: T[], f?: (x: T) => string) => a.map((x) => ({ value: x.id, label: f ? f(x) : x.name }));
  const add = (kind: string, label: string, fields: import("@/components/client").Field[]) => <ActionButton action="createAcademic" payload={{ kind }} label={`Add ${label}`} title={`Add ${label}`} fields={fields} />;
  const course = (id: string) => t.courses.find((c) => c.id === id)?.code;
  return (
    <>
      <PageHeader title="Academic management" sub="College → Department → Course → Branch → Year / Semester → Class → Section → Subject → Faculty" />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Departments" actions={add("department", "department", [{ name: "code", label: "Code", required: true }, { name: "name", label: "Name", required: true }])} pad={false}>
          <Table head={["Code", "Name"]}>{t.departments.map((d) => <tr key={d.id}><td className="td">{d.code}</td><td className="td">{d.name}</td></tr>)}</Table>
        </Card>
        <Card title="Courses" actions={add("course", "course", [{ name: "code", label: "Code", required: true }, { name: "name", label: "Name", required: true }, { name: "years", label: "Duration (years)", type: "number", defaultValue: 3 }])} pad={false}>
          <Table head={["Code", "Name", "Years"]}>{t.courses.map((d) => <tr key={d.id}><td className="td">{d.code}</td><td className="td">{d.name}</td><td className="td">{d.years}</td></tr>)}</Table>
        </Card>
        <Card title="Branches" actions={add("branch", "branch", [{ name: "code", label: "Code", required: true }, { name: "name", label: "Name", required: true }, { name: "courseId", label: "Course", type: "select", options: o(t.courses), required: true }, { name: "departmentId", label: "Department", type: "select", options: o(t.departments), required: true }])} pad={false}>
          <Table head={["Code", "Name", "Course"]}>{t.branches.map((d) => <tr key={d.id}><td className="td">{d.code}</td><td className="td">{d.name}</td><td className="td">{course(d.courseId)}</td></tr>)}</Table>
        </Card>
        <Card title="Classes and sections" actions={<>{add("class", "class", [{ name: "name", label: "Class name", required: true, placeholder: "B.Sc. II Year (Semester III)" }, { name: "branchId", label: "Branch", type: "select", options: o(t.branches, (b) => `${b.code} — ${b.name}`), required: true }, { name: "year", label: "Year", type: "number", required: true }, { name: "semester", label: "Semester", type: "number", required: true }])}{add("section", "section", [{ name: "classId", label: "Class", type: "select", options: o(t.classes), required: true }, { name: "name", label: "Section", required: true, placeholder: "A" }])}</>} pad={false}>
          <Table head={["Class", "Year / Sem", "Sections"]}>{t.classes.map((c) => <tr key={c.id}><td className="td">{c.name}</td><td className="td">{c.year} / {c.semester}</td><td className="td space-x-1">{t.sections.filter((s) => s.classId === c.id).map((s) => <Badge key={s.id} tone="blue">{s.name}</Badge>)}</td></tr>)}</Table>
        </Card>
        <Card title="Subjects" sub="Equivalent subjects let teachers of one evaluate the other." className="xl:col-span-2" actions={add("subject", "subject", [{ name: "code", label: "Subject code", required: true }, { name: "name", label: "Name", required: true }, { name: "departmentId", label: "Department", type: "select", options: o(t.departments) }])} pad={false}>
          <Table head={["Code", "Name", "Department", "Equivalent to"]}>{t.subjects.map((s) => <tr key={s.id}><td className="td">{s.code}</td><td className="td">{s.name}</td><td className="td">{t.departments.find((d) => d.id === s.departmentId)?.name ?? "—"}</td><td className="td">{s.equivalents.join(", ") || "—"}</td></tr>)}</Table>
        </Card>
      </div>
    </>
  );
}
