import Link from "next/link";
import { prisma } from "@/lib/db";
import { cn } from "@/lib/utils";

/** Super Admin: pick which college a college-level screen shows. */
export async function CollegePicker({ current, base }: { current: string; base: string }) {
  const colleges = await prisma.college.findMany({ orderBy: { code: "asc" } });
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
      <span className="text-ink-muted">College:</span>
      {colleges.map((c) => <Link key={c.id} href={`${base}${base.includes("?") ? "&" : "?"}college=${c.id}`} className={cn("rounded border px-2.5 py-1", c.id === current ? "border-navy-600 bg-navy-50 font-medium text-navy-700" : "border-line bg-white hover:bg-page")}>{c.code} — {c.name}</Link>)}
    </div>
  );
}
export async function superCollege(requested?: string) {
  if (requested) return requested;
  return (await prisma.college.findFirstOrThrow({ orderBy: { code: "asc" } })).id;
}
