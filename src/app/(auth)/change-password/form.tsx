"use client";
import Link from "next/link";
import { useState } from "react";
import { act } from "@/components/client";
import { btnClass } from "@/components/ui";

export function ChangePasswordForm({ forced, home }: { forced: boolean; home: string }) {
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="rounded-lg border border-line bg-white p-6 shadow-sm sm:p-8">
      <h2 className="text-2xl font-bold">{forced ? "Set your password" : "Change password"}</h2>
      <div className="mt-2 h-1 w-14 rounded bg-burgundy-600" />
      {forced && <p className="mt-3 text-sm text-ink-muted">You signed in with a temporary password. Choose a new password to continue.</p>}
      <form className="mt-5 space-y-4" onSubmit={async (e) => {
        e.preventDefault(); setErr("");
        if (f.next !== f.confirm) return setErr("The new passwords do not match.");
        setBusy(true);
        try { await act("changePassword", { current: f.current, next: f.next }); window.location.href = home; } catch (x) { setErr((x as Error).message); setBusy(false); }
      }}>
        {(["current", "next", "confirm"] as const).map((k) => (
          <div key={k}><label className="label" htmlFor={k}>{k === "current" ? (forced ? "Temporary password" : "Current password") : k === "next" ? "New password" : "Confirm new password"}</label>
            <input id={k} type="password" className="field h-11" autoComplete={k === "current" ? "current-password" : "new-password"} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} required /></div>
        ))}
        <p className="text-xs text-ink-muted">At least 10 characters, with an uppercase letter, a lowercase letter and a number.</p>
        {err && <p role="alert" className="rounded border border-bad/25 bg-bad-bg px-3 py-2 text-sm text-bad">{err}</p>}
        <button className={`${btnClass("primary")} h-11 w-full`} disabled={busy}>Save password</button>
      </form>
      {!forced ? <Link href={home} className="link mt-5 inline-block text-sm">← Back</Link> : <form action="/api/auth/logout" method="post" className="mt-5"><button className="link text-sm">Sign out</button></form>}
    </div>
  );
}
