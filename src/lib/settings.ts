import "server-only";
import { prisma, type Db } from "@/lib/db";

/** Defaults; Super Admin (scope "university") or College Admin (scope = collegeId) can override. */
export const DEFAULTS = {
  reevalPolicy: "REVISED" as "REVISED" | "HIGHER" | "AVERAGE",
  markStep: 0.5,
  passPercentOverall: 40,
  ocrMonthlyBudgetUsd: 50,
  ocrBudgetWarnPercent: 80,
  ocrMaxBatchPages: 3000,
  coverTemplate: null as null | { x: number; y: number; w: number; h: number }[],
  ocrRetryLimit: 3,
  ocrFreePagesPerMonth: 1000,
  ocrUsdPer1000: 1.5,
  usdToInr: 84,
  reevalDeadlineDays: 7,
  // Question paper read by OCR is approved straight away (no manual review step). The scheme can still be corrected later.
  autoApprovePapers: true,
  // Students found on answer-sheet covers or the copy register are added to the student list automatically
  // (no confirmation) when the roll number and name were read clearly.
  autoRegisterStudents: true,
  // Gemini (AI reading) price per 1M tokens in USD — for the cost page. A free-tier key costs nothing;
  // these show what the same reading would cost on a paid key. Check ai.google.dev/pricing for your model.
  geminiUsdPer1MInput: 0.75,
  geminiUsdPer1MOutput: 3.75,
  dataRetentionYears: 5,
};
export type SettingKey = keyof typeof DEFAULTS;

export async function getSetting<K extends SettingKey>(key: K, collegeId?: string | null, db: Db = prisma): Promise<(typeof DEFAULTS)[K]> {
  const rows = await db.setting.findMany({ where: { key, scope: { in: collegeId ? [collegeId, "university"] : ["university"] } } });
  const v = rows.find((r) => r.scope === collegeId) ?? rows.find((r) => r.scope === "university");
  return (v ? v.value : DEFAULTS[key]) as (typeof DEFAULTS)[K];
}

export async function setSetting(key: SettingKey, value: unknown, scope: string, by: string) {
  await prisma.setting.upsert({ where: { scope_key: { scope, key } }, create: { scope, key, value: value as never, updatedBy: by }, update: { value: value as never, updatedBy: by } });
}
