/**
 * Runs an importer for one tool and month and writes the result into the
 * ledger, inside the caller's asTenant transaction:
 *
 * - every billing handle gets a billing_keys row (new ones start unmapped);
 * - the month's lines from this importer for this tool are replaced, so a
 *   re-import corrects instead of adding up;
 * - each line takes the agent or use case its billing key is mapped to;
 * - the run is recorded in import_runs, failed or not.
 */
import type { Sql, TenantContext } from "../db";
import { assertCanWrite } from "../ledger";
import { format4 } from "./decimal";
import { getImporter } from "./registry";
import type { FetchLike, ImportResult } from "./types";

export interface ImportSummary {
  lineCount: number;
  attributed: number;
  unmapped: { externalId: string; label: string }[];
  totals: { currency: string; amount: string }[];
  notes: string[];
}

export async function recordImport(
  sql: Sql,
  ctx: TenantContext,
  toolId: string,
  importerId: string,
  month: string,
  result: ImportResult,
): Promise<ImportSummary> {
  assertCanWrite(ctx);
  await sql.query("delete from logbog.cost_lines where tool_id = $1 and month = $2 and source = $3", [
    toolId,
    month,
    importerId,
  ]);
  let attributed = 0;
  const unmapped: ImportSummary["unmapped"] = [];
  const sums = new Map<string, bigint>();
  for (const line of result.lines) {
    const [key] = await sql.query<{ id: string; agent_id: string | null; use_case_id: string | null }>(
      `insert into logbog.billing_keys (tenant_id, tool_id, external_id, label) values ($1, $2, $3, $4)
       on conflict (tenant_id, tool_id, external_id)
         do update set label = case when logbog.billing_keys.label = '' then excluded.label else logbog.billing_keys.label end
       returning id, agent_id, use_case_id`,
      [ctx.tenantId, toolId, line.externalId, line.label],
    );
    if (key.agent_id || key.use_case_id) attributed += 1;
    else unmapped.push({ externalId: line.externalId, label: line.label });
    await sql.query(
      `insert into logbog.cost_lines (tenant_id, tool_id, billing_key_id, agent_id, use_case_id, month, amount, currency, source)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [ctx.tenantId, toolId, key.id, key.agent_id, key.use_case_id, month, format4(line.amount), line.currency, importerId],
    );
    sums.set(line.currency, (sums.get(line.currency) ?? 0n) + line.amount);
  }
  const p = result.provenance;
  await sql.query(
    `insert into logbog.import_runs
       (tenant_id, tool_id, importer, month, ran_by, line_count, notes, endpoint, records, response_sha256, fetched_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [ctx.tenantId, toolId, importerId, month, ctx.personId, result.lines.length, result.notes,
      p?.endpoint ?? "", p?.records ?? null, p?.sha256 ?? null, p?.fetchedAt ?? null],
  );
  return {
    lineCount: result.lines.length,
    attributed,
    unmapped,
    totals: [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([currency, v]) => ({ currency, amount: format4(v) })),
    notes: result.notes,
  };
}

export async function recordFailedImport(
  sql: Sql,
  ctx: TenantContext,
  toolId: string,
  importerId: string,
  month: string,
  error: string,
): Promise<void> {
  await sql.query(
    `insert into logbog.import_runs (tenant_id, tool_id, importer, month, ran_by, error) values ($1, $2, $3, $4, $5, $6)`,
    [ctx.tenantId, toolId, importerId, month, ctx.personId, error.slice(0, 1000)],
  );
}

/** Validates config, fetches, and returns the vendor's lines. No database access. */
export async function fetchImport(
  importerId: string,
  rawConfig: unknown,
  month: string,
  fetch: FetchLike,
  now: Date = new Date(),
): Promise<ImportResult> {
  const importer = getImporter(importerId);
  const config = importer.configSchema.parse(rawConfig);
  return importer.fetchMonth(config, month, fetch, now);
}
