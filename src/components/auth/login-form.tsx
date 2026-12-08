"use client";
import Link from "next/link";
import { useState } from "react";
import { Eye, EyeOff, LogIn, Mail, Lock, Headset, GraduationCap } from "lucide-react";
import { api } from "../client";
import { cn } from "@/lib/utils";

const DEMO: [string, string][] = [
  ["Super Admin", "superadmin@bu.demo"],
  ["College Admin", "admin@bu.demo"],
  ["Faculty — Dr. Rekha Shrivastava", "buf101@bu.demo"],
  ["Faculty — Dr. Sanjay Mehta", "buf102@bu.demo"],
  ["Faculty — Dr. Kavita Joshi", "buf103@bu.demo"],
  ["Uploader — for Dr. Rekha", "uploader1@bu.demo"],
  ["Uploader — for Dr. Sanjay", "uploader2@bu.demo"],
  ["Uploader — for Dr. Kavita", "uploader3@bu.demo"],
  ["Re-Evaluation Manager", "reeval@bu.demo"],
  ["Re-Evaluation Manager 2", "reeval2@bu.demo"],
];
const serif = { fontFamily: '"Merriweather", Georgia, "Times New Roman", serif' };

export function LoginForm({ demo }: { demo: boolean }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [f, setF] = useState({ identifier: "", password: "", remember: false });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr("");
    if (!f.identifier.trim() || !f.password) { setErr("Enter your email / employee ID and password."); return; }
    setBusy(true);
    try { const r = await api<{ redirect: string }>("/api/auth/login", f); window.location.href = r.redirect; }
    catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  const field = "block h-12 w-full rounded-lg border border-[#D3D9D4] bg-white pl-11 pr-11 text-[15px] text-ink placeholder:text-ink-soft focus:border-[#1F6B45] focus:outline-none focus:ring-2 focus:ring-[#1F6B45]/15";
  return (
    <div className="relative overflow-hidden rounded-2xl border border-[#E3E8E3] bg-white px-6 py-8 shadow-[0_12px_40px_-16px_rgba(16,48,32,0.25)] sm:px-9 lg:py-[min(32px,3.6vh)]">
      <div aria-hidden className="pointer-events-none absolute -right-16 -top-20 h-48 w-72 rounded-[50%] border-[18px] border-[#E7F1E8]" />
      <GraduationCap aria-hidden className="pointer-events-none absolute right-7 top-7 h-14 w-14 text-[#1F6B45]/40" strokeWidth={1.2} />
      <h2 className="relative text-[34px] font-black text-[#123E2A]" style={serif}>Sign In</h2>
      <div className="mt-2 h-1 w-16 rounded bg-[#1F6B45]" />
      <p className="mt-3 text-[15px] text-ink">Access the Digital Copy Evaluation Portal</p>

      <form onSubmit={submit} className="mt-7 space-y-5 lg:mt-[2.4vh] lg:space-y-[min(20px,2.2vh)]" noValidate>
        <div>
          <label className="mb-1.5 block text-[15px] font-semibold text-ink" htmlFor="identifier">Email / Employee ID <span className="text-bad">*</span></label>
          <div className="relative"><Mail className="pointer-events-none absolute left-4 top-3.5 h-5 w-5 text-ink-muted" />
            <input id="identifier" autoComplete="username" required className={cn(field, "pr-4")} placeholder="Enter your registered email or employee ID" value={f.identifier} onChange={(e) => setF({ ...f, identifier: e.target.value })} /></div>
        </div>
        <div>
          <label className="mb-1.5 block text-[15px] font-semibold text-ink" htmlFor="password">Password <span className="text-bad">*</span></label>
          <div className="relative"><Lock className="pointer-events-none absolute left-4 top-3.5 h-5 w-5 text-ink-muted" />
            <input id="password" type={show ? "text" : "password"} autoComplete="current-password" required className={field} placeholder="Enter your password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
            <button type="button" onClick={() => setShow(!show)} className="absolute right-2.5 top-2.5 rounded p-1 text-ink-muted hover:bg-page" aria-label={show ? "Hide password" : "Show password"}>{show ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}</button></div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <label className="flex items-center gap-2.5 text-[15px] text-ink"><input type="checkbox" className="h-[18px] w-[18px] rounded accent-[#1F6B45]" checked={f.remember} onChange={(e) => setF({ ...f, remember: e.target.checked })} /> Remember me</label>
          <Link href="/help#forgot" className="text-sm font-semibold text-[#123E2A] underline-offset-2 hover:underline">Forgot password?</Link>
        </div>
        {err && <p role="alert" className="rounded-lg border border-bad/25 bg-bad-bg px-3 py-2 text-sm text-bad">{err}</p>}
        <button className={cn("flex h-[52px] w-full items-center justify-center gap-3 rounded-lg bg-[#0F4A2E] text-[17px] font-semibold text-white transition-colors hover:bg-[#0B3A24] disabled:cursor-not-allowed disabled:opacity-60")} disabled={busy}>
          <LogIn className="h-5 w-5" />{busy ? "Signing in…" : "Sign In"}
        </button>
      </form>

      <div className="mt-7 flex gap-3.5 rounded-xl bg-[#EEF5EF] px-5 py-4 text-sm lg:mt-[2.4vh] lg:py-[min(16px,1.8vh)]">
        <Headset className="mt-0.5 h-6 w-6 shrink-0 text-[#123E2A]" />
        <div><p className="font-bold text-ink">Need Help?</p><p className="text-ink">Contact your college administrator or visit the <Link href="/help" className="font-semibold text-[#123E2A] underline underline-offset-2">Help &amp; Support</Link> section.</p></div>
      </div>

      {demo && (
        <div className="mt-4 rounded-lg border border-warn/30 bg-warn-bg px-3 py-2.5">
          <label htmlFor="demo" className="mb-1 block text-[12px] font-semibold text-[#7A4F12]">Demo login (development only) — password Demo@12345</label>
          <select id="demo" className="block h-10 w-full rounded-md border border-warn/40 bg-white px-2 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-warn/30" value={DEMO.some(([, e]) => e === f.identifier) ? f.identifier : ""}
            onChange={(e) => e.target.value && setF({ ...f, identifier: e.target.value, password: "Demo@12345" })}>
            <option value="">Choose a demo account…</option>
            {DEMO.map(([role, email]) => <option key={email} value={email}>{role} — {email}</option>)}
          </select>
        </div>
      )}
    </div>
  );
}
