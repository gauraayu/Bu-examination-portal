"use client";
import { useState } from "react";

/** "How much will OCR cost?" — quick estimate from students, papers and pages per copy. */
export function OcrEstimator({ usdPer1000, inr, free, avgPages }: { usdPer1000: number; inr: number; free: number; avgPages: number }) {
  const [v, setV] = useState({ students: 1000, papers: 5, pages: avgPages >= 8 ? Math.round(avgPages) : 20 });
  const pages = v.students * v.papers * v.pages;
  const paid = Math.max(0, pages - free);
  const usd = (paid / 1000) * usdPer1000;
  const rs = usd * inr;
  const perPage = (usdPer1000 / 1000) * inr;
  const fmt = (n: number) => (n > 0 && n < 100 ? `₹${n.toFixed(2)}` : `₹${Math.round(n).toLocaleString("en-IN")}`);
  const field = (k: keyof typeof v, label: string, hint: string) => (
    <div>
      <label className="label" htmlFor={`e-${k}`}>{label}</label>
      <input id={`e-${k}`} type="number" min={0} className="field num" value={v[k]} onChange={(e) => setV({ ...v, [k]: Math.max(0, Number(e.target.value) || 0) })} />
      <p className="mt-1 text-xs text-ink-muted">{hint}</p>
    </div>
  );
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_1.2fr]">
      <div className="grid content-start gap-3 sm:grid-cols-3 lg:grid-cols-1">
        {field("students", "Students", "who wrote the exam")}
        {field("papers", "Papers per student", "subjects in the exam")}
        {field("pages", "Pages per answer sheet", `a typical copy is 16–24 pages${avgPages ? ` · scanned so far: ${avgPages.toFixed(1)}` : ""}`)}
      </div>
      <div className="rounded border border-line bg-page p-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          <div><dt className="text-ink-muted">Answer sheets</dt><dd className="num text-lg font-semibold">{(v.students * v.papers).toLocaleString("en-IN")}</dd></div>
          <div><dt className="text-ink-muted">Pages to read</dt><dd className="num text-lg font-semibold">{pages.toLocaleString("en-IN")}</dd></div>
          <div><dt className="text-ink-muted">Free pages</dt><dd className="num text-lg font-semibold">− {Math.min(free, pages).toLocaleString("en-IN")}</dd></div>
          <div><dt className="text-ink-muted">Paid pages</dt><dd className="num text-lg font-semibold">{paid.toLocaleString("en-IN")}</dd></div>
        </dl>
        <div className="mt-4 border-t border-line pt-3">
          <p className="text-sm text-ink-muted">Estimated OCR cost for this exam</p>
          <p className="num text-3xl font-semibold text-burgundy-700">{fmt(rs)}</p>
          <p className="num mt-0.5 text-sm text-ink-muted">${usd.toFixed(2)} · ≈ {fmt(v.papers && v.students ? rs / (v.students * v.papers) : 0)} per answer sheet · ≈ {fmt(v.students ? rs / v.students : 0)} per student · ₹{perPage.toFixed(3)} per page</p>
        </div>
        <p className="mt-3 text-xs text-ink-muted">Each page is read once (cached). Free pages apply once per month for the whole university. GST extra. Rates come from the settings below.</p>
      </div>
    </div>
  );
}
