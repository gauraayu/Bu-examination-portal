import type { Role } from "@prisma/client";

/** OCR cost pages are hidden from the menus unless NEXT_PUBLIC_SHOW_OCR_COST=1 is set in .env (then rebuild). */
export const SHOW_OCR_COST = process.env.NEXT_PUBLIC_SHOW_OCR_COST === "1";

export type NavItem = { href: string; label: string; icon: string; exact?: boolean };
export const NAV: Record<Role, NavItem[]> = {
  SUPER_ADMIN: [
    { href: "/super", label: "Dashboard", icon: "home", exact: true },
    { href: "/super/colleges", label: "Colleges & Users", icon: "building" },
    { href: "/super/exams", label: "Examinations", icon: "calendar" },
    { href: "/super/monitoring", label: "Evaluation Monitoring", icon: "activity" },
    { href: "/super/results", label: "Results & Reports", icon: "chart" },
    { href: "/reeval/requests", label: "Re-Evaluation", icon: "refresh" },
    ...(SHOW_OCR_COST ? [{ href: "/super/ocr", label: "OCR Usage & Cost", icon: "scan" }] : []),
    { href: "/super/settings", label: "System Settings", icon: "settings" },
  ],
  COLLEGE_ADMIN: [
    { href: "/admin", label: "Dashboard", icon: "home", exact: true },
    { href: "/admin/academic", label: "Academic Management", icon: "layers" },
    { href: "/admin/people", label: "Faculty & Students", icon: "users" },
    { href: "/admin/exams", label: "Examinations", icon: "calendar" },
    { href: "/admin/papers", label: "Question Papers", icon: "paper" },
    { href: "/admin/copies", label: "Copy Management", icon: "files" },
    { href: "/admin/evaluation", label: "Evaluation", icon: "check" },
    { href: "/admin/results", label: "Results & Reports", icon: "chart" },
    { href: "/reeval/search", label: "Re-Evaluation", icon: "refresh" },
    ...(SHOW_OCR_COST ? [{ href: "/admin/ocr", label: "OCR Cost", icon: "scan" }] : []),
  ],
  FACULTY: [
    { href: "/faculty", label: "Dashboard", icon: "home", exact: true },
    { href: "/faculty/uploads", label: "My Uploads", icon: "upload" },
    { href: "/faculty/assigned", label: "Assigned Copies", icon: "check" },
    { href: "/faculty/results", label: "My Batch Results", icon: "chart" },
    { href: "/faculty/reeval", label: "Re-Evaluation", icon: "refresh" },
    { href: "/faculty/profile", label: "My Profile", icon: "user" },
  ],
  UPLOADER: [
    { href: "/uploader", label: "Dashboard", icon: "home", exact: true },
    { href: "/uploader/upload", label: "Upload Copies", icon: "upload" },
    { href: "/uploader/batches", label: "My Batches", icon: "files" },
  ],
  REEVAL_MANAGER: [
    { href: "/reeval", label: "Dashboard", icon: "home", exact: true },
    { href: "/reeval/search", label: "Student Search", icon: "search" },
    { href: "/reeval/requests", label: "Re-Evaluation Requests", icon: "refresh" },
    { href: "/reeval/reports", label: "Reports", icon: "chart" },
  ],
};
