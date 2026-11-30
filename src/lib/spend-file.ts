/**
 * Loads several months of spend for several services from one CSV: the way
 * in for subscriptions and vendors without a cost API (a ChatGPT plan, a
 * voice service's invoices). One row per service, billing handle and month:
 *
 *   month,vendor,service,kind,billing_id,label,amount,currency,use_case,cost_center
 *   2026-10,OpenAI,ChatGPT Plus,assistant,plan:plus,ChatGPT Plus plan,20.00,USD,,Household
 *
 * Each (service, month) is recorded as one CSV import run, so loading the file
 * again replaces those months instead of adding to them. `use_case` is
 * optional: when given, the billing handle is mapped to that use case
 * (created at intake if it does not exist yet). `cost_center` is optional
 * too: who carries the cost (the company, a client, a household).
 */
import type { Sql, TenantContext } from "./db";
import { toFixed } from "./importers/decimal";
import { toCsv } from "./report";
import { parseCsv } from "./importers/m365copilot";
import { recordImport } from "./importers/run";
import { mergeLines, type ImportedLine } from "./importers/types";
import { assertCanWrite, mapBillingKey } from "./ledger";
import { KINDS, type Kind } from "./spend";

const COLUMNS = ["month", "vendor", "service", "kind", "billing_id", "label", "amount", "currency"] as const;

interface Row {
  month: string;
  vendor: string;
  service: string;
  kind: Kind;
  line: ImportedLine;
  useCase: string;
  costCenter: string;
  /** Where the line came from: "csv" for typed-in amounts, else an importer id. */
  source: string;
}

/** An import's provenance carried along with an exported spend file. */
export interface RunRecord {
  service: string;
  month: string; // YYYY-MM
  source: string;
  endpoint: string;
  records: number | null;
  sha256: string | null;
  fetchedAt: string | null;
  notes: string[];
}

export function parseSpendFile(text: string): Row[] {
  const [header, ...rows] = parseCsv(text.replace(/^﻿/, "")).filter((r) => r.some((c) => c.trim() !== ""));
  const cols = (header ?? []).map((h) => h.trim().toLowerCase());
  const idx = Object.fromEntries(
    COLUMNS.map((c) => {
      const i = cols.indexOf(c);
      if (i < 0) throw new Error(`spend file needs a column "${c}" (columns: ${COLUMNS.join(", ")}, use_case)`);
      return [c, i];
    }),
  ) as Record<(typeof COLUMNS)[number], number>;
  const ucCol = cols.indexOf("use_case");
  const ccCol = cols.indexOf("cost_center");
  const srcCol = cols.indexOf("source");
  return rows.map((r, n) => {
    const at = (c: (typeof COLUMNS)[number]) => (r[idx[c]] ?? "").trim();
    const where = `row ${n + 2}`;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(at("month"))) throw new Error(`${where}: month as YYYY-MM`);
    if (!KINDS.includes(at("kind") as Kind)) throw new Error(`${where}: kind is one of ${KINDS.join(", ")}`);
    if (!at("service") || !at("billing_id")) throw new Error(`${where}: service and billing_id are required`);
    const currency = at("currency").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error(`${where}: currency must be a three-letter code`);
    return {
      month: `${at("month")}-01`,
      vendor: at("vendor"),
      service: at("service"),
      kind: at("kind") as Kind,
      line: { externalId: at("billing_id"), label: at("label"), amount: toFixed(at("amount")), currency },
      useCase: ucCol >= 0 ? (r[ucCol] ?? "").trim() : "",
      costCenter: ccCol >= 0 ? (r[ccCol] ?? "").trim().slice(0, 100) : "",
      source: (srcCol >= 0 ? (r[srcCol] ?? "").trim() : "") || "csv",
    };
  });
}

/**
 * The tenant with this name and its owner, created if missing; the tenant's
 * reporting currency is set. Owner role (asSystem) only: it creates tenants.
 */
export async function ensureTenantOwner(
  sql: Sql,
  o: { tenant: string; ownerEmail: string; ownerName: string; currency: string },
): Promise<TenantContext> {
  const [person] = await sql.query<{ id: string }>(
    `insert into logbog.people (email, display_name) values ($1, $2)
     on conflict (email) do update set display_name = excluded.display_name returning id`,
    [o.ownerEmail.toLowerCase(), o.ownerName],
  );
  let [tenant] = await sql.query<{ id: string }>("select id from logbog.tenants where name = $1", [o.tenant]);
  if (!tenant) [tenant] = await sql.query<{ id: string }>("insert into logbog.tenants (name) values ($1) returning id", [o.tenant]);
  await sql.query(
    `insert into logbog.members (tenant_id, person_id, role) values ($1, $2, 'owner')
     on conflict (tenant_id, person_id) do update set role = 'owner'`,
    [tenant.id, person.id],
  );
  await sql.query("update logbog.tenants set reporting_currency = $2 where id = $1", [tenant.id, o.currency.toUpperCase()]);
  return { tenantId: tenant.id, personId: person.id, role: "owner" };
}

/** The use case with this title, created at intake (owned by the caller) if there is none. */
export async function ensureUseCase(sql: Sql, ctx: TenantContext, title: string): Promise<string> {
  assertCanWrite(ctx);
  const [found] = await sql.query<{ id: string }>("select id from logbog.use_cases where title = $1", [title]);
  if (found) return found.id;
  const [created] = await sql.query<{ id: string }>(
    `insert into logbog.use_cases (tenant_id, title, owner_person_id, created_by) values ($1, $2, $3, $3) returning id`,
    [ctx.tenantId, title, ctx.personId],
  );
  return created.id;
}

export async function loadSpendFile(
  sql: Sql,
  ctx: TenantContext,
  text: string,
  runs: RunRecord[] = [],
): Promise<{ runs: number; lines: number }> {
  assertCanWrite(ctx);
  const rows = parseSpendFile(text);
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = `${r.service}\u0000${r.month}\u0000${r.source}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }

  const toolIds = new Map<string, string>();
  for (const r of rows) {
    if (toolIds.has(r.service)) continue;
    const [tool] = await sql.query<{ id: string }>(
      `insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, $2, $3, $4)
       on conflict (tenant_id, name) do update set vendor = excluded.vendor, kind = excluded.kind returning id`,
      [ctx.tenantId, r.vendor, r.service, r.kind],
    );
    toolIds.set(r.service, tool.id);
  }

  // Set up billing handles before importing, so the lines take their use case
  // and cost center.
  const useCaseIds = new Map<string, string>();
  for (const r of rows.filter((x) => x.useCase || x.costCenter)) {
    const [key] = await sql.query<{ id: string }>(
      `insert into logbog.billing_keys (tenant_id, tool_id, external_id, label, cost_center) values ($1, $2, $3, $4, $5)
       on conflict (tenant_id, tool_id, external_id)
         do update set label = excluded.label, cost_center = excluded.cost_center returning id`,
      [ctx.tenantId, toolIds.get(r.service), r.line.externalId, r.line.label, r.costCenter],
    );
    if (!r.useCase) continue;
    const ucId = useCaseIds.get(r.useCase) ?? (await ensureUseCase(sql, ctx, r.useCase));
    useCaseIds.set(r.useCase, ucId);
    await mapBillingKey(sql, ctx, key.id, { kind: "use_case", id: ucId });
  }

  let lines = 0;
  for (const group of groups.values()) {
    const { service, month, source } = group[0];
    const run = runs.find((x) => x.service === service && `${x.month}-01` === month && x.source === source);
    const result = {
      lines: mergeLines(group.map((g) => g.line)),
      notes: run ? run.notes : ["Loaded from a spend file"],
      provenance:
        run && run.sha256 && run.fetchedAt
          ? { endpoint: run.endpoint, records: run.records ?? 0, sha256: run.sha256, fetchedAt: run.fetchedAt }
          : undefined,
    };
    lines += (await recordImport(sql, ctx, toolIds.get(service)!, source, month, result)).lineCount;
  }
  return { runs: groups.size, lines };
}

/**
 * The tenant's whole cost ledger as a spend file: every line, whatever its
 * source, with its use case and cost center. Loading it into another
 * database reproduces the spend views (used to seed the demo).
 */
export async function exportSpendFile(sql: Sql): Promise<string> {
  const rows = await sql.query<Record<string, string>>(
    `select to_char(cl.month, 'YYYY-MM') as month, t.vendor, t.name as service, t.kind,
            coalesce(bk.external_id, 'line:' || cl.id) as billing_id, coalesce(bk.label, '') as label,
            cl.amount::text as amount, cl.currency, coalesce(u.title, ua.title, '') as use_case,
            coalesce(bk.cost_center, '') as cost_center, cl.source
       from logbog.cost_lines cl
       join logbog.tools t on t.id = cl.tool_id
       left join logbog.billing_keys bk on bk.id = cl.billing_key_id
       left join logbog.use_cases u on u.id = cl.use_case_id
       left join logbog.agents a on a.id = cl.agent_id
       left join logbog.use_cases ua on ua.id = a.use_case_id
      order by cl.month, t.name, billing_id`,
  );
  const header = [...COLUMNS, "use_case", "cost_center", "source"];
  return toCsv(header, rows.map((r) => header.map((h) => r[h])));
}

/** The latest successful vendor-API import per service and month, with its provenance. */
export async function exportImportRuns(sql: Sql): Promise<RunRecord[]> {
  return sql.query<RunRecord>(
    `select distinct on (r.tool_id, r.month, r.importer)
            t.name as service, to_char(r.month, 'YYYY-MM') as month, r.importer as source, r.endpoint,
            r.records, r.response_sha256 as sha256,
            to_char(r.fetched_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "fetchedAt", r.notes
       from logbog.import_runs r join logbog.tools t on t.id = r.tool_id
      where r.error is null and r.importer not in ('csv', 'sample', 'manual')
      order by r.tool_id, r.month, r.importer, r.ran_at desc`,
  );
}
