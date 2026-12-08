import Link from "next/link";
import { cn } from "@/lib/utils";

type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "blue";
export const btnClass = (v: BtnVariant = "primary", size: "sm" | "md" = "md") =>
  cn(
    "inline-flex items-center justify-center gap-1.5 rounded font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap",
    size === "sm" ? "h-8 px-3 text-[13px]" : "h-9 px-4 text-sm",
    v === "primary" && "bg-burgundy-600 text-white hover:bg-burgundy-700",
    v === "blue" && "bg-navy-600 text-white hover:bg-navy-700",
    v === "secondary" && "border border-line-strong bg-white text-ink hover:bg-page",
    v === "ghost" && "text-navy-600 hover:bg-navy-50",
    v === "danger" && "border border-bad/30 bg-white text-bad hover:bg-bad-bg",
  );

export function Button({ variant, size, className, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md" }) {
  return <button {...p} className={cn(btnClass(variant, size), className)} />;
}
export function LinkButton({ variant, size, className, ...p }: React.ComponentProps<typeof Link> & { variant?: BtnVariant; size?: "sm" | "md" }) {
  return <Link {...p} className={cn(btnClass(variant, size), className)} />;
}

export function Card({ title, actions, children, className, pad = true, sub }: { title?: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string; pad?: boolean }) {
  return (
    <section className={cn("rounded border border-line bg-white", className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            {title && <h2 className="text-[15px] font-semibold">{title}</h2>}
            {sub && <p className="mt-0.5 text-xs text-ink-muted">{sub}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={pad ? "p-4" : ""}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, sub, actions, back }: { title: React.ReactNode; sub?: React.ReactNode; actions?: React.ReactNode; back?: { href: string; label: string } }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        {back && <Link href={back.href} className="mb-1 inline-block text-[13px] text-navy-600 hover:underline">← {back.label}</Link>}
        <h1 className="text-xl font-semibold">{title}</h1>
        {sub && <p className="mt-1 text-sm text-ink-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const TONES = {
  grey: "bg-page text-ink-muted border-line",
  blue: "bg-navy-50 text-navy-700 border-navy-100",
  red: "bg-burgundy-50 text-burgundy-700 border-burgundy-100",
  green: "bg-ok-bg text-ok border-ok/20",
  amber: "bg-warn-bg text-warn border-warn/25",
  error: "bg-bad-bg text-bad border-bad/20",
};
export type Tone = keyof typeof TONES;
export function Badge({ tone = "grey", children, className }: { tone?: Tone; children: React.ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded border px-1.5 py-0.5 text-xs font-medium", TONES[tone], className)}>{children}</span>;
}

const STATUS_TONE: Record<string, Tone> = {
  DRAFT: "grey", PROCESSING: "blue", VERIFICATION: "amber", MASKING: "blue", READY: "blue", COMPLETED: "green", SUBMITTED: "blue", ASSIGNED: "blue", IN_EVALUATION: "amber", EVALUATED: "green",
  MATCHED: "green", NEEDS_VERIFICATION: "amber", VERIFIED: "green", NOT_STARTED: "grey", SUPERSEDED: "grey",
  PENDING: "grey", PUBLISHED: "green", ABSENT: "grey", UPLOADED: "grey", NEEDS_REVIEW: "amber", FAILED: "error",
  QUEUED: "grey", RUNNING: "blue", DONE: "green", ACTIVE: "green", CLOSED: "grey", OPEN: "amber", RESOLVED: "green",
  PENDING_ASSIGNMENT: "amber", DECIDED: "green", REJECTED: "grey", PASS: "green", FAIL: "error",
};
const STATUS_LABEL: Record<string, string> = { VERIFICATION: "Verification required", IN_EVALUATION: "In evaluation", NEEDS_VERIFICATION: "Needs verification", NEEDS_REVIEW: "Needs review", NOT_STARTED: "Not started", PENDING_ASSIGNMENT: "Awaiting assignment", READY: "Ready for review" };
export function Status({ s }: { s: string }) {
  return <Badge tone={STATUS_TONE[s] ?? "grey"}>{STATUS_LABEL[s] ?? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ")}</Badge>;
}

export function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: "red" | "blue" | "green" | "amber" }) {
  return (
    <div className={cn("rounded border border-line bg-white px-4 py-3", tone === "red" && "border-l-4 border-l-burgundy-600", tone === "blue" && "border-l-4 border-l-navy-600", tone === "green" && "border-l-4 border-l-ok", tone === "amber" && "border-l-4 border-l-warn")}>
      <div className="text-[13px] text-ink-muted">{label}</div>
      <div className="num mt-1 text-2xl font-semibold">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-ink-muted">{hint}</div>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="rounded border border-dashed border-line-strong bg-white px-6 py-10 text-center">
      <p className="font-medium">{title}</p>
      {children && <div className="mx-auto mt-1 max-w-md text-sm text-ink-muted">{children}</div>}
    </div>
  );
}

export function Notice({ tone = "blue", title, children }: { tone?: "blue" | "amber" | "error" | "green"; title?: string; children: React.ReactNode }) {
  return (
    <div className={cn("rounded border px-4 py-3 text-sm", tone === "blue" && "border-navy-100 bg-navy-50 text-navy-800", tone === "amber" && "border-warn/30 bg-warn-bg text-[#7A4F12]", tone === "error" && "border-bad/25 bg-bad-bg text-bad", tone === "green" && "border-ok/25 bg-ok-bg text-ok")}>
      {title && <p className="font-semibold">{title}</p>}
      <div className={title ? "mt-0.5" : ""}>{children}</div>
    </div>
  );
}

export function Table({ head, children, empty }: { head: React.ReactNode[]; children: React.ReactNode; empty?: string }) {
  const has = Array.isArray(children) ? children.flat().filter(Boolean).length > 0 : !!children;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead><tr>{head.map((h, i) => <th key={i} className="th">{h}</th>)}</tr></thead>
        <tbody>{has ? children : <tr><td className="td py-8 text-center text-ink-muted" colSpan={head.length}>{empty ?? "Nothing to show yet."}</td></tr>}</tbody>
      </table>
    </div>
  );
}

export function KV({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-1 gap-y-2 text-sm">
      {items.map(([k, v]) => (
        <div key={k} className="flex gap-3"><dt className="w-44 shrink-0 text-ink-muted">{k}</dt><dd className="min-w-0 font-medium">{v ?? "—"}</dd></div>
      ))}
    </dl>
  );
}

export function Progress({ value, tone = "blue" }: { value: number; tone?: "blue" | "red" | "green" }) {
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={100}>
      <div className={cn("h-full rounded-full", tone === "blue" ? "bg-navy-600" : tone === "red" ? "bg-burgundy-600" : "bg-ok")} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}
