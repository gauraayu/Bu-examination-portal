"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { btnClass } from "./ui";
import { cn } from "@/lib/utils";

export async function api<T = Record<string, unknown>>(path: string, body?: unknown, method = "POST"): Promise<T> {
  const r = await fetch(path, { method, headers: body !== undefined ? { "content-type": "application/json" } : undefined, body: body !== undefined ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message ?? `Request failed (${r.status})`);
  return j as T;
}
export const act = <T = Record<string, unknown>,>(name: string, payload: unknown = {}) => api<T>(`/api/act/${name}`, payload);

export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Keep the latest onClose without re-running the effect: the parent re-renders on every keystroke,
  // and re-running it used to move the focus away from the field being typed in.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && closeRef.current();
    window.addEventListener("keydown", k);
    // Focus once, when the dialog opens: the first field in the body (not the × button).
    const visible = (sel: string) => Array.from(body.current?.querySelectorAll<HTMLElement>(sel) ?? []).find((e) => e.offsetParent !== null);
    (visible("input:not([type=hidden]),select,textarea") ?? visible("button") ?? ref.current?.querySelector<HTMLElement>("button"))?.focus();
    return () => window.removeEventListener("keydown", k);
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/40 p-4 pt-[8vh]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cn("w-full rounded border border-line bg-white shadow-xl", wide ? "max-w-3xl" : "max-w-lg")}>
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <h2 className="text-[15px] font-semibold">{title}</h2>
          <button onClick={onClose} className="rounded px-2 text-lg text-ink-muted hover:bg-page" aria-label="Close">×</button>
        </div>
        <div ref={body} className="p-4">{children}</div>
      </div>
    </div>
  );
}

export type Field = {
  name: string; label: string; type?: "text" | "email" | "number" | "date" | "select" | "textarea" | "checkbox" | "file" | "password" | "multiselect" | "newpassword";
  options?: { value: string; label: string }[]; required?: boolean; placeholder?: string; defaultValue?: string | number | boolean | string[]; hint?: string; step?: string; accept?: string; fileKind?: string;
};

export function Fields({ fields, values, set }: { fields: Field[]; values: Record<string, unknown>; set: (k: string, v: unknown) => void }) {
  return (
    <div className="grid gap-3">
      {fields.map((f) => (
        <div key={f.name}>
          {f.type === "checkbox" ? (
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="h-4 w-4 accent-burgundy-600" checked={!!values[f.name]} onChange={(e) => set(f.name, e.target.checked)} /> {f.label}</label>
          ) : (
            <>
              <label className="label" htmlFor={`f-${f.name}`}>{f.label}{f.required && <span className="text-bad"> *</span>}</label>
              {f.type === "select" ? (
                <select id={`f-${f.name}`} className="field" required={f.required} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)}>
                  <option value="">Select…</option>
                  {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              ) : f.type === "multiselect" ? (
                <div className="max-h-44 overflow-y-auto rounded border border-line-strong p-2">
                  {f.options?.map((o) => {
                    const cur = (values[f.name] as string[]) ?? [];
                    return <label key={o.value} className="flex items-center gap-2 py-0.5 text-sm"><input type="checkbox" className="accent-burgundy-600" checked={cur.includes(o.value)} onChange={(e) => set(f.name, e.target.checked ? [...cur, o.value] : cur.filter((x) => x !== o.value))} />{o.label}</label>;
                  })}
                </div>
              ) : f.type === "textarea" ? (
                <textarea id={`f-${f.name}`} className="field min-h-[90px]" required={f.required} placeholder={f.placeholder} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} />
              ) : f.type === "newpassword" ? (
                <NewPassword value={(values[f.name] as { mode: "generate" | "manual"; value: string } | undefined) ?? { mode: "generate", value: "" }} onChange={(v) => set(f.name, v)} />
              ) : f.type === "file" ? (
                <FileUpload kind={f.fileKind} accept={f.accept} onUploaded={(file) => set(f.name, file.id)} />
              ) : (
                <input id={`f-${f.name}`} className="field" type={f.type ?? "text"} step={f.step} required={f.required} placeholder={f.placeholder} value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} />
              )}
            </>
          )}
          {f.hint && <p className="mt-1 text-xs text-ink-muted">{f.hint}</p>}
        </div>
      ))}
    </div>
  );
}

/** Button that runs a server action, optionally after a confirmation or a small form. */
export function ActionButton({ action, payload = {}, label, variant = "secondary", size = "sm", confirm, fields, title, onDone, refresh = true, success, className, disabled }: {
  action: string; payload?: Record<string, unknown>; label: React.ReactNode; variant?: "primary" | "secondary" | "ghost" | "danger" | "blue"; size?: "sm" | "md";
  confirm?: string; fields?: Field[]; title?: string; onDone?: (r: Record<string, unknown>) => void; refresh?: boolean; success?: string; className?: string; disabled?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [vals, setVals] = useState<Record<string, unknown>>({});
  const [secret, setSecret] = useState<null | { email?: string; name?: string; role?: string; password: string; mode?: string; mustChange?: boolean; subjects?: string[]; classes?: string[]; extra?: string }>(null);
  const run = async (extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await act(action, { ...payload, ...extra });
      toast.success(success ?? (typeof r.message === "string" ? r.message : "Done"));
      setOpen(false);
      onDone?.(r);
      if (typeof r.temporaryPassword === "string") { const u = (r.user ?? {}) as { email?: string; name?: string; role?: string }; setSecret({ email: u.email, name: u.name, role: u.role, password: r.temporaryPassword, mode: r.passwordMode as string | undefined, mustChange: r.mustChangePassword as boolean | undefined, subjects: r.subjects as string[] | undefined, classes: r.classes as string[] | undefined }); }
      else if (Array.isArray(r.passwords) || Array.isArray(r.errors)) setSecret({ password: "", extra: `${r.created ?? 0} created, ${r.skipped ?? 0} skipped (already present).${(r.errors as { row: number; message: string }[]).length ? `\n\nProblems:\n${(r.errors as { row: number; message: string }[]).map((e) => `Row ${e.row}: ${e.message}`).join("\n")}` : ""}${(r.passwords as { email: string; temporaryPassword: string }[] | undefined)?.length ? `\n\nTemporary passwords:\n${(r.passwords as { email: string; temporaryPassword: string }[]).map((x) => `${x.email}  ${x.temporaryPassword}`).join("\n")}` : ""}` });
      if (refresh) router.refresh();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const start = () => {
    if (fields || confirm) { setVals(Object.fromEntries((fields ?? []).filter((f) => f.defaultValue !== undefined).map((f) => [f.name, f.defaultValue]))); setOpen(true); }
    else run();
  };
  return (
    <>
      <button type="button" className={cn(btnClass(variant, size), className)} disabled={busy || disabled} onClick={start}>{busy && !open ? "Working…" : label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title ?? (typeof label === "string" ? label : "Confirm")}>
        <form onSubmit={(e) => { e.preventDefault(); const entries = Object.entries(vals).flatMap(([k, v]): [string, unknown][] => { const t = (fields ?? []).find((f) => f.name === k)?.type; if (t === "newpassword") { const pv = v as { mode: string; value: string }; return [["password", pv.mode === "manual" ? pv.value : undefined], ["passwordMode", pv.mode]]; } return [[k, t === "number" && v !== "" ? Number(v) : v === "" ? undefined : v]]; }); const bad = (fields ?? []).some((f) => f.type === "newpassword" && (vals[f.name] as { mode?: string; value?: string } | undefined)?.mode === "manual" && passwordProblem(String((vals[f.name] as { value?: string }).value ?? ""))); if (bad) { toast.error(passwordProblem(String(((fields ?? []).map((f) => vals[f.name]).find((v) => (v as { mode?: string })?.mode === "manual") as { value?: string })?.value ?? "")) ?? "Check the password"); return; } run(Object.fromEntries(entries)); }}>
          {confirm && <p className="mb-3 text-sm text-ink">{confirm}</p>}
          {fields && <Fields fields={fields} values={vals} set={(k, v) => setVals((s) => ({ ...s, [k]: v }))} />}
          <div className="mt-4 flex justify-end gap-2">
            <button type="button" className={btnClass("secondary")} onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className={btnClass(variant === "danger" ? "danger" : "primary")} disabled={busy}>{busy ? "Working…" : typeof label === "string" ? label : "Confirm"}</button>
          </div>
        </form>
      </Dialog>
      <Dialog open={!!secret} onClose={() => setSecret(null)} title={secret?.extra ? "Import finished" : secret?.name ? "Account created" : "New password"}>
        {secret?.extra ? <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded bg-page p-3 text-[13px]">{secret.extra}</pre> : secret && <Credentials s={secret} />}
        <div className="mt-4 flex justify-end"><button className={btnClass("primary")} onClick={() => setSecret(null)}>Done</button></div>
      </Dialog>
    </>
  );
}

const CHUNK = 4 * 1024 * 1024;
export type UploadedFile = { id: string; fileName: string; pageCount: number | null; sizeBytes: number };

/** Uploads a file in 4 MB parts; an interrupted upload resumes from the last part the server received. */
export async function uploadFile(file: File, kind: string | undefined, onProgress: (p: number) => void): Promise<UploadedFile> {
  const key = `bu-upload:${file.name}:${file.size}:${file.lastModified}`;
  let sessionId = sessionStorage.getItem(key);
  let received = 0;
  if (sessionId) {
    const s = await api<{ received: number; done: boolean }>(`/api/upload?id=${sessionId}`, undefined, "GET").catch(() => null);
    if (s && !s.done) received = s.received; else sessionId = null;
  }
  if (!sessionId) {
    const s = await api<{ id: string }>("/api/upload", { fileName: file.name, mimeType: file.type || guessMime(file.name), totalBytes: file.size, kind });
    sessionId = s.id; sessionStorage.setItem(key, sessionId);
  }
  while (received < file.size) {
    const part = file.slice(received, received + CHUNK);
    let tries = 0;
    for (;;) {
      const r = await fetch(`/api/upload?id=${sessionId}&offset=${received}`, { method: "PUT", body: part }).catch(() => null);
      if (r?.ok) { received = (await r.json()).received; break; }
      if (r && r.status < 500) { sessionStorage.removeItem(key); throw new Error((await r.json().catch(() => ({})))?.error?.message ?? "Upload failed"); }
      if (++tries > 4) throw new Error("Network problem: the upload paused. Choose the same file again to resume.");
      await new Promise((res) => setTimeout(res, 1500 * tries));
    }
    onProgress((received / file.size) * 100);
  }
  const done = await api<{ file: UploadedFile }>(`/api/upload?id=${sessionId}&finish=1`, {});
  sessionStorage.removeItem(key);
  return done.file;
}
const guessMime = (n: string) => (/\.pdf$/i.test(n) ? "application/pdf" : /\.tiff?$/i.test(n) ? "image/tiff" : /\.png$/i.test(n) ? "image/png" : /\.jpe?g$/i.test(n) ? "image/jpeg" : /\.csv$/i.test(n) ? "text/csv" : /\.xlsx$/i.test(n) ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/octet-stream");

export function FileUpload({ kind, accept, multiple, onUploaded, onAllDone, label = "Choose file", folder }: { kind?: string; accept?: string; multiple?: boolean; onUploaded: (f: UploadedFile) => void | Promise<void>; onAllDone?: (count: number) => void; label?: string; /** also offer "Choose folder" (every matching file inside is uploaded, in name order) */ folder?: boolean }) {
  const [items, setItems] = useState<{ name: string; pct: number; error?: string; done?: boolean; pages?: number | null }[]>([]);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dirInput = useRef<HTMLInputElement>(null);
  const exts = (accept ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
  const handle = async (files: FileList | null) => {
    if (!files?.length) return;
    // Folder uploads carry other files too: keep the accepted types only, in natural name order (Roll 2 before Roll 10).
    const list = Array.from(files)
      .filter((f) => !exts.length || exts.some((e) => f.name.toLowerCase().endsWith(e)))
      .sort((a, b) => ((a as File & { webkitRelativePath?: string }).webkitRelativePath || a.name).localeCompare((b as File & { webkitRelativePath?: string }).webkitRelativePath || b.name, undefined, { numeric: true }));
    if (!list.length) { toast.error("No PDF or image files were found."); return; }
    let ok = 0;
    setItems((s) => [...s, ...list.map((f) => ({ name: f.name, pct: 0 }))]);
    for (const f of list) {
      const upd = (p: Partial<(typeof items)[number]>) => setItems((s) => s.map((x) => (x.name === f.name ? { ...x, ...p } : x)));
      try {
        const r = await uploadFile(f, kind, (pct) => upd({ pct }));
        upd({ pct: 100, done: true, pages: r.pageCount });
        await onUploaded(r);
        ok++;
      } catch (e) { upd({ error: (e as Error).message }); toast.error(`${f.name}: ${(e as Error).message}`); }
    }
    onAllDone?.(ok);
  };
  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); handle(e.dataTransfer.files); }}
        className={cn("flex flex-col items-center justify-center gap-2 rounded border-2 border-dashed px-4 py-6 text-center text-sm", drag ? "border-navy-600 bg-navy-50" : "border-line-strong bg-page")}
      >
        <p className="text-ink-muted">Drag and drop {multiple ? "files" : "a file"} here, or</p>
        <div className="flex flex-wrap justify-center gap-2">
          <button type="button" className={btnClass("secondary", "sm")} onClick={() => input.current?.click()}>{label}</button>
          {folder && <button type="button" className={btnClass("secondary", "sm")} onClick={() => dirInput.current?.click()}>Choose folder</button>}
        </div>
        <input ref={input} type="file" className="hidden" accept={accept} multiple={multiple} onChange={(e) => { handle(e.target.files); e.target.value = ""; }} />
        {folder && <input ref={dirInput} type="file" className="hidden" multiple {...({ webkitdirectory: "", directory: "" } as Record<string, string>)} onChange={(e) => { handle(e.target.files); e.target.value = ""; }} />}
      </div>
      {items.length > 0 && (
        <ul className="mt-2 max-h-72 space-y-1.5 overflow-y-auto">
          {items.length > 3 && <li className="px-1 text-xs text-ink-muted">{items.filter((i) => i.done).length} of {items.length} files uploaded{items.some((i) => i.error) ? ` · ${items.filter((i) => i.error).length} failed` : ""}</li>}
          {items.map((it) => (
            <li key={it.name} className="rounded border border-line bg-white px-3 py-2 text-[13px]">
              <div className="flex items-center justify-between gap-2"><span className="truncate font-medium">{it.name}</span><span className={it.error ? "text-bad" : it.done ? "text-ok" : "text-ink-muted"}>{it.error ? "Failed" : it.done ? `Uploaded${it.pages ? ` · ${it.pages} pages` : ""}` : `${Math.round(it.pct)}%`}</span></div>
              {!it.done && !it.error && <div className="mt-1 h-1.5 rounded-full bg-line"><div className="h-full rounded-full bg-navy-600" style={{ width: `${it.pct}%` }} /></div>}
              {it.error && <p className="mt-0.5 text-bad">{it.error}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Re-renders the page every few seconds while background work is running. */
export function AutoRefresh({ every = 3000, active = true }: { every?: number; active?: boolean }) {
  const router = useRouter();
  useEffect(() => { if (!active) return; const t = setInterval(() => router.refresh(), every); return () => clearInterval(t); }, [active, every, router]);
  return null;
}


/** Same rule as the server: 10+ characters with an upper-case letter, a lower-case letter and a digit. */
export function passwordProblem(p: string): string | null {
  if (p.length < 10) return "Password must be at least 10 characters.";
  if (!/[A-Z]/.test(p) || !/[a-z]/.test(p) || !/\d/.test(p)) return "Password must include an upper-case letter, a lower-case letter and a digit.";
  return null;
}
function generatePassword() {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZ", b = "abcdefghijkmnpqrstuvwxyz", d = "23456789", sym = "@#$%&*";
  const r = new Uint32Array(12); crypto.getRandomValues(r);
  const pick = (set: string, i: number) => set[r[i] % set.length];
  return [pick(a, 0), pick(a, 1), ...[2, 3, 4, 5, 6].map((i) => pick(b, i)), pick(sym, 7), ...[8, 9, 10, 11].map((i) => pick(d, i))].join("");
}
async function copyText(text: string, what: string) {
  try { await navigator.clipboard.writeText(text); toast.success(`${what} copied`); }
  catch { toast.error("Could not copy — select the text and copy it by hand"); }
}

/** Password for a new account: generated securely (default) or typed by the admin, with show / hide / copy. */
function NewPassword({ value, onChange }: { value: { mode: "generate" | "manual"; value: string }; onChange: (v: { mode: "generate" | "manual"; value: string }) => void }) {
  const [show, setShow] = useState(false);
  const problem = value.mode === "manual" && value.value ? passwordProblem(value.value) : null;
  return (
    <div className="rounded-md border border-line p-3">
      <div className="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="Password">
        <label className="flex items-center gap-2"><input type="radio" className="accent-burgundy-600" checked={value.mode === "generate"} onChange={() => onChange({ mode: "generate", value: "" })} />Generate automatically</label>
        <label className="flex items-center gap-2"><input type="radio" className="accent-burgundy-600" checked={value.mode === "manual"} onChange={() => onChange({ mode: "manual", value: value.value || generatePassword() })} />Set password myself</label>
      </div>
      {value.mode === "generate" ? (
        <p className="mt-2 text-xs text-ink-muted">A secure password is created and shown once after the account is made. The person sets their own password at first sign-in.</p>
      ) : (
        <>
          <div className="mt-2 flex flex-wrap gap-2">
            <input aria-label="Password" className="field min-w-0 flex-1 font-mono" type={show ? "text" : "password"} autoComplete="new-password" value={value.value} onChange={(e) => onChange({ mode: "manual", value: e.target.value })} />
            <button type="button" className={btnClass("secondary", "sm")} onClick={() => setShow((x) => !x)}>{show ? "Hide" : "Show"}</button>
            <button type="button" className={btnClass("secondary", "sm")} onClick={() => { onChange({ mode: "manual", value: generatePassword() }); setShow(true); }}>Generate new</button>
            <button type="button" className={btnClass("secondary", "sm")} disabled={!value.value} onClick={() => copyText(value.value, "Password")}>Copy</button>
          </div>
          <p className={cn("mt-1 text-xs", problem ? "text-bad" : "text-ink-muted")}>{problem ?? "At least 10 characters, with an upper-case letter, a lower-case letter and a digit."}</p>
        </>
      )}
    </div>
  );
}

const ROLE_LABEL: Record<string, string> = { SUPER_ADMIN: "Super Admin", COLLEGE_ADMIN: "College Admin", FACULTY: "Faculty", UPLOADER: "Uploader", REEVAL_MANAGER: "Re-evaluation Manager" };
/** Shown once after an account is created (or a password reset): the login details, ready to copy. */
function Credentials({ s }: { s: { email?: string; name?: string; role?: string; password: string; mode?: string; mustChange?: boolean; subjects?: string[]; classes?: string[] } }) {
  const [show, setShow] = useState(false);
  const all = `Barkatullah University — Digital Copy Evaluation Portal\n${s.name ? `Name: ${s.name}\n` : ""}Login ID: ${s.email ?? ""}\nPassword: ${s.password}${s.role ? `\nRole: ${ROLE_LABEL[s.role] ?? s.role}` : ""}${s.mustChange !== false ? "\nYou will be asked to set your own password at first sign-in." : ""}`;
  return (
    <div className="space-y-3 text-sm">
      {s.name && <p className="flex items-center gap-2 text-good"><Check className="h-4 w-4" />Account created and ready to sign in.</p>}
      <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-2">
        {s.name && <><dt className="text-ink-muted">Name</dt><dd className="font-medium">{s.name}</dd></>}
        <dt className="text-ink-muted">Login ID</dt><dd className="flex flex-wrap items-center gap-2"><code className="rounded bg-page px-2 py-0.5">{s.email}</code>{s.email && <button type="button" className="link text-xs" onClick={() => copyText(s.email!, "Login ID")}>Copy</button>}</dd>
        <dt className="text-ink-muted">Password</dt><dd className="flex flex-wrap items-center gap-2"><code className="rounded bg-page px-2 py-0.5 font-semibold">{show ? s.password : "•".repeat(Math.min(14, s.password.length))}</code><button type="button" className="link text-xs" onClick={() => setShow((x) => !x)}>{show ? "Hide" : "Show"}</button><button type="button" className="link text-xs" onClick={() => copyText(s.password, "Password")}>Copy</button></dd>
        {s.role && <><dt className="text-ink-muted">Role</dt><dd>{ROLE_LABEL[s.role] ?? s.role}</dd></>}
        {s.subjects && s.subjects.length > 0 && <><dt className="text-ink-muted">Subjects</dt><dd>{s.subjects.join(", ")}</dd></>}
        {s.classes && s.classes.length > 0 && <><dt className="text-ink-muted">Classes</dt><dd>{s.classes.join(", ")}</dd></>}
      </dl>
      <button type="button" className={btnClass("secondary", "sm")} onClick={() => copyText(all, "Login details")}>Copy login details</button>
      <p className="text-ink-muted">{s.mode === "manual" ? "This is the password you set." : "Share it privately; the person sets their own password at first sign-in."} It is stored only in encrypted form and is not shown again.</p>
    </div>
  );
}