import Link from "next/link";
export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-page p-6 text-center">
      <p className="text-sm font-semibold text-burgundy-700">Barkatullah University — Digital Copy Evaluation Portal</p>
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-ink-muted">The page may have moved, or you may not have access to it.</p>
      <Link href="/" className="link">Go to your dashboard</Link>
    </div>
  );
}
