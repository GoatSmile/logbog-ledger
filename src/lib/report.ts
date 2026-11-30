/**
 * The monthly steering report: what runs, what it costs, what it proved, and
 * what was decided, for one tenant and month. Also its CSV exports for
 * Finance, Quality or an auditor.
 *
 * Amounts are in the tenant's reporting currency, converted line by line at
 * the month's rate by spendLines (src/lib/spend.ts), as on every other page.
 */
import type { Sql } from "./db";
import { answersIn, costParts, perAnswerNote, type Money } from "./ledger";
import type { Stage } from "./schemas";
import { sourceKind, type SourceKind } from "./sources";
import { asBilled, inReportingCurrency, reportingCurrency, spendLines } from "./spend";

export interface ReportUseCase {
  id: string;
  title: string;
  stage: Stage;
  owner: string;
  claimedHours: number | null;
  /** Hours saved in the report month; null when the month was not measured in hours. */
  measuredHours: number | null;
  /** The month's other benefit, e.g. "2140 questions answered…". */
  otherBenefit: string;
  method: string;
  /** In the reporting currency. */
  costs: Money[];
  /** As billed, per original currency. */
  billed: Money[];
  costPerHour: Money[];
  /** Questions answered in the month, read from the other benefit. */
  answers: number | null;
  /** Running cost (billed through the use case's agents) per answer. */
  costPerAnswer: Money[];
  /** What "per answer" counts, when the use case also has development cost; null otherwise. */
  perAnswerNote: string | null;
}

export interface ReportSource {
  kind: SourceKind;
  services: string[];
  lineCount: number;
}

export interface ReportDecision {
  useCase: string;
  from: Stage;
  to: Stage;
  decision: string;
  approver: string;
  decidedAt: string;
  selfApproved: boolean;
}

export interface ReportImport {
  tool: string;
  importer: string;
  ranAt: string;
  lineCount: number;
  notes: string[];
  error: string | null;
}

export interface SteeringReport {
  month: string;
  /** The tenant's reporting currency. */
  currency: string;
  /**
   * In the reporting currency: one amount each, followed only by lines whose
   * month has no rate, in their own currency. Attributed means paying for a
   * use case, directly or through its agent.
   */
  totals: { all: Money[]; attributed: Money[]; unattributed: Money[] };
  hoursSaved: number;
  useCases: ReportUseCase[];
  decisions: ReportDecision[];
  agents: { active: number; total: number; newThisMonth: string[] };
  imports: ReportImport[];
  /** Where the month's cost lines come from: vendor APIs, invoices, illustrative figures. */
  sources: ReportSource[];
}

export async function steeringReport(sql: Sql, month: string): Promise<SteeringReport> {
  const currency = await reportingCurrency(sql);
  const lines = await spendLines(sql, month, month, currency);

  const useCases = await sql.query<
    Omit<ReportUseCase, "costs" | "billed" | "costPerHour" | "answers" | "costPerAnswer" | "perAnswerNote">
  >(
    `select u.id, u.title, u.stage, p.display_name as owner, u.claimed_hours_per_month::float8 as "claimedHours",
            v.hours_saved::float8 as "measuredHours", coalesce(v.other_benefit, '') as "otherBenefit",
            coalesce(v.method, '') as method
       from logbog.use_cases u
       join logbog.people p on p.id = u.owner_person_id
       left join logbog.value_measurements v on v.use_case_id = u.id and v.month = $1
      where u.stage <> 'retired' or exists (select 1 from logbog.gate_decisions g
                                             where g.use_case_id = u.id and date_trunc('month', g.decided_at) = $1::date)
      order by array_position(array['scale','controlled_production','pilot','intake','retired'], u.stage), u.title`,
    [month],
  );

  const decisions = await sql.query<ReportDecision>(
    `select u.title as "useCase", g.from_stage as "from", g.to_stage as "to", g.decision, p.display_name as approver,
            to_char(g.decided_at at time zone 'UTC', 'YYYY-MM-DD') as "decidedAt",
            coalesce((g.evidence->>'selfApproved')::boolean, false) as "selfApproved"
       from logbog.gate_decisions g
       join logbog.use_cases u on u.id = g.use_case_id
       join logbog.people p on p.id = g.approver_person_id
      where g.decided_at >= $1::date and g.decided_at < ($1::date + interval '1 month')
      order by g.decided_at`,
    [month],
  );

  const [agents] = await sql.query<{ active: number; total: number; newThisMonth: string[] }>(
    `select count(*) filter (where status = 'active')::int as active,
            count(*) filter (where status <> 'retired')::int as total,
            coalesce(array_agg(name order by name) filter (
              where created_at >= $1::date and created_at < ($1::date + interval '1 month')), '{}') as "newThisMonth"
       from logbog.agents`,
    [month],
  );

  // The latest run per tool and importer for this month.
  const imports = await sql.query<ReportImport>(
    `select distinct on (r.tool_id, r.importer)
            t.name as tool, r.importer, to_char(r.ran_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as "ranAt",
            r.line_count as "lineCount", r.notes, r.error
       from logbog.import_runs r join logbog.tools t on t.id = r.tool_id
      where r.month = $1
      order by r.tool_id, r.importer, r.ran_at desc`,
    [month],
  );

  const sourceRows = await sql.query<{ source: string; service: string; n: number }>(
    `select cl.source, t.name as service, count(*)::int as n
       from logbog.cost_lines cl join logbog.tools t on t.id = cl.tool_id
      where cl.month = $1 group by cl.source, t.name order by t.name`,
    [month],
  );
  const sources = new Map<SourceKind, ReportSource>();
  for (const r of sourceRows) {
    const kind = sourceKind(r.source);
    const s = sources.get(kind) ?? sources.set(kind, { kind, services: [], lineCount: 0 }).get(kind)!;
    if (!s.services.includes(r.service)) s.services.push(r.service);
    s.lineCount += r.n;
  }

  const per = (costs: Money[], n: number | null) =>
    n ? costs.map((c) => ({ currency: c.currency, amount: Math.round((c.amount / n) * 100) / 100 })) : [];
  const rows = useCases.map((u) => {
    const own = lines.filter((l) => l.useCaseId === u.id);
    const costs = inReportingCurrency(own, currency);
    const answers = answersIn(u.otherBenefit);
    return {
      ...u,
      costs,
      billed: asBilled(own),
      costPerHour: per(costs, u.measuredHours),
      answers,
      costPerAnswer: per(
        inReportingCurrency(
          own.filter((l) => l.agentId !== null),
          currency,
        ),
        answers,
      ),
      perAnswerNote: answers ? perAnswerNote(costParts(own, currency)) : null,
    };
  });

  return {
    month,
    currency,
    totals: {
      all: inReportingCurrency(lines, currency),
      attributed: inReportingCurrency(
        lines.filter((l) => l.useCaseId !== null),
        currency,
      ),
      unattributed: inReportingCurrency(
        lines.filter((l) => l.useCaseId === null),
        currency,
      ),
    },
    hoursSaved: Math.round(rows.reduce((a, u) => a + (u.measuredHours ?? 0), 0) * 100) / 100,
    useCases: rows,
    decisions,
    agents,
    imports: imports.sort((a, b) => a.tool.localeCompare(b.tool)),
    sources: (["api", "invoice", "sample"] as SourceKind[]).filter((k) => sources.has(k)).map((k) => sources.get(k)!),
  };
}

// CSV ------------------------------------------------------------------------

/**
 * One CSV field. Quotes when needed, and prefixes a quote to values a
 * spreadsheet would run as a formula (CSV injection), since titles and notes
 * are typed by people.
 */
export function csvField(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** One row per use case and currency, so amounts stay numeric columns. */
export function useCasesCsv(report: SteeringReport): string {
  const rows: unknown[][] = [];
  for (const u of report.useCases) {
    const costs = u.costs.length ? u.costs : [{ currency: "", amount: null }];
    for (const c of costs) {
      const perHour = u.costPerHour.find((p) => p.currency === c.currency)?.amount ?? "";
      rows.push([report.month.slice(0, 7), u.title, u.stage, u.owner, u.claimedHours ?? "", u.measuredHours ?? "", u.method, c.currency, c.amount ?? "", perHour]);
    }
  }
  return toCsv(
    ["month", "use_case", "stage", "owner", "claimed_hours", "measured_hours", "measurement_method", "currency", "cost", "cost_per_hour_saved"],
    rows,
  );
}

export async function costLinesCsv(sql: Sql, month: string): Promise<string> {
  const rows = await sql.query<Record<string, unknown>>(
    `select to_char(cl.month, 'YYYY-MM') as month, t.vendor, t.name as tool, coalesce(bk.external_id, '') as billing_key,
            coalesce(a.name, '') as agent, coalesce(u.title, ua.title, '') as use_case,
            cl.currency, cl.amount::text as amount, cl.source,
            to_char(cl.imported_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as imported_at
       from logbog.cost_lines cl
       join logbog.tools t on t.id = cl.tool_id
       left join logbog.billing_keys bk on bk.id = cl.billing_key_id
       left join logbog.agents a on a.id = cl.agent_id
       left join logbog.use_cases ua on ua.id = a.use_case_id
       left join logbog.use_cases u on u.id = cl.use_case_id
      where cl.month = $1
      order by t.name, billing_key`,
    [month],
  );
  const header = ["month", "vendor", "tool", "billing_key", "agent", "use_case", "currency", "amount", "source", "imported_at"];
  return toCsv(header, rows.map((r) => header.map((h) => r[h])));
}
