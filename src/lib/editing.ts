/**
 * The edits a company makes in the app instead of on the command line: who
 * pays for a billing key, invoice amounts typed in by hand, and monthly
 * budgets. Every function runs as the signed-in member (RLS) and refuses
 * viewers.
 */
import { z } from "zod";

import type { Sql, TenantContext } from "./db";
import { assertCanWrite, mapBillingKey, NotFoundError } from "./ledger";
import { monthSchema } from "./schemas";
import { KINDS } from "./spend";

const currency = z
  .string()
  .trim()
  .regex(/^[A-Za-z]{3}$/, "Currency as a three-letter code, e.g. DKK")
  .transform((c) => c.toUpperCase());

// Who pays -------------------------------------------------------------------

export async function setCostCenter(sql: Sql, ctx: TenantContext, keyId: string, costCenter: string): Promise<void> {
  assertCanWrite(ctx);
  const value = costCenter.trim().slice(0, 100);
  const rows = await sql.query("update logbog.billing_keys set cost_center = $2 where id = $1 returning id", [keyId, value]);
  if (rows.length === 0) throw new NotFoundError(`No billing key ${keyId}`);
}

/** Cost centers already in use, for suggestions. */
export async function costCenterNames(sql: Sql): Promise<string[]> {
  const rows = await sql.query<{ name: string }>(
    "select distinct cost_center as name from logbog.billing_keys where cost_center <> '' order by 1",
  );
  return rows.map((r) => r.name);
}

// Invoice lines entered by hand ------------------------------------------------

export const invoiceSchema = z.object({
  service: z.string().trim().min(1, "Name the service, e.g. ChatGPT Plus").max(200),
  vendor: z.string().trim().max(200).default(""),
  kind: z.enum(KINDS).default("other"),
  month: monthSchema,
  amount: z.coerce.number().refine((n) => Number.isFinite(n) && n !== 0, "Enter the invoice amount"),
  currency,
  label: z.string().trim().max(200).default(""),
  costCenter: z.string().trim().max(100).default(""),
  useCaseId: z.preprocess((v) => (v === "" ? undefined : v), z.uuid().optional()),
});
export type InvoiceInput = z.infer<typeof invoiceSchema>;

/**
 * Adds one invoice amount. Additive (a second invoice for the same service
 * and month adds up), marked source "manual" so the Sources page shows it as
 * entered from an invoice, and recorded as an import run.
 */
export async function addInvoiceLine(sql: Sql, ctx: TenantContext, input: InvoiceInput): Promise<string> {
  assertCanWrite(ctx);
  const [existing] = await sql.query<{ id: string }>("select id from logbog.tools where name = $1", [input.service]);
  const toolId =
    existing?.id ??
    (
      await sql.query<{ id: string }>(
        "insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, $2, $3, $4) returning id",
        [ctx.tenantId, input.vendor, input.service, input.kind],
      )
    )[0].id;
  const label = input.label || input.service;
  const externalId = `invoice:${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "line"}`;
  const [key] = await sql.query<{ id: string; agent_id: string | null; use_case_id: string | null }>(
    `insert into logbog.billing_keys (tenant_id, tool_id, external_id, label, cost_center) values ($1, $2, $3, $4, $5)
     on conflict (tenant_id, tool_id, external_id)
       do update set cost_center = case when excluded.cost_center <> '' then excluded.cost_center else logbog.billing_keys.cost_center end
     returning id, agent_id, use_case_id`,
    [ctx.tenantId, toolId, externalId, label, input.costCenter],
  );
  let agentId = key.agent_id;
  let useCaseId = key.use_case_id;
  if (input.useCaseId) {
    await mapBillingKey(sql, ctx, key.id, { kind: "use_case", id: input.useCaseId });
    agentId = null;
    useCaseId = input.useCaseId;
  }
  const [line] = await sql.query<{ id: string }>(
    `insert into logbog.cost_lines (tenant_id, tool_id, billing_key_id, agent_id, use_case_id, month, amount, currency, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'manual') returning id`,
    [ctx.tenantId, toolId, key.id, agentId, useCaseId, input.month, input.amount, input.currency],
  );
  await sql.query(
    `insert into logbog.import_runs (tenant_id, tool_id, importer, month, ran_by, line_count, notes)
     values ($1, $2, 'manual', $3, $4, 1, $5)`,
    [ctx.tenantId, toolId, input.month, ctx.personId, ["Entered by hand from an invoice"]],
  );
  return line.id;
}

// Budgets ----------------------------------------------------------------------

export const budgetSchema = z
  .object({
    scope: z.enum(["tenant", "cost_center", "use_case", "tool"]),
    scopeRef: z.string().trim().max(200).default(""),
    amount: z.coerce.number().positive("A monthly limit above zero"),
    currency,
    warnAtPct: z.coerce.number().int().min(1).max(100).default(80),
  })
  .refine((b) => (b.scope === "tenant") === (b.scopeRef === ""), {
    message: "Pick what the budget covers",
    path: ["scopeRef"],
  });
export type BudgetInput = z.infer<typeof budgetSchema>;

/** Sets the monthly budget for a scope, replacing an existing one for the same scope. */
export async function saveBudget(sql: Sql, ctx: TenantContext, b: BudgetInput): Promise<string> {
  assertCanWrite(ctx);
  const [row] = await sql.query<{ id: string }>(
    `insert into logbog.budgets (tenant_id, scope, scope_ref, monthly_amount, currency, warn_at_pct, owner_person_id)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (tenant_id, scope, scope_ref)
       do update set monthly_amount = excluded.monthly_amount, currency = excluded.currency,
                     warn_at_pct = excluded.warn_at_pct, owner_person_id = excluded.owner_person_id
     returning id`,
    [ctx.tenantId, b.scope, b.scope === "tenant" ? null : b.scopeRef, b.amount, b.currency, b.warnAtPct, ctx.personId],
  );
  return row.id;
}

export async function deleteBudget(sql: Sql, ctx: TenantContext, id: string): Promise<void> {
  assertCanWrite(ctx);
  const rows = await sql.query("delete from logbog.budgets where id = $1 returning id", [id]);
  if (rows.length === 0) throw new NotFoundError(`No budget ${id}`);
}

/** What a budget can cover, for the form: cost centers, use cases and services. */
export async function budgetTargets(sql: Sql): Promise<{ costCenters: string[]; useCases: { id: string; title: string }[]; tools: { id: string; name: string }[] }> {
  return {
    costCenters: await costCenterNames(sql),
    useCases: await sql.query<{ id: string; title: string }>("select id, title from logbog.use_cases where stage <> 'retired' order by title"),
    tools: await sql.query<{ id: string; name: string }>("select id, name from logbog.tools order by name"),
  };
}
