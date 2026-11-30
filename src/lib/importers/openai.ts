/**
 * OpenAI: Costs API.
 * Spec: https://github.com/openai/openai-openapi (path /organization/costs).
 *
 * GET /v1/organization/costs with daily buckets (the only width), grouped by
 * API key and project, summed over the month. amount.value is a number in
 * currency units; amount.currency is lowercase ISO 4217.
 */
import { z } from "zod";

import { toFixed } from "./decimal";
import { getJson, mergeLines, monthBounds, type CostImporter, type ImportedLine } from "./types";

const configSchema = z.object({
  adminKey: z.string().min(1, "OpenAI Admin API key is required"),
  baseUrl: z.url().default("https://api.openai.com"),
});

const resultSchema = z.object({
  object: z.literal("organization.costs.result"),
  amount: z.object({ value: z.number(), currency: z.string() }),
  project_id: z.string().nullable().optional(),
  api_key_id: z.string().nullable().optional(),
});
const pageSchema = z.object({
  data: z.array(z.object({ start_time: z.number(), end_time: z.number(), results: z.array(resultSchema) })),
  has_more: z.boolean(),
  next_page: z.string().nullable(),
});

export const openaiImporter: CostImporter<z.infer<typeof configSchema>> = {
  id: "openai",
  label: "OpenAI API (Costs API)",
  vendor: "OpenAI",
  configSchema,
  async fetchMonth(config, month, fetch) {
    const { start, end } = monthBounds(month);
    const lines: ImportedLine[] = [];
    let page: string | null = null;
    do {
      const q = new URLSearchParams({
        start_time: String(start.getTime() / 1000),
        end_time: String(end.getTime() / 1000),
        bucket_width: "1d",
        limit: "31",
      });
      q.append("group_by", "api_key_id");
      q.append("group_by", "project_id");
      if (page) q.set("page", page);
      const body = pageSchema.parse(
        await getJson(fetch, `${config.baseUrl}/v1/organization/costs?${q}`, {
          authorization: `Bearer ${config.adminKey}`,
        }),
      );
      for (const bucket of body.data) {
        for (const r of bucket.results) {
          lines.push({
            externalId: r.api_key_id ? `key:${r.api_key_id}` : r.project_id ? `project:${r.project_id}` : "unattributed",
            label: r.api_key_id
              ? `API key ${r.api_key_id}${r.project_id ? ` in project ${r.project_id}` : ""}`
              : r.project_id
                ? `Project ${r.project_id} (no API key)`
                : "No API key or project",
            amount: toFixed(r.amount.value),
            currency: r.amount.currency.toUpperCase(),
          });
        }
      }
      page = body.has_more ? body.next_page : null;
    } while (page);
    return { lines: mergeLines(lines), notes: [] };
  },
};
