import { requireUser } from "@/lib/auth/session";
import { loadWizard } from "@/server/batch-view";
import { BatchWizard } from "@/components/upload/wizard";
import { SimpleBatch } from "@/components/upload/simple-batch";
import { HOME } from "@/lib/roles";

export const dynamic = "force-dynamic";
export const metadata = { title: "Upload batch" };

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string; advanced?: string }> }) {
  const user = await requireUser(["UPLOADER", "FACULTY", "COLLEGE_ADMIN", "SUPER_ADMIN"]);
  const { id } = await params;
  const sp = await searchParams;
  const data = await loadWizard(user, id);
  const back = user.role === "UPLOADER" ? "/uploader/batches" : user.role === "FACULTY" ? "/faculty/uploads" : user.role === "COLLEGE_ADMIN" ? "/admin/copies" : HOME[user.role];
  // Simple screen by default; the detailed 10-step tools stay available under "Advanced view".
  if (sp.advanced) return <BatchWizard data={data} back={back} initialStep={Number(sp.step) || undefined} simpleHref={`/upload/${id}`} />;
  return <SimpleBatch data={data} back={back} />;
}
