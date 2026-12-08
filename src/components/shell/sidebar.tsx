"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Home, Building2, CalendarDays, Activity, BarChart3, RefreshCw, ScanText, Settings, Layers, Users, Files, CheckSquare, Upload, User, Search, Menu, X , FileText } from "lucide-react";
import type { NavItem } from "./nav";
import { cn } from "@/lib/utils";

const ICONS: Record<string, React.ComponentType<{ className?: string }>> = { home: Home, building: Building2, calendar: CalendarDays, activity: Activity, chart: BarChart3, refresh: RefreshCw, scan: ScanText, settings: Settings, layers: Layers, users: Users, files: Files, check: CheckSquare, upload: Upload, user: User, search: Search, paper: FileText };

export function Sidebar({ items, roleLabel }: { items: NavItem[]; roleLabel: string }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const active = (i: NavItem) => (i.exact ? path === i.href : path === i.href || path.startsWith(i.href + "/"));
  const best = items.filter(active).sort((a, b) => b.href.length - a.href.length)[0];
  const nav = (
    <nav className="flex flex-col gap-0.5 p-2" aria-label="Main">
      {items.map((i) => {
        const Icon = ICONS[i.icon] ?? Home;
        const on = best?.href === i.href;
        return (
          <Link key={i.href} href={i.href} onClick={() => setOpen(false)} aria-current={on ? "page" : undefined}
            className={cn("flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-[13.5px]", on ? "bg-burgundy-50 font-semibold text-burgundy-700 shadow-[inset_3px_0_0_#8B2027]" : "text-ink hover:bg-page")}>
            <Icon className={cn("h-4 w-4 shrink-0", on ? "text-burgundy-600" : "text-ink-muted")} />
            <span>{i.label}</span>
          </Link>
        );
      })}
    </nav>
  );
  return (
    <>
      <button className="fixed left-3 top-[14px] z-40 rounded p-1.5 text-ink lg:hidden" onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}</button>
      <aside className={cn("fixed inset-y-0 left-0 z-30 flex w-60 shrink-0 flex-col overflow-hidden border-r border-line bg-white pt-[3px] transition-transform lg:sticky lg:top-0 lg:h-screen lg:translate-x-0", open ? "translate-x-0" : "-translate-x-full")}>
        {/* Brand block: university colours with the campus gate faintly behind */}
        <Link href={items[0].href} className="relative flex items-center gap-2.5 overflow-hidden bg-gradient-to-br from-burgundy-600 to-burgundy-800 px-4 py-3.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/campus-hero.jpg" alt="" aria-hidden className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-[0.16] mix-blend-luminosity" />
          <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/bu-logo.png" alt="Barkatullah University logo" className="h-9 w-auto" />
          </span>
          <span className="relative leading-tight">
            <span className="block text-[13.5px] font-semibold text-white">Barkatullah University</span>
            <span className="block whitespace-nowrap text-[10.5px] text-white/80">Digital Copy Evaluation Portal</span>
          </span>
        </Link>
        <div className="px-4 pb-1 pt-4 text-[11px] font-medium text-ink-soft">{roleLabel}</div>
        <div className="relative z-10 flex-1 overflow-y-auto">{nav}</div>
        {/* Campus gate, faded into the sidebar */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/campus-hero.jpg" alt="" aria-hidden className="pointer-events-none h-auto w-full shrink-0 opacity-50 [filter:grayscale(.6)_sepia(.25)] [mask-image:linear-gradient(to_bottom,transparent_0%,black_60%)] [@media(max-height:620px)]:hidden" />
      </aside>
      {open && <div className="fixed inset-0 z-20 bg-ink/30 lg:hidden" onClick={() => setOpen(false)} />}
    </>
  );
}
