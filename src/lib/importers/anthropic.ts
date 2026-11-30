/**
 * Anthropic: Usage and Cost Analytics API, cost endpoint (beta).
 * https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api
 *
 * GET /v1/organizations/analytics/cost, whole-month totals grouped by API key
 * and workspace. Amounts are decimal strings in cents with six decimals
 * ("41280.000000" is USD 412.80). Values can be revised until about 7 days
 * after the month ends, so a recent month is reported as provisional.
 */
import { z } from "zod";

import { centsToUnits, toFixed } from "./decimal";
import { mergeLines, monthBounds, sha256Hex, type CostImporter, type ImportedLine } from "./types";

const configSchema = z.object({
  adminKey: z.string().min(1, "Anthropic Admin API key is required"),
  baseUrl: z.url().default("https://api.anthropic.com"),
});

const rowSchema = z.object({
  group: z.object({
    api_key_id: z.string().nullable().optional(),
    workspace_id: z.string().nullable().optional(),
  }),
  cost: z.object({ amount: z.string(), currency: z.string() }),
});
const pageSchema = z.object({
  data: z.array(rowSchema),
  has_more: z.boolean(),
  next_page: z.string().nullable(),
  data_refreshed_at: z.string().nullable().optional(),
});

export const anthropicImporter: CostImporter<z.infer<typeof configSchema>> = {
  id: "anthropic",
  label: "Anthropic API (Usage and Cost Analytics API)",
  vendor: "Anthropic",
  configSchema,
  async fetchMonth(config, month, fetch, now) {
    const { start, end } = monthBounds(month);
    const lines: ImportedLine[] = [];
    const bodies: string[] = [];
    let records = 0;
    let refreshedAt: string | null | undefined;
    let page: string | null = null;
    const query = () => {
      const q = new URLSearchParams({ starting_at: start.toISOString(), ending_at: end.toISOString(), limit: "1000" });
      q.append("group_by[]", "api_key_id");
      q.append("group_by[]", "workspace_id");
      return q;
    };
    do {
      const q = query();
      if (page) q.set("page", page);
      const res = await fetch(`${config.baseUrl}/v1/organizations/analytics/cost?${q}`, {
        headers: {
          "x-api-key": config.adminKey,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "analytics-usage-cost-2026-08-24",
          "user-agent": "Logbog/0.1",
        },
      });
      if (!res.ok) throw new Error(`api.anthropic.com answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const raw = await res.text();
      bodies.push(raw);
      const body = pageSchema.parse(JSON.parse(raw));
      records += body.data.length;
      refreshedAt = body.data_refreshed_at;
      for (const row of body.data) {
        const { api_key_id: key, workspace_id: ws } = row.group;
        lines.push({
          externalId: key ? `key:${key}` : ws ? `workspace:${ws}` : "workspace:default",
          label: key ? `API key ${key}` : ws ? `Workspace ${ws} (no API key, e.g. Console)` : "Default workspace (no API key)",
          amount: centsToUnits(toFixed(row.cost.amount)),
          currency: row.cost.currency.toUpperCase(),
        });
      }
      page = body.has_more ? body.next_page : null;
    } while (page);

    const notes: string[] = [];
    const settled = new Date(end);
    settled.setUTCDate(settled.getUTCDate() + 7);
    if (now < settled) notes.push("Provisional: Anthropic may revise this month's cost until about 7 days after it ends.");
    if (refreshedAt === null) notes.push("Anthropic reported no data for this month yet.");
    else if (refreshedAt && new Date(refreshedAt) < end) notes.push(`Data refreshed at ${refreshedAt}; later usage is missing.`);
    notes.push("Priority Tier commitment fees are billed separately and are not included.");
    return {
      lines: mergeLines(lines),
      notes,
      provenance: {
        endpoint: `GET api.anthropic.com/v1/organizations/analytics/cost?${query()}`,
        records,
        sha256: await sha256Hex(bodies),
        fetchedAt: now.toISOString(),
      },
    };
  },
};
