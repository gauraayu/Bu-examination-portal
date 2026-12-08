import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { getSetting } from "@/lib/settings";
import { Card, PageHeader, KV } from "@/components/ui";
import { SettingRow } from "@/components/admin/setting-row";

export const dynamic = "force-dynamic";
export default async function Page() {
  await requireUser(["SUPER_ADMIN"]);
  const [policy, step, pass, days, keep] = await Promise.all([getSetting("reevalPolicy"), getSetting("markStep"), getSetting("passPercentOverall"), getSetting("reevalDeadlineDays"), getSetting("dataRetentionYears")]);
  return (
    <>
      <PageHeader title="System settings" sub="University-wide defaults. A college can override evaluation policies for itself." actions={<Link href="/super/audit" className="link text-sm">Audit log →</Link>} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Evaluation and results">
          <SettingRow k="markStep" label="Marks step (decimal policy)" hint="0.5 allows half marks; 1 allows whole marks only." value={step} options={[{ value: "1", label: "Whole marks (1)" }, { value: "0.5", label: "Half marks (0.5)" }, { value: "0.25", label: "Quarter marks (0.25)" }]} />
          <SettingRow k="passPercentOverall" label="Overall pass percentage" value={pass} />
          <SettingRow k="reevalPolicy" label="Re-evaluation policy" hint="Applied after the re-evaluation is approved." value={policy} options={[{ value: "REVISED", label: "Re-evaluated marks replace original" }, { value: "HIGHER", label: "Higher of the two" }, { value: "AVERAGE", label: "Average of the two" }]} />
          <SettingRow k="reevalDeadlineDays" label="Default re-evaluation deadline (days)" value={days} step="1" />
        </Card>
        <Card title="Data and security">
          <SettingRow k="dataRetentionYears" label="Keep scanned and evaluated copies for (years)" value={keep} step="1" />
          <div className="mt-3"><KV items={[["Passwords", "bcrypt-hashed; temporary passwords must be changed at first sign-in"], ["Sessions", "HTTP-only cookies; sign-in attempts are rate-limited"], ["Files", "Private storage, served only through expiring signed links with access re-checked"], ["Masked copies", "Image-only PDFs; identity areas cannot be recovered"], ["OCR credentials", "Server environment only, never sent to browsers"], ["Backups", "Use MongoDB Atlas continuous backup and the storage provider's versioning (see README)"]]} /></div>
        </Card>
      </div>
    </>
  );
}
