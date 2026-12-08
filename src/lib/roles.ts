import type { Role } from "@prisma/client";

export const ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: "Super Admin",
  COLLEGE_ADMIN: "College Admin",
  FACULTY: "Faculty",
  UPLOADER: "Authorized Uploader",
  REEVAL_MANAGER: "Re-Evaluation Manager",
};

export const HOME: Record<Role, string> = {
  SUPER_ADMIN: "/super",
  COLLEGE_ADMIN: "/admin",
  FACULTY: "/faculty",
  UPLOADER: "/uploader",
  REEVAL_MANAGER: "/reeval",
};

/** Which roles may open which portal prefix. */
export const PORTAL_ROLES: Record<string, Role[]> = {
  "/super": ["SUPER_ADMIN"],
  "/admin": ["COLLEGE_ADMIN"],
  "/faculty": ["FACULTY"],
  "/uploader": ["UPLOADER"],
  "/reeval": ["REEVAL_MANAGER", "COLLEGE_ADMIN", "SUPER_ADMIN"],
  "/evaluate": ["FACULTY"],
};
