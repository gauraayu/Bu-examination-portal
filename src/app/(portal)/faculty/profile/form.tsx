"use client";
import { useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { act, Fields } from "@/components/client";
import { btnClass } from "@/components/ui";

type O = { value: string; label: string };
export function ProfileForm(p: { facultyId: string; designation: string; departmentId: string; isAvailable: boolean; subjectIds: string[]; subjects: O[]; departments: O[] }) {
  const [v, setV] = useState<Record<string, unknown>>({ designation: p.designation, departmentId: p.departmentId, isAvailable: p.isAvailable, subjects: p.subjectIds });
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await act("updateFaculty", { facultyId: p.facultyId, designation: v.designation, departmentId: v.departmentId || undefined, isAvailable: v.isAvailable, subjects: (v.subjects as string[]).map((subjectId) => ({ subjectId })) }); toast.success("Profile saved"); router.refresh(); } catch (x) { toast.error((x as Error).message); } setBusy(false); }}>
      <Fields values={v} set={(k, x) => setV((s) => ({ ...s, [k]: x }))} fields={[
        { name: "designation", label: "Designation" }, { name: "departmentId", label: "Department", type: "select", options: p.departments },
        { name: "subjects", label: "Subjects I teach", type: "multiselect", options: p.subjects }, { name: "isAvailable", label: "Available for evaluation assignments", type: "checkbox" },
      ]} />
      <button className={`${btnClass("primary")} mt-4`} disabled={busy}>Save</button>
    </form>
  );
}
