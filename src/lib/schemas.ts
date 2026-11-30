/**
 * Input validation shared by the intake form, the MCP tools and the tests.
 * The database repeats the hard limits as constraints; these give the person
 * a readable message first.
 */
import { z } from "zod";

// GDPR-shaped data classes. A fixed list for the MVP; it moves to a
// per-tenant vocabulary table when a customer needs its own classes.
export const DATA_CLASSES = ["public", "internal", "confidential", "personal", "special_category"] as const;
export const DATA_CLASS_LABELS: Record<(typeof DATA_CLASSES)[number], string> = {
  public: "Public",
  internal: "Internal",
  confidential: "Confidential",
  personal: "Personal data",
  special_category: "Special-category personal data (GDPR art. 9)",
};

export const STAGES = ["intake", "pilot", "controlled_production", "scale", "retired"] as const;
export type Stage = (typeof STAGES)[number];
export const STAGE_LABELS: Record<Stage, string> = {
  intake: "Intake",
  pilot: "Pilot",
  controlled_production: "Controlled production",
  scale: "Scale",
  retired: "Retired",
};

/** "a, b,, c" → ["a", "b", "c"]; arrays pass through trimmed. */
const list = z
  .union([z.string(), z.array(z.string())])
  .transform((v) => (Array.isArray(v) ? v : v.split(",")).map((s) => s.trim()).filter(Boolean));

export const intakeSchema = z.object({
  title: z.string().trim().min(1, "Give the use case a title").max(200),
  process: z.string().trim().max(2000).default(""),
  ownerPersonId: z.uuid("Choose an owner"),
  systemsTouched: list.default([]),
  dataClasses: z.array(z.enum(DATA_CLASSES)).default([]),
  claimedHoursPerMonth: z.coerce.number().min(0, "Hours cannot be negative").max(100_000).optional(),
  claimedBenefitNote: z.string().trim().max(2000).default(""),
});
export type IntakeInput = z.infer<typeof intakeSchema>;

export const registerAgentSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(""),
  useCaseId: z.uuid().optional(),
  toolName: z.string().trim().max(200).optional(),
  model: z.string().trim().max(200).default(""),
  dataClasses: z.array(z.enum(DATA_CLASSES)).default([]),
  connectors: list.default([]),
});
export type RegisterAgentInput = z.infer<typeof registerAgentSchema>;

export const monthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month as YYYY-MM")
  .transform((m) => `${m}-01`);

export const costForSchema = z
  .object({
    agentId: z.uuid().optional(),
    agentName: z.string().trim().min(1).optional(),
    useCaseId: z.uuid().optional(),
    month: monthSchema,
  })
  .refine((v) => [v.agentId, v.agentName, v.useCaseId].filter(Boolean).length === 1, {
    message: "Give exactly one of agentId, agentName or useCaseId",
  });
export type CostForInput = z.infer<typeof costForSchema>;

export const recordEvaluationSchema = z.object({
  agentName: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1, "Name the evaluation, e.g. 'invoice match accuracy'").max(200),
  score: z.number().finite().optional(),
  dataset: z.string().trim().max(500).default(""),
  evidenceUrl: z.url().max(2000).optional(),
});

export const measurementSchema = z
  .object({
    useCaseId: z.uuid(),
    month: monthSchema,
    hoursSaved: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.coerce.number().min(0).max(100_000).optional()),
    otherBenefit: z.string().trim().max(2000).default(""),
    method: z.string().trim().min(1, "Say how it was measured, e.g. 'time sheets, 6 reps'").max(2000),
  })
  .refine((v) => v.hoursSaved !== undefined || v.otherBenefit !== "", {
    message: "Give hours saved or describe the benefit",
    path: ["hoursSaved"],
  });
