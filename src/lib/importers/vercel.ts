/**
 * Vercel: billing charges in FOCUS v1.3.
 * Docs: https://vercel.com/docs/rest-api/reference/endpoints/billing/list-focus-billing-charges
 *
 * GET /v1/billing/charges?teamId=…&from=…&to=… streams one JSON object per
 * line (JSONL), daily granularity, `to` exclusive. Each charge is summed by
 * project from its Tags (ProjectId, ProjectName); charges without a project
 * (the plan fee) go to the team. BilledCost is what is invoiced; credits come
 * as negative charges and are summed in. The schema says BilledCost is a
 * number while the sample shows a string, and Tags is an object while the
 * sample shows a string; both forms are accepted. Real answers (2026-10-31)
 * send tiny amounts in exponent form, e.g. 2.8568013839963546e-12.
 */
import { z } from "zod";

import { toFixed } from "./decimal";
import { mergeLines, monthBounds, sha256Hex, type CostImporter, type ImportedLine } from "./types";

const configSchema = z.object({
  token: z.string().min(1, "Vercel access token is required"),
  teamId: z.string().min(1, "Vercel team id (team_…) is required"),
  baseUrl: z.url().default("https://api.vercel.com"),
});

const chargeSchema = z.object({
  BilledCost: z.union([z.number(), z.string()]),
  BillingCurrency: z.string(),
  ChargeCategory: z.string(),
  Tags: z.union([z.record(z.string(), z.string()), z.string()]).nullable().optional(),
});

function tags(raw: z.infer<typeof chargeSchema>["Tags"]): Record<string, string> {
  if (!raw) return {};
  if (typeof raw !== "string") return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** A tag by name, ignoring case and separators: ProjectId, projectId, project_id. */
function tag(t: Record<string, string>, name: string): string | undefined {
  const want = name.toLowerCase();
  const key = Object.keys(t).find((k) => k.replace(/[^a-z]/gi, "").toLowerCase() === want);
  return key ? t[key] : undefined;
}

/**
 * BilledCost as a Fixed. Real responses carry tiny daily amounts as JSON
 * numbers in exponent form (2.8568013839963546e-12); decimal strings keep
 * their exact digits.
 */
function amountOf(v: number | string): ReturnType<typeof toFixed> {
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return toFixed(v);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`not an amount: ${JSON.stringify(v)}`);
  return toFixed(n);
}

export const vercelImporter: CostImporter<z.infer<typeof configSchema>> = {
  id: "vercel",
  label: "Vercel (FOCUS billing charges)",
  vendor: "Vercel",
  configSchema,
  async fetchMonth(config, month, fetch, now) {
    const { start, end } = monthBounds(month);
    const q = new URLSearchParams({ teamId: config.teamId, from: start.toISOString(), to: end.toISOString() });
    const res = await fetch(`${config.baseUrl}/v1/billing/charges?${q}`, {
      headers: { authorization: `Bearer ${config.token}` },
    });
    if (!res.ok) throw new Error(`api.vercel.com answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const lines: ImportedLine[] = [];
    let tax = false;
    const body = await res.text();
    let records = 0;
    for (const raw of body.split("\n")) {
      if (!raw.trim()) continue;
      records += 1;
      const c = chargeSchema.parse(JSON.parse(raw));
      if (c.ChargeCategory === "Tax") tax = true;
      const t = tags(c.Tags);
      const projectId = tag(t, "projectid");
      lines.push({
        externalId: projectId ? `project:${projectId}` : `team:${config.teamId}`,
        label: projectId ? `Project ${tag(t, "projectname") ?? projectId}` : "Team charges (plan, no project)",
        amount: amountOf(c.BilledCost),
        currency: c.BillingCurrency.toUpperCase(),
      });
    }
    const notes: string[] = [];
    if (now < end) notes.push("Month to date: Vercel adds charges daily until the month ends.");
    if (tax) notes.push("Includes tax charges.");
    const where = new URLSearchParams({ from: start.toISOString(), to: end.toISOString() });
    return {
      lines: mergeLines(lines),
      notes,
      provenance: {
        endpoint: `GET api.vercel.com/v1/billing/charges?${where}`,
        records,
        sha256: await sha256Hex([body]),
        fetchedAt: now.toISOString(),
      },
    };
  },
};
