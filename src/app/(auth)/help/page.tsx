import Link from "next/link";
import { AuthLayout } from "@/components/auth/brand-panel";

export const metadata = { title: "Help & Support" };
const FAQ: [string, string][] = [
  ["I don't have an account.", "Accounts are created by your college administrator (faculty, uploaders and re-evaluation managers) or by the university (college administrators). Contact your college's examination cell."],
  ["I forgot my password.", "Contact your college administrator (uploaders can also ask the faculty member they work for). They will give you a temporary password; you set a new one at first sign-in."],
  ["My upload stopped halfway.", "Choose the same file again from the same computer. The upload resumes from where it stopped."],
  ["The portal says “Verification required”.", "OCR found something it could not confirm. Open the batch, go to the Verification Required tab and resolve each item. Only flagged records need checking."],
  ["Can I see whose answer sheet I am checking?", "No. Evaluators see only anonymous IDs (BU-COPY-…) and masked answer sheets, so checking stays unbiased."],
];
export default function Help() {
  return (
    <AuthLayout>
      <div className="rounded-lg border border-line bg-white p-6 shadow-sm sm:p-8">
        <h2 className="text-2xl font-bold">Help &amp; Support</h2>
        <div className="mt-2 h-1 w-14 rounded bg-burgundy-600" />
        <dl className="mt-5 space-y-4 text-sm">
          {FAQ.map(([q, a]) => <div key={q} id={/forgot/i.test(q) ? "forgot" : undefined}><dt className="font-semibold">{q}</dt><dd className="mt-0.5 text-ink-muted">{a}</dd></div>)}
        </dl>
        <p className="mt-5 rounded border border-line bg-page p-3 text-sm">Examination cell, Barkatullah University, Bhopal. For technical problems, contact your college administrator first.</p>
        <Link href="/login" className="link mt-5 inline-block text-sm">← Back to sign in</Link>
      </div>
    </AuthLayout>
  );
}
