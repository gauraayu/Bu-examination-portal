import { requireUser } from "@/lib/auth/session";
import { newBatchOptions } from "@/server/new-batch";
import { NewBatchForm } from "@/components/upload/new-batch";
import { PageHeader } from "@/components/ui";
export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["COLLEGE_ADMIN"]);
  return <><PageHeader title="Upload copies" back={{ href: "/admin/copies", label: "Copy management" }} /><NewBatchForm options={await newBatchOptions(u)} /></>;
}
