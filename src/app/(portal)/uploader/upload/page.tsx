import { requireUser } from "@/lib/auth/session";
import { newBatchOptions } from "@/server/new-batch";
import { NewBatchForm } from "@/components/upload/new-batch";
import { PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";
export default async function Page() {
  const u = await requireUser(["UPLOADER"]);
  return <><PageHeader title="Upload copies" sub="Upload the question paper and the examination and subject are filled in for you — or choose them yourself." /><NewBatchForm options={await newBatchOptions(u)} /></>;
}
