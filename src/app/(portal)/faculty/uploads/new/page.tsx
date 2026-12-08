import { requireUser } from "@/lib/auth/session";
import { newBatchOptions } from "@/server/new-batch";
import { NewBatchForm } from "@/components/upload/new-batch";
import { PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["FACULTY"]);
  return <><PageHeader title="Upload copies" back={{ href: "/faculty/uploads", label: "My uploads" }} /><NewBatchForm options={await newBatchOptions(u)} /></>;
}
