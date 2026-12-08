import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { AlertTriangle, CircleCheck, Info, Clock3, CalendarDays } from "lucide-react";
import { cn, fmtDateTime } from "@/lib/utils";

/** Dashboard building blocks: one quiet, consistent look for every role. */

export function DashHeader({ title, sub, meta, actions }: { title: string; sub?: string; meta?: { label: string; value: string }[]; actions?: React.ReactNode }) {
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  return (
    <div className="mb-6 overflow-hidden rounded-xl border border-line bg-white shadow-[0_1px_3px_rgba(16,24,40,.05)]">
      <div className="relative bg-gradient-to-r from-[#FBEEEF] via-[#FCF3F3] to-[#F7E4E5]">
        {/* Campus gate on the right, fading into the card */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/campus-hero.jpg" alt="Barkatullah University main gate" className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-[34%] object-cover object-center md:block [mask-image:linear-gradient(to_right,transparent_0%,black_40%)]" />
        <div className="relative flex flex-wrap items-center justify-between gap-4 px-6 pb-5 pt-5 md:pr-[36%]">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[13px] text-ink-muted"><CalendarDays className="h-3.5 w-3.5 text-burgundy-600" />{today}</p>
            <h1 className="mt-1.5 border-l-[3px] border-burgundy-600 pl-3 text-[24px] font-semibold leading-tight">{title}</h1>
            {sub && <p className="mt-1 pl-[15px] text-sm text-ink-muted">{sub}</p>}
          </div>
          {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
        </div>
      </div>
      {meta && meta.length > 0 && (
        <dl className="grid grid-cols-2 border-t border-burgundy-100 bg-white sm:grid-cols-4">
          {meta.map((m, i) => (
            <div key={m.label} className={cn("px-6 py-3", i > 0 && "sm:border-l sm:border-line")}>
              <dt className="text-[11px] font-medium text-ink-muted">{m.label}</dt>
              <dd className="mt-0.5 text-[13px] font-semibold leading-snug">{m.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

const ACCENT = {
  red: { icon: "bg-white text-burgundy-600 ring-1 ring-burgundy-100", card: "from-burgundy-50 to-white border-burgundy-100" },
  blue: { icon: "bg-white text-navy-600 ring-1 ring-navy-100", card: "from-navy-50 to-white border-navy-100" },
  green: { icon: "bg-white text-ok ring-1 ring-ok/20", card: "from-ok-bg to-white border-ok/20" },
  amber: { icon: "bg-white text-warn ring-1 ring-warn/20", card: "from-warn-bg to-white border-warn/20" },
  grey: { icon: "bg-white text-ink-muted ring-1 ring-line", card: "from-page to-white border-line" },
};
export function Kpi({ icon: Icon, label, value, hint, accent = "blue", href }: { icon: LucideIcon; label: string; value: React.ReactNode; hint?: React.ReactNode; accent?: keyof typeof ACCENT; href?: string }) {
  const a = ACCENT[accent];
  const body = (
    <div className={cn("flex h-full items-start gap-3.5 rounded-xl border bg-gradient-to-br px-4 py-4 shadow-[0_1px_2px_rgba(16,24,40,.04)]", a.card, href && "transition-shadow hover:shadow-md")}>
      <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-lg", a.icon)}><Icon className="h-5 w-5" /></span>
      <div className="min-w-0">
        <p className="text-[13px] text-ink-muted">{label}</p>
        <p className="num mt-0.5 text-[26px] font-semibold leading-none tracking-tight">{value}</p>
        {hint && <p className="mt-1.5 text-xs text-ink-muted">{hint}</p>}
      </div>
    </div>
  );
  return href ? <Link href={href} className="block h-full">{body}</Link> : body;
}
export const KpiRow = ({ children, cols = 4 }: { children: React.ReactNode; cols?: 3 | 4 | 5 }) => (
  <div className={cn("mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2", cols === 3 && "xl:grid-cols-3", cols === 4 && "xl:grid-cols-4", cols === 5 && "lg:grid-cols-3 xl:grid-cols-5")}>{children}</div>
);

export function Panel({ title, sub, action, children, className, flush }: { title: string; sub?: string; action?: React.ReactNode; children: React.ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={cn("rounded-xl border border-line bg-white shadow-[0_1px_2px_rgba(16,24,40,.04)]", className)}>
      <header className="flex items-start justify-between gap-3 px-5 pb-3 pt-4">
        <div><h2 className="text-[15px] font-semibold">{title}</h2>{sub && <p className="mt-0.5 text-xs text-ink-muted">{sub}</p>}</div>
        {action && <div className="shrink-0 text-sm">{action}</div>}
      </header>
      <div className={flush ? "" : "px-5 pb-5"}>{children}</div>
    </section>
  );
}

/**
 * Part-to-whole bar for workflow states (e.g. submitted / in progress / not started).
 * Status colours are always paired with a legend that shows the label and the count.
 */
const SEG = { green: "#287A57", amber: "#B7791F", blue: "#174A70", red: "#8B2027", grey: "#D5DAE0" } as const;
export function StackBar({ parts, total, unit = "" }: { parts: { label: string; value: number; tone: keyof typeof SEG }[]; total?: number; unit?: string }) {
  const sum = total ?? parts.reduce((a, p) => a + p.value, 0);
  const shown = parts.filter((p) => p.value > 0);
  return (
    <div>
      <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-[#EEF0F3]" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(", ")}>
        {sum > 0 && shown.map((p) => <div key={p.label} title={`${p.label}: ${p.value}${unit} (${Math.round((p.value / sum) * 100)}%)`} style={{ width: `${(p.value / sum) * 100}%`, background: SEG[p.tone] }} className="h-full first:rounded-l-full last:rounded-r-full" />)}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px]">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ background: SEG[p.tone] }} />
            <span className="text-ink-muted">{p.label}</span>
            <span className="num font-semibold">{p.value}{unit}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One measure across a few categories, as horizontal bars with the value at the bar's end. */
export function BarList({ rows, max, format = (v: number) => String(v), empty = "No data yet." }: { rows: { label: string; value: number; sub?: string; href?: string }[]; max?: number; format?: (v: number) => string; empty?: string }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-ink-muted">{empty}</p>;
  const top = max ?? Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="space-y-3">
      {rows.map((r) => {
        const label = <span className="truncate text-[13px] font-medium">{r.label}</span>;
        return (
          <li key={r.label} className="grid grid-cols-[minmax(0,9rem)_1fr_3.5rem] items-center gap-3">
            <div className="min-w-0 leading-tight">{r.href ? <Link href={r.href} className="block truncate hover:underline">{label}</Link> : label}{r.sub && <p className="truncate text-[11px] text-ink-muted">{r.sub}</p>}</div>
            <div className="h-2.5 rounded-full bg-[#EEF0F3]" title={`${r.label}: ${format(r.value)}`}>
              <div className="h-full rounded-r-full rounded-l-sm bg-navy-600" style={{ width: r.value > 0 ? `${Math.max(1.5, (r.value / top) * 100)}%` : 0 }} />
            </div>
            <span className="num text-right text-[13px] font-semibold">{format(r.value)}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Ordered workflow stages with counts (a real sequence, so the stages are numbered). */
export function Pipeline({ stages }: { stages: { label: string; value: number; href?: string; tone?: "amber" | "red" }[] }) {
  return (
    <ol className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3 lg:grid-cols-6">
      {stages.map((s, i) => {
        const inner = (
          <div className={cn("h-full bg-white px-3 py-3", s.href && "hover:bg-page")}>
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-ink-muted"><span className="flex h-4 w-4 items-center justify-center rounded-full bg-page text-[10px] font-semibold text-ink-muted">{i + 1}</span>{s.label}</p>
            <p className={cn("num mt-1 text-xl font-semibold", s.value > 0 && s.tone === "amber" && "text-warn", s.value > 0 && s.tone === "red" && "text-burgundy-600")}>{s.value}</p>
          </div>
        );
        return <li key={s.label}>{s.href ? <Link href={s.href} className="block h-full">{inner}</Link> : inner}</li>;
      })}
    </ol>
  );
}

export type Task = { tone: "urgent" | "warn" | "info" | "done"; title: string; detail?: string; href?: string; cta?: string };
/** "Needs your attention": the few things this person should do next. */
export function Tasks({ items, emptyText = "Nothing needs your attention right now." }: { items: Task[]; emptyText?: string }) {
  if (!items.length) return <p className="flex items-center gap-2 rounded border border-ok/20 bg-ok-bg px-4 py-3 text-sm text-ok"><CircleCheck className="h-4 w-4" />{emptyText}</p>;
  const ICON = { urgent: AlertTriangle, warn: Clock3, info: Info, done: CircleCheck };
  const TONE = { urgent: "text-burgundy-600", warn: "text-warn", info: "text-navy-600", done: "text-ok" };
  return (
    <ul className="divide-y divide-line">
      {items.map((t, i) => {
        const I = ICON[t.tone];
        return (
          <li key={i} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            <I className={cn("mt-0.5 h-[18px] w-[18px] shrink-0", TONE[t.tone])} />
            <div className="min-w-0 flex-1"><p className="text-sm font-medium">{t.title}</p>{t.detail && <p className="mt-0.5 text-xs text-ink-muted">{t.detail}</p>}</div>
            {t.href && <Link href={t.href} className="shrink-0 rounded border border-line-strong px-2.5 py-1 text-[13px] font-medium hover:bg-page">{t.cta ?? "Open"}</Link>}
          </li>
        );
      })}
    </ul>
  );
}

export function Activity({ rows }: { rows: { id: string; summary: string | null; action: string; actor: string | null; at: Date }[] }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-ink-muted">No activity yet.</p>;
  return (
    <ol className="relative space-y-3 border-l border-line pl-4">
      {rows.map((r) => (
        <li key={r.id} className="relative">
          <span className="absolute -left-5 top-1.5 h-2 w-2 rounded-full border-2 border-white bg-navy-600 ring-1 ring-line" />
          <p className="text-[13px] leading-snug">{r.summary ?? r.action.replace(/_/g, " ").toLowerCase()}</p>
          <p className="mt-0.5 text-[11px] text-ink-muted">{r.actor ?? "System"} · {fmtDateTime(r.at)}</p>
        </li>
      ))}
    </ol>
  );
}

/** Small circular progress figure with the percentage in the middle. */
export function Ring({ value, label, sub }: { value: number; label: string; sub?: string }) {
  const pct = Math.max(0, Math.min(100, value)); const r = 34, c = 2 * Math.PI * r;
  return (
    <div className="flex items-center gap-4">
      <svg viewBox="0 0 84 84" className="h-[84px] w-[84px] shrink-0 -rotate-90" role="img" aria-label={`${label}: ${Math.round(pct)}%`}>
        <circle cx="42" cy="42" r={r} fill="none" stroke="#EEF0F3" strokeWidth="9" />
        {pct > 0 && <circle cx="42" cy="42" r={r} fill="none" stroke="#287A57" strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(pct / 100) * c} ${c}`} />}
        <text x="42" y="42" textAnchor="middle" dominantBaseline="central" transform="rotate(90 42 42)" className="fill-ink text-[17px] font-semibold">{Math.round(pct)}%</text>
      </svg>
      <div><p className="text-sm font-semibold">{label}</p>{sub && <p className="mt-0.5 text-xs text-ink-muted">{sub}</p>}</div>
    </div>
  );
}
