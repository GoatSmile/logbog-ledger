/**
 * The ledger's reads and writes. Every function takes the Sql handle of an
 * asTenant transaction, so RLS has already scoped it to one tenant; nothing
 * here filters by tenant_id except to fill the column on insert.
 *
 * Every amount a page shows is in the tenant's reporting currency, converted
 * line by line at its month's rate by spendLines (src/lib/spend.ts), as on the
 * spend page. `billed` keeps what the vendors billed in their own currencies.
 */
import type { Sql, TenantContext } from "./db";
import type { CostForInput, IntakeInput, RegisterAgentInput, Stage } from "./schemas";
import { asBilled, inReportingCurrency, reportingCurrency, spendLines, type SpendLine } from "./spend";

/** The month's spend lines in the reporting currency, for the cost columns below. */
async function monthLines(sql: Sql, from: string, to: string = from): Promise<{ currency: string; lines: SpendLine[] }> {
  const currency = await reportingCurrency(sql);
  return { currency, lines: await spendLines(sql, from, to, currency) };
}

/**
 * The first number in a measurement's other benefit that counts answers or
 * questions, e.g. "2140 questions answered at customer sites" → 2140.
 */
export function answersIn(otherBenefit: string): number | null {
  const m = otherBenefit.match(/(\d[\d,.]*)\s+(?:questions?|answers?)\b/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export class ForbiddenError extends Error {}
export class NotFoundError extends Error {}

export function assertCanWrite(ctx: TenantContext): void {
  if (ctx.role === "viewer") throw new ForbiddenError("Viewers cannot change the ledger");
}

export interface Member {
  personId: string;
  displayName: string;
  email: string;
  role: TenantContext["role"];
}

export async function tenantName(sql: Sql): Promise<string> {
  const [row] = await sql.query<{ name: string }>("select name from logbog.tenants");
  return row?.name ?? "";
}

/** The tenant's standing notice, e.g. that its data is an illustration. */
export async function tenantNotice(sql: Sql): Promise<string> {
  const [row] = await sql.query<{ notice: string }>("select notice from logbog.tenants");
  return row?.notice ?? "";
}

export async function listMembers(sql: Sql): Promise<Member[]> {
  return sql.query<Member>(
    `select p.id as "personId", p.display_name as "displayName", p.email, m.role
       from logbog.members m join logbog.people p on p.id = m.person_id
      order by p.display_name`,
  );
}

export async function createUseCase(sql: Sql, ctx: TenantContext, input: IntakeInput): Promise<string> {
  assertCanWrite(ctx);
  const [row] = await sql.query<{ id: string }>(
    `insert into logbog.use_cases
       (tenant_id, title, process, owner_person_id, systems_touched, data_classes,
        claimed_hours_per_month, claimed_benefit_note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning id`,
    [
      ctx.tenantId,
      input.title,
      input.process,
      input.ownerPersonId,
      input.systemsTouched,
      input.dataClasses,
      input.claimedHoursPerMonth ?? null,
      input.claimedBenefitNote,
      ctx.personId,
    ],
  );
  return row.id;
}

export interface UseCaseRow {
  id: string;
  title: string;
  stage: Stage;
  owner: string;
  claimedHoursPerMonth: number | null;
  /** Hours saved in the latest measured month up to the month asked for; null if never measured in hours. */
  measuredHoursPerMonth: number | null;
  /** That month, YYYY-MM-01. */
  measuredMonth: string | null;
  /** The latest measurement up to the month, in hours or otherwise (e.g. questions answered). */
  latestMeasurement: { month: string; hours: number | null; otherBenefit: string } | null;
  agentCount: number;
  /** The month's cost in the reporting currency (lines without a rate follow in their own currency). */
  costs: Money[];
  /** What the vendors billed for it that month, per original currency. */
  billed: Money[];
}

export interface Money {
  currency: string;
  amount: number;
}

export interface AgentRow {
  id: string;
  name: string;
  description: string;
  useCaseId: string | null;
  useCase: string | null;
  tool: string | null;
  model: string;
  owner: string;
  status: string;
  source: string;
  connectors: string[];
  /** The month's cost in the reporting currency. */
  costs: Money[];
  billed: Money[];
}

/** Use cases with owner, agent count, latest measured month and the month's cost (own lines plus their agents'). */
export async function listUseCases(sql: Sql, month: string): Promise<UseCaseRow[]> {
  const rows = await sql.query<
    Omit<UseCaseRow, "costs" | "billed" | "claimedHoursPerMonth" | "measuredHoursPerMonth" | "measuredMonth"> & {
      claimedHoursPerMonth: string | null;
      measured: { month: string; hours: number } | null;
    }
  >(
    `select u.id, u.title, u.stage, p.display_name as owner,
            u.claimed_hours_per_month as "claimedHoursPerMonth",
            (select json_build_object('month', to_char(v.month, 'YYYY-MM-DD'), 'hours', v.hours_saved::float8)
               from logbog.value_measurements v
              where v.use_case_id = u.id and v.hours_saved is not null and v.month <= $1::date
              order by v.month desc limit 1) as measured,
            (select json_build_object('month', to_char(v.month, 'YYYY-MM-DD'), 'hours', v.hours_saved::float8,
                                      'otherBenefit', v.other_benefit)
               from logbog.value_measurements v
              where v.use_case_id = u.id and v.month <= $1::date
              order by v.month desc limit 1) as "latestMeasurement",
            (select count(*)::int from logbog.agents a where a.use_case_id = u.id) as "agentCount"
       from logbog.use_cases u join logbog.people p on p.id = u.owner_person_id
      order by u.created_at desc, u.title`,
    [month],
  );
  const { currency, lines } = await monthLines(sql, month);
  return rows.map(({ measured, ...r }) => {
    const own = lines.filter((l) => l.useCaseId === r.id);
    return {
      ...r,
      claimedHoursPerMonth: r.claimedHoursPerMonth === null ? null : Number(r.claimedHoursPerMonth),
      measuredHoursPerMonth: measured?.hours ?? null,
      measuredMonth: measured?.month ?? null,
      costs: inReportingCurrency(own, currency),
      billed: asBilled(own),
    };
  });
}

export async function listAgents(sql: Sql, month: string): Promise<AgentRow[]> {
  const rows = await sql.query<Omit<AgentRow, "costs" | "billed">>(
    `select a.id, a.name, a.description, a.use_case_id as "useCaseId", u.title as "useCase",
            t.name as tool, a.model, p.display_name as owner, a.status, a.source,
            coalesce((select array_agg(c.name order by c.name)
                        from logbog.agent_connectors ac join logbog.connectors c on c.id = ac.connector_id
                       where ac.agent_id = a.id), '{}') as connectors
       from logbog.agents a
       join logbog.people p on p.id = a.owner_person_id
       left join logbog.use_cases u on u.id = a.use_case_id
       left join logbog.tools t on t.id = a.tool_id
      order by a.name`,
  );
  const { currency, lines } = await monthLines(sql, month);
  return rows.map((r) => {
    const own = lines.filter((l) => l.agentId === r.id);
    return { ...r, costs: inReportingCurrency(own, currency), billed: asBilled(own) };
  });
}

/**
 * Registers an agent owned by the caller. Unknown tool and connector names are
 * created on the fly (tool kind "other"), so registering from a terminal never
 * stops on missing reference data; the owner tidies kinds later.
 */
export async function registerAgent(
  sql: Sql,
  ctx: TenantContext,
  input: RegisterAgentInput,
  source: "manual" | "mcp",
): Promise<string> {
  assertCanWrite(ctx);
  if (input.useCaseId) {
    const [uc] = await sql.query("select 1 from logbog.use_cases where id = $1", [input.useCaseId]);
    if (!uc) throw new NotFoundError(`No use case ${input.useCaseId}`);
  }
  const [exists] = await sql.query("select 1 from logbog.agents where name = $1", [input.name]);
  if (exists) throw new Error(`An agent named "${input.name}" is already registered`);

  let toolId: string | null = null;
  if (input.toolName) {
    const [tool] = await sql.query<{ id: string }>(
      `insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, '', $2, 'other')
       on conflict (tenant_id, name) do update set name = excluded.name
       returning id`,
      [ctx.tenantId, input.toolName],
    );
    toolId = tool.id;
  }

  const [agent] = await sql.query<{ id: string }>(
    `insert into logbog.agents
       (tenant_id, name, description, use_case_id, tool_id, model, owner_person_id, data_classes, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     returning id`,
    [
      ctx.tenantId,
      input.name,
      input.description,
      input.useCaseId ?? null,
      toolId,
      input.model,
      ctx.personId,
      input.dataClasses,
      source,
    ],
  );

  const connectorIds: string[] = [];
  for (const name of input.connectors) {
    const [c] = await sql.query<{ id: string }>(
      `insert into logbog.connectors (tenant_id, name, kind) values ($1, $2, 'other')
       on conflict (tenant_id, name) do update set name = excluded.name
       returning id`,
      [ctx.tenantId, name],
    );
    connectorIds.push(c.id);
    await sql.query(
      "insert into logbog.agent_connectors (tenant_id, agent_id, connector_id) values ($1, $2, $3)",
      [ctx.tenantId, agent.id, c.id],
    );
  }

  await sql.query(
    `insert into logbog.agent_versions (tenant_id, agent_id, model, connector_ids, changed_by)
     values ($1, $2, $3, $4, $5)`,
    [ctx.tenantId, agent.id, input.model, connectorIds, ctx.personId],
  );
  return agent.id;
}

export interface CostReport {
  subject: { kind: "agent" | "use_case"; id: string; name: string };
  month: string;
  /** In the reporting currency (lines whose month has no rate follow in their own currency). */
  totals: Money[];
  /** What the vendors billed, per original currency. */
  billed: Money[];
  /** Each line as billed, in its own currency. */
  lines: { tool: string; source: string; currency: string; amount: number; via: "agent" | "use_case" }[];
}

/**
 * One month's cost for an agent, or for a use case: lines attributed to the
 * use case itself plus lines of its agents. A line carries at most one of the
 * two (schema check), so nothing is counted twice. Totals are in the
 * reporting currency, converted as on the spend page.
 */
export async function costFor(sql: Sql, input: CostForInput): Promise<CostReport> {
  let subject: CostReport["subject"];
  if (input.useCaseId) {
    const [uc] = await sql.query<{ id: string; title: string }>("select id, title from logbog.use_cases where id = $1", [
      input.useCaseId,
    ]);
    if (!uc) throw new NotFoundError(`No use case ${input.useCaseId}`);
    subject = { kind: "use_case", id: uc.id, name: uc.title };
  } else {
    const [a] = await sql.query<{ id: string; name: string }>(
      "select id, name from logbog.agents where id = $1 or name = $2",
      [input.agentId ?? null, input.agentName ?? null],
    );
    if (!a) throw new NotFoundError(`No agent ${input.agentId ?? input.agentName}`);
    subject = { kind: "agent", id: a.id, name: a.name };
  }

  const lines = await sql.query<CostReport["lines"][number]>(
    `select t.name as tool, cl.source, cl.currency, cl.amount::float8 as amount,
            case when cl.agent_id is not null then 'agent' else 'use_case' end as via
       from logbog.cost_lines cl
       join logbog.tools t on t.id = cl.tool_id
       left join logbog.agents a on a.id = cl.agent_id
      where cl.month = $1
        and (case when $2 = 'agent' then cl.agent_id = $3
                  else cl.use_case_id = $3 or a.use_case_id = $3 end)
      order by t.name, cl.source`,
    [input.month, subject.kind, subject.id],
  );

  const month = `${input.month.slice(0, 7)}-01`;
  const { currency, lines: spend } = await monthLines(sql, month);
  const mine = spend.filter((l) => (subject.kind === "agent" ? l.agentId === subject.id : l.useCaseId === subject.id));
  return { subject, month: input.month.slice(0, 7), totals: inReportingCurrency(mine, currency), billed: asBilled(mine), lines };
}

/** First day of the current UTC month as YYYY-MM-01. */
export function currentMonth(now: Date = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export interface UseCaseDetail {
  id: string;
  title: string;
  process: string;
  stage: Stage;
  owner: string;
  ownerPersonId: string;
  createdBy: string;
  createdAt: string;
  systemsTouched: string[];
  dataClasses: string[];
  claimedHoursPerMonth: number | null;
  claimedBenefitNote: string;
}

export async function getUseCase(sql: Sql, id: string): Promise<UseCaseDetail | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await sql.query<Omit<UseCaseDetail, "claimedHoursPerMonth"> & { claimedHoursPerMonth: string | null }>(
    `select u.id, u.title, u.process, u.stage, o.display_name as owner, u.owner_person_id as "ownerPersonId",
            c.display_name as "createdBy", to_char(u.created_at at time zone 'UTC', 'YYYY-MM-DD') as "createdAt",
            u.systems_touched as "systemsTouched", u.data_classes as "dataClasses",
            u.claimed_hours_per_month as "claimedHoursPerMonth", u.claimed_benefit_note as "claimedBenefitNote"
       from logbog.use_cases u
       join logbog.people o on o.id = u.owner_person_id
       join logbog.people c on c.id = u.created_by
      where u.id = $1`,
    [id],
  );
  if (!row) return null;
  return { ...row, claimedHoursPerMonth: row.claimedHoursPerMonth === null ? null : Number(row.claimedHoursPerMonth) };
}

export interface CostPart {
  /** Cost center of the billing key, "" when not recorded. */
  costCenter: string;
  tool: string;
  /** Billing key label, or "" for a line without one. */
  billingKey: string;
  /** Billed through one of the use case's agents (its running deployment) rather than straight to the use case. */
  viaAgent: boolean;
  costs: Money[];
}

export interface MonthCost {
  month: string;
  /** In the reporting currency. */
  costs: Money[];
  /** What the vendors billed, per original currency. */
  billed: Money[];
  /** The part billed through the use case's agents, in the reporting currency. */
  viaAgents: Money[];
  /** The month's cost per billing key, largest first. */
  parts: CostPart[];
}

/**
 * A use case's cost per month (own lines plus its agents'), oldest first, for
 * the `months` months ending at `until`. Months without cost are included
 * with empty lists so the history has no gaps.
 */
export async function useCaseCostHistory(sql: Sql, useCaseId: string, until: string, months: number): Promise<MonthCost[]> {
  const series = (
    await sql.query<{ month: string }>(
      `select to_char(m.month, 'YYYY-MM-DD') as month
         from generate_series($1::date - make_interval(months => $2 - 1), $1::date, interval '1 month') as m(month)
        order by m.month`,
      [until, months],
    )
  ).map((r) => r.month);
  const { currency, lines } = await monthLines(sql, series[0], series[series.length - 1]);
  const mine = lines.filter((l) => l.useCaseId === useCaseId);
  return series.map((month) => {
    const ls = mine.filter((l) => l.month === month);
    return {
      month,
      costs: inReportingCurrency(ls, currency),
      billed: asBilled(ls),
      viaAgents: inReportingCurrency(
        ls.filter((l) => l.agentId !== null),
        currency,
      ),
      parts: costParts(ls, currency),
    };
  });
}

/** One use case's lines per billing key (and whether billed through an agent), largest first. */
export function costParts(lines: SpendLine[], currency: string): CostPart[] {
  const byKey = new Map<string, SpendLine[]>();
  for (const l of lines) {
    const k = `${l.billingKeyId ?? `tool:${l.toolId}`}|${l.agentId !== null}`;
    (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(l);
  }
  return [...byKey.values()]
    .map((g) => ({
      costCenter: g[0].costCenter,
      tool: g[0].tool,
      billingKey: g[0].billingKey,
      viaAgent: g[0].agentId !== null,
      costs: inReportingCurrency(g, currency),
    }))
    .sort((a, b) => (b.costs[0]?.amount ?? 0) - (a.costs[0]?.amount ?? 0));
}

/**
 * One line on what "per answer" counts, when a use case has both running cost
 * (billed through its agents, e.g. a production deployment) and other cost
 * (billed straight to it, e.g. staging). Null when there is nothing to explain.
 */
export function perAnswerNote(parts: CostPart[]): string | null {
  const running = parts.filter((p) => p.viaAgent);
  const other = parts.filter((p) => !p.viaAgent);
  if (running.length === 0 || other.length === 0) return null;
  const name = (p: CostPart) => p.billingKey || p.tool;
  const centers = (ps: CostPart[]) => [...new Set(ps.map((p) => p.costCenter).filter(Boolean))];
  const runCc = centers(running);
  const otherCc = centers(other);
  const tools = [...new Set(parts.map((p) => p.tool))];
  return (
    `Per answer counts only what serves the answers: ${running.map(name).join(", ")}` +
    `${runCc.length ? ` (paid by ${runCc.join(", ")})` : ""}. ` +
    `${other.map(name).join(", ")} ${other.length === 1 ? "is" : "are"} development` +
    `${otherCc.length ? `, paid by ${otherCc.join(", ")}` : ""}` +
    (runCc.length === 1 && tools.length === 1 ? `, which is why ${runCc[0]} shows less than the ${tools[0]} total.` : ".")
  );
}

export interface BillingKeyRow {
  id: string;
  tool: string;
  externalId: string;
  label: string;
  agentId: string | null;
  agent: string | null;
  useCaseId: string | null;
  useCase: string | null;
  costCenter: string;
  /** The month's cost in the reporting currency. */
  costs: Money[];
  /** What the vendor billed through the key that month, in its own currency. */
  billed: Money[];
}

/** Billing handles with their mapping and the month's cost; unmapped first. */
export async function listBillingKeys(sql: Sql, month: string): Promise<BillingKeyRow[]> {
  const rows = await sql.query<Omit<BillingKeyRow, "costs" | "billed">>(
    `select bk.id, t.name as tool, bk.external_id as "externalId", bk.label,
            bk.agent_id as "agentId", a.name as agent, bk.use_case_id as "useCaseId", u.title as "useCase",
            bk.cost_center as "costCenter"
       from logbog.billing_keys bk
       join logbog.tools t on t.id = bk.tool_id
       left join logbog.agents a on a.id = bk.agent_id
       left join logbog.use_cases u on u.id = bk.use_case_id
      order by (bk.agent_id is null and bk.use_case_id is null) desc, t.name, bk.external_id`,
  );
  const { currency, lines } = await monthLines(sql, month);
  return rows.map((r) => {
    const own = lines.filter((l) => l.billingKeyId === r.id);
    return { ...r, costs: inReportingCurrency(own, currency), billed: asBilled(own) };
  });
}

/**
 * The month's spend that pays for no use case (neither mapped to one nor
 * billed to an agent of one), in the reporting currency. The same rule as the
 * alerts and the spend page's "Not attributed" row.
 */
export async function unattributedSpend(sql: Sql, month: string): Promise<Money[]> {
  const { currency, lines } = await monthLines(sql, month);
  return inReportingCurrency(
    lines.filter((l) => l.useCaseId === null),
    currency,
  );
}

export type MappingTarget = { kind: "agent"; id: string } | { kind: "use_case"; id: string } | { kind: "none" };

/** "agent:<uuid>", "use_case:<uuid>" or "" → MappingTarget. */
export function parseMappingTarget(value: string): MappingTarget {
  const m = value.match(/^(agent|use_case):([0-9a-f-]{36})$/i);
  if (m) return { kind: m[1] as "agent" | "use_case", id: m[2] };
  if (value === "") return { kind: "none" };
  throw new Error(`not a mapping target: ${value}`);
}

/**
 * Points a billing key at an agent, a use case or nothing, and re-attributes
 * every cost line already imported through it, in all months, so history
 * follows the mapping. Returns how many lines moved.
 */
export async function mapBillingKey(sql: Sql, ctx: TenantContext, keyId: string, target: MappingTarget): Promise<number> {
  assertCanWrite(ctx);
  const agentId = target.kind === "agent" ? target.id : null;
  const useCaseId = target.kind === "use_case" ? target.id : null;
  const updated = await sql.query("update logbog.billing_keys set agent_id = $2, use_case_id = $3 where id = $1 returning id", [
    keyId,
    agentId,
    useCaseId,
  ]);
  if (updated.length === 0) throw new NotFoundError(`No billing key ${keyId}`);
  const moved = await sql.query(
    "update logbog.cost_lines set agent_id = $2, use_case_id = $3 where billing_key_id = $1 returning id",
    [keyId, agentId, useCaseId],
  );
  return moved.length;
}

export interface EvaluationRow {
  id: string;
  agent: string;
  name: string;
  score: number | null;
  dataset: string;
  evidenceUrl: string | null;
  runAt: string;
}

/** Records an evaluation result for an agent, found by name. */
export async function recordEvaluation(
  sql: Sql,
  ctx: TenantContext,
  input: { agentName: string; name: string; score?: number; dataset: string; evidenceUrl?: string },
): Promise<string> {
  assertCanWrite(ctx);
  const [agent] = await sql.query<{ id: string }>("select id from logbog.agents where name = $1", [input.agentName]);
  if (!agent) throw new NotFoundError(`No agent ${input.agentName}`);
  const [row] = await sql.query<{ id: string }>(
    `insert into logbog.evaluations (tenant_id, agent_id, name, score, dataset, evidence_url)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [ctx.tenantId, agent.id, input.name, input.score ?? null, input.dataset, input.evidenceUrl ?? null],
  );
  return row.id;
}

export async function listEvaluations(sql: Sql, useCaseId: string): Promise<EvaluationRow[]> {
  return sql.query<EvaluationRow>(
    `select e.id, a.name as agent, e.name, e.score::float8 as score, e.dataset, e.evidence_url as "evidenceUrl",
            to_char(e.run_at at time zone 'UTC', 'YYYY-MM-DD') as "runAt"
       from logbog.evaluations e join logbog.agents a on a.id = e.agent_id
      where a.use_case_id = $1
      order by e.run_at desc
      limit 20`,
    [useCaseId],
  );
}

export interface MeasurementInput {
  useCaseId: string;
  month: string;
  hoursSaved?: number;
  otherBenefit: string;
  method: string;
}

/** Records (or corrects) the benefit measured for one use case and month. */
export async function recordMeasurement(sql: Sql, ctx: TenantContext, input: MeasurementInput): Promise<void> {
  assertCanWrite(ctx);
  const [uc] = await sql.query("select 1 from logbog.use_cases where id = $1", [input.useCaseId]);
  if (!uc) throw new NotFoundError(`No use case ${input.useCaseId}`);
  await sql.query(
    `insert into logbog.value_measurements (tenant_id, use_case_id, month, hours_saved, other_benefit, method, recorded_by)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (use_case_id, month) do update
       set hours_saved = excluded.hours_saved, other_benefit = excluded.other_benefit, method = excluded.method,
           recorded_by = excluded.recorded_by, recorded_at = now()`,
    [ctx.tenantId, input.useCaseId, input.month, input.hoursSaved ?? null, input.otherBenefit, input.method, ctx.personId],
  );
}

export interface ValueMonth extends MonthCost {
  hoursSaved: number | null;
  otherBenefit: string;
  method: string;
  recordedBy: string | null;
  /** Cost divided by hours saved, in the reporting currency; empty when either is missing. */
  costPerHour: Money[];
  /** Questions answered, read from the other benefit ("2140 questions answered…"); null when it names none. */
  answers: number | null;
  /** The running cost (billed through the use case's agents) divided by answers; empty when either is missing. */
  costPerAnswer: Money[];
}

export interface ValueSummary {
  claimedHoursPerMonth: number | null;
  /**
   * Hours saved in the latest month measured in hours, up to `until`; null if
   * none. One definition everywhere: inventory, report, alerts and insights
   * all use the latest measured month, never an average.
   */
  measuredHoursPerMonth: number | null;
  /** The month of measuredHoursPerMonth, YYYY-MM-01. */
  measuredMonth: string | null;
  measuredMonths: number;
  /** measured (latest month) / claimed, e.g. 0.82; null without both. */
  realisation: number | null;
  /** The latest month with any measurement up to `until`, hours or other benefit. */
  latest: ValueMonth | null;
  months: ValueMonth[];
}

const per = (costs: Money[], n: number | null): Money[] =>
  n ? costs.map((c) => ({ currency: c.currency, amount: Math.round((c.amount / n) * 100) / 100 })) : [];

/** Claimed against measured benefit, with cost, for the `months` months ending at `until`. */
export async function valueSummary(sql: Sql, useCaseId: string, until: string, months: number): Promise<ValueSummary> {
  const history = await useCaseCostHistory(sql, useCaseId, until, months);
  const rows = await sql.query<{ month: string; hoursSaved: number | null; otherBenefit: string; method: string; recordedBy: string }>(
    `select to_char(v.month, 'YYYY-MM-DD') as month, v.hours_saved::float8 as "hoursSaved", v.other_benefit as "otherBenefit",
            v.method, p.display_name as "recordedBy"
       from logbog.value_measurements v join logbog.people p on p.id = v.recorded_by
      where v.use_case_id = $1 and v.month <= $2::date
      order by v.month`,
    [useCaseId, until],
  );
  const [claim] = await sql.query<{ claimed: number | null }>(
    "select claimed_hours_per_month::float8 as claimed from logbog.use_cases where id = $1",
    [useCaseId],
  );
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const lastInHours = [...rows].reverse().find((r) => r.hoursSaved !== null) ?? null;
  const measuredHours = lastInHours?.hoursSaved ?? null;
  const claimed = claim?.claimed ?? null;
  const valueMonth = (h: MonthCost): ValueMonth => {
    const m = byMonth.get(h.month);
    const hours = m?.hoursSaved ?? null;
    const answers = m ? answersIn(m.otherBenefit) : null;
    return {
      ...h,
      hoursSaved: hours,
      otherBenefit: m?.otherBenefit ?? "",
      method: m?.method ?? "",
      recordedBy: m?.recordedBy ?? null,
      costPerHour: per(h.costs, hours),
      answers,
      costPerAnswer: per(h.viaAgents, answers),
    };
  };
  const monthsOut = history.map(valueMonth);
  const latestRow = rows[rows.length - 1];
  const latest = latestRow
    ? (monthsOut.find((m) => m.month === latestRow.month) ??
      valueMonth((await useCaseCostHistory(sql, useCaseId, latestRow.month, 1))[0]))
    : null;
  return {
    claimedHoursPerMonth: claimed,
    measuredHoursPerMonth: measuredHours,
    measuredMonth: lastInHours?.month ?? null,
    measuredMonths: rows.length,
    realisation: claimed && measuredHours !== null ? Math.round((measuredHours / claimed) * 100) / 100 : null,
    latest,
    months: monthsOut,
  };
}
