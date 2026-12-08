import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/session";
import { ROLE_LABEL } from "@/lib/roles";
import { ocrProvider } from "@/lib/ocr";
import { NAV } from "@/components/shell/nav";
import { Sidebar } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";

export const dynamic = "force-dynamic";

export default async function PortalLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect("/change-password");
  const notes = await prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 15 });
  const showOcr = ["SUPER_ADMIN", "COLLEGE_ADMIN", "UPLOADER", "FACULTY"].includes(user.role);
  return (
    <div className="min-h-screen lg:flex">
      <div className="fixed inset-x-0 top-0 z-40 h-[3px] bg-burgundy-600" aria-hidden />
      <Sidebar items={NAV[user.role]} roleLabel={ROLE_LABEL[user.role]} />
      <div className="min-w-0 flex-1 overflow-x-clip pt-[3px]">
        <Topbar name={user.name} roleLabel={ROLE_LABEL[user.role]} college={user.collegeName} simulated={showOcr && ocrProvider().simulated} notes={notes.map((n) => ({ id: n.id, title: n.title, body: n.body, link: n.link, readAt: n.readAt?.toISOString() ?? null, createdAt: n.createdAt.toISOString() }))} />
        <main className="mx-auto max-w-[1400px] px-4 py-6 lg:px-6">{children}</main>
      </div>
    </div>
  );
}
