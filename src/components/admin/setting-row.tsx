"use client";
import { useState } from "react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { act } from "../client";
import { btnClass } from "../ui";

export function SettingRow({ k, label, hint, value, options, step, collegeId }: { k: string; label: string; hint?: string; value: string | number; options?: { value: string; label: string }[]; step?: string; collegeId?: string }) {
  const [v, setV] = useState(String(value));
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <form className="grid items-center gap-2 border-b border-line py-3 last:border-0 md:grid-cols-[1fr_220px_auto]" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await act("setSetting", { key: k, value: v, collegeId }); toast.success("Saved"); router.refresh(); } catch (x) { toast.error((x as Error).message); } setBusy(false); }}>
      <div><p className="text-sm font-medium">{label}</p>{hint && <p className="text-xs text-ink-muted">{hint}</p>}</div>
      {options ? <select className="field" value={v} onChange={(e) => setV(e.target.value)} aria-label={label}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select> : <input className="field num" type="number" step={step ?? "any"} value={v} onChange={(e) => setV(e.target.value)} aria-label={label} />}
      <button className={btnClass("secondary", "sm")} disabled={busy || v === String(value)}>Save</button>
    </form>
  );
}
