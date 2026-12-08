import { redirect } from "next/navigation";
import { SHOW_OCR_COST } from "@/components/shell/nav";
import { requireUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/ui";
import { OcrCost } from "@/components/admin/ocr-cost";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  if (!SHOW_OCR_COST) redirect("/admin"); // hidden unless NEXT_PUBLIC_SHOW_OCR_COST=1
  return (
    <>
      <PageHeader title="OCR cost" sub="How many pages Google OCR read for this college, and what it costs — per exam, per batch and per answer sheet." />
      <OcrCost collegeId={u.collegeId!} />
    </>
  );
}
