"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bell, ChevronDown, LogOut, KeyRound, Monitor } from "lucide-react";
import { act } from "../client";
import { cn } from "@/lib/utils";

type Note = { id: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string };

export function Topbar({ name, roleLabel, college, notes, simulated }: { name: string; roleLabel: string; college: string | null; notes: Note[]; simulated: boolean }) {
  const [open, setOpen] = useState<"" | "bell" | "user">("");
  const router = useRouter();
  const unread = notes.filter((n) => !n.readAt).length;
  return (
    <header className="sticky top-0 z-10 flex h-14 items-center justify-between gap-3 border-b border-line bg-white/95 px-4 pl-14 backdrop-blur lg:pl-6">
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold">{college ?? "Barkatullah University, Bhopal"}</p>
        <p className="truncate text-xs text-ink-muted">{college ? "Barkatullah University, Bhopal" : "University administration"}</p>
      </div>
      <div className="flex items-center gap-2">
        {simulated && <span className="hidden items-center gap-1.5 rounded-md border border-warn/30 bg-warn-bg px-2.5 py-1 text-xs font-medium text-[#7A4F12] sm:inline-flex" title="No Google Cloud Vision key is configured. Text is read from the PDF's own text layer for demonstration; add GOOGLE_VISION_API_KEY to .env to switch to real OCR."><Monitor className="h-3.5 w-3.5" />OCR: simulation mode</span>}
        <div className="relative">
          <button className="relative rounded p-2 hover:bg-page" aria-label={`Notifications (${unread} unread)`} onClick={() => setOpen(open === "bell" ? "" : "bell")}>
            <Bell className="h-[18px] w-[18px] text-ink-muted" />
            {unread > 0 && <span className="absolute right-1 top-1 min-w-[16px] rounded-full bg-burgundy-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread}</span>}
          </button>
          {open === "bell" && (
            <div className="absolute right-0 mt-1 w-80 rounded border border-line bg-white shadow-lg">
              <div className="flex items-center justify-between border-b border-line px-3 py-2"><span className="text-sm font-semibold">Notifications</span>{unread > 0 && <button className="text-xs text-navy-600 hover:underline" onClick={async () => { await act("readNotifications"); router.refresh(); }}>Mark all read</button>}</div>
              <ul className="max-h-96 overflow-y-auto">
                {notes.length === 0 && <li className="px-3 py-6 text-center text-sm text-ink-muted">No notifications</li>}
                {notes.map((n) => (
                  <li key={n.id} className={cn("border-b border-line px-3 py-2 text-[13px] last:border-0", !n.readAt && "bg-navy-50/50")}>
                    {n.link ? <Link href={n.link} className="font-medium hover:underline" onClick={() => { setOpen(""); act("readNotifications", { id: n.id }); }}>{n.title}</Link> : <span className="font-medium">{n.title}</span>}
                    <p className="text-ink-muted">{n.body}</p>
                    <p className="mt-0.5 text-[11px] text-ink-soft">{new Date(n.createdAt).toLocaleString("en-IN")}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
        <div className="relative">
          <button className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-page" onClick={() => setOpen(open === "user" ? "" : "user")}>
            <span className="flex h-7 w-7 items-center justify-center rounded-full bg-burgundy-600 text-xs font-semibold text-white">{name.replace(/^(Dr\.|Prof\.)\s*/, "").split(" ").map((p) => p[0]).slice(0, 2).join("")}</span>
            <span className="hidden text-left leading-tight md:block"><span className="block max-w-[180px] truncate text-[13px] font-medium">{name}</span><span className="block text-[11px] text-ink-muted">{roleLabel}</span></span>
            <ChevronDown className="h-4 w-4 text-ink-muted" />
          </button>
          {open === "user" && (
            <div className="absolute right-0 mt-1 w-52 rounded border border-line bg-white py-1 shadow-lg">
              <Link href="/change-password" className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-page"><KeyRound className="h-4 w-4 text-ink-muted" /> Change password</Link>
              <form action="/api/auth/logout" method="post"><button className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-bad hover:bg-page"><LogOut className="h-4 w-4" /> Sign out</button></form>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
