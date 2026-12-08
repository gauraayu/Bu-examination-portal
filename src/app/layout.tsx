import type { Metadata } from "next";
import "@fontsource-variable/inter";
import "./globals.css";
import { Toaster } from "sonner";

export const metadata: Metadata = {
  title: { default: "Digital Copy Evaluation Portal — Barkatullah University, Bhopal", template: "%s · BU Copy Evaluation" },
  description: "Digital Copy Evaluation Portal of Barkatullah University, Bhopal",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Toaster position="top-right" richColors closeButton />
      </body>
    </html>
  );
}
