/**
 * The company overview: the first screen after opening a tenant. One read of
 * the ledger for "what does AI cost, what does it return, and what needs a
 * decision this month", built from the same pieces as the Spend and Alerts
 * pages (spendOverview, alertsFor), so every number here matches theirs.
 *
 * Value is hours saved × the tenant's hourly value (tenants.hourly_value, the
 * loaded cost of one staff hour in the reporting currency). When it is not
 * set, hours stay hours: no money value is guessed.
 *
 * Value ÷ cost compares the value of measured hours with the cost of the use
 * cases that measured them, in the same month, not with the whole AI bill:
 * seat licences that answer to no use case have no measured value to set
 * against them.
 */
import { alertsFor, type Alert, type AlertKind, type Severity } from "./alerts";
import type { Sql } from "./db";
import { currentMonth } from "./ledger";
import type { Stage } from "./schemas";
import { spendOverview } from "./spend";

export const OVERVIEW_MONTHS = 6;
export const TOP_DECISIONS = 3;

export type Decision = "keep" | "fix" | "drop" | "decide";
export const DECISION_LABELS: Record<Decision, string> = { keep: "Keep", fix: "Fix", drop: "Drop", decide: "Decide" };

/** What an owner does about each kind of alert. */
export const DECISION_FOR: Record<AlertKind, Decision> = {
  budget_exceeded: "fix",
  orphaned_key: "drop",
  budget_approaching: "decide",
  missing_rate: "fix",
  spend_spike: "decide",
  paid_before_approval: "decide",
  shadow_ai: "fix",
  unattributed_spend: "fix",
  value_below_claim: "fix",
  evaluation_stale: "fix",
  gate_rejected: "fix",
};

/** Stages whose claimed hours count as promised: past intake and not retired. */
const PROMISED_STAGES: Stage[] = ["pilot", "controlled_production", "scale"];

export interface OverviewDecision {
  id: string;
  decision: Decision;
  severity: Severity;
  kind: AlertKind;
  /** One sentence: the alert's title. */
  text: string;
  /** Who acts on it; null when nobody answers for it (often the point). */
  owner: string | null;
  link: string;
}

export interface OverviewUseCase {
  id: string;
  title: string;
  stage: Stage;
  owner: string;
  /** Claimed at intake, hours a month. */
  claimedHours: number | null;
  /** Measured in the hours month; null when not measured then. */
  measuredHours: number | null;
  /** Cost in the overview month, reporting currency. */
  cost: number;
  /** measuredHours × hourly value; null without either. */
  value: number | null;
  /** value ÷ cost in the hours month; null without value or cost. */
  valuePerCost: number | null;
  decision: Decision;
}

export interface CompanyOverview {
  tenant: string;
  notice: string;
  month: string; // YYYY-MM-01
  currency: string;
  hourlyValue: number | null;
  bill: { amount: number; previous: number; changePct: number | null };
  months: string[];
  byMonth: number[];
  hours: {
    /** The latest month with any measured hours (up to `month`); null when none in the window. */
    month: string | null;
    measured: number;
    /** Claims of the use cases in pilot or later. */
    claimed: number;
    pct: number | null;
    value: number | null;
    /** Cost, in the hours month, of the use cases that measured hours then. */
    measuringCost: number;
    measuringUseCases: number;
    /** value ÷ measuringCost. */
    roi: number | null;
  };
  unowned: { amount: number; share: number | null };
  decisions: OverviewDecision[];
  alertCount: number;
  useCases: OverviewUseCase[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Sets the tenant's hourly value (reporting currency); null clears it. `sql` may be asSystem's. */
export async function setHourlyValue(sql: Sql, tenantId: string, value: number | null): Promise<void> {
  await sql.query("update logbog.tenants set hourly_value = $2 where id = $1", [tenantId, value]);
}

/**
 * Top alerts, highest severity first, one per kind, so the three cards are
 * three different problems. alertsFor already sorts by severity, then kind.
 */
export function topDecisions(alerts: Alert[], owners: OwnerLookup, count = TOP_DECISIONS): OverviewDecision[] {
  const seen = new Set<AlertKind>();
  const out: OverviewDecision[] = [];
  for (const a of alerts) {
    if (out.length >= count) break;
    if (seen.has(a.kind)) continue;
    seen.add(a.kind);
    out.push({
      id: a.id,
      decision: DECISION_FOR[a.kind],
      severity: a.severity,
      kind: a.kind,
      text: a.title,
      owner: ownerOf(a, owners),
      link: a.link,
    });
  }
  return out;
}

interface OwnerLookup {
  budgets: Map<string, string>;
  useCases: Map<string, string>;
}

function useCaseIdOf(a: Alert): string | null {
  const m = /^\/use-cases\/([0-9a-f-]+)/.exec(a.link);
  return m ? m[1] : null;
}

function ownerOf(a: Alert, owners: OwnerLookup): string | null {
  if (a.kind === "budget_exceeded" || a.kind === "budget_approaching") return owners.budgets.get(a.id.split(":")[1]) ?? null;
  const uc = useCaseIdOf(a);
  return uc ? (owners.useCases.get(uc) ?? null) : null;
}

/**
 * The overview for the tenant of the asTenant transaction at `now`. Pass the
 * request's alerts (src/lib/request-alerts.ts) to avoid computing them twice.
 */
export async function companyOverview(sql: Sql, now: Date, alerts?: Alert[]): Promise<CompanyOverview> {
  const month = currentMonth(now);
  const o = await spendOverview(sql, month, OVERVIEW_MONTHS);
  const all = alerts ?? (await alertsFor(sql, now));
  const last = o.months.length - 1;

  const [t] = await sql.query<{ name: string; notice: string; hourlyValue: number | null }>(
    `select name, notice, hourly_value::float8 as "hourlyValue" from logbog.tenants limit 1`,
  );
  const hourlyValue = t?.hourlyValue ?? null;

  const useCaseRows = await sql.query<{ id: string; title: string; stage: Stage; owner: string; claimed: number | null }>(
    `select u.id, u.title, u.stage, p.display_name as owner, u.claimed_hours_per_month::float8 as claimed
       from logbog.use_cases u join logbog.people p on p.id = u.owner_person_id
      order by u.created_at, u.title`,
  );
  const budgetOwners = await sql.query<{ id: string; owner: string }>(
    `select b.id, p.display_name as owner from logbog.budgets b join logbog.people p on p.id = b.owner_person_id`,
  );

  // Hours: the latest month in the window with any measurement.
  const measurements = await sql.query<{ useCaseId: string; month: string; hours: number }>(
    `select use_case_id as "useCaseId", to_char(month, 'YYYY-MM-DD') as month, sum(hours_saved)::float8 as hours
       from logbog.value_measurements
      where hours_saved is not null and month between $1::date and $2::date
      group by use_case_id, month`,
    [o.months[0], month],
  );
  const hoursMonth = measurements.map((m) => m.month).sort().at(-1) ?? null;
  const hoursAt = hoursMonth ? o.months.indexOf(hoursMonth) : -1;
  const measuredBy = new Map(measurements.filter((m) => m.month === hoursMonth).map((m) => [m.useCaseId, m.hours]));

  const costRow = new Map(o.useCases.map((r) => [r.key, r.byMonth]));
  const costIn = (id: string, i: number) => (i >= 0 ? (costRow.get(id)?.[i] ?? 0) : 0);

  const measured = [...measuredBy.values()].reduce((s, h) => s + h, 0);
  const claimed = useCaseRows
    .filter((u) => PROMISED_STAGES.includes(u.stage) && u.claimed !== null)
    .reduce((s, u) => s + u.claimed!, 0);
  const measuringCost = [...measuredBy.keys()].reduce((s, id) => s + costIn(id, hoursAt), 0);
  const value = hourlyValue !== null && measuredBy.size > 0 ? measured * hourlyValue : null;

  // Decisions: the top alerts; per use case, its most severe alert's decision.
  const owners: OwnerLookup = {
    budgets: new Map(budgetOwners.map((b) => [b.id, b.owner])),
    useCases: new Map(useCaseRows.map((u) => [u.id, u.owner])),
  };
  const decisionByUseCase = new Map<string, Decision>();
  for (const a of all) {
    const id = useCaseIdOf(a);
    if (id && !decisionByUseCase.has(id)) decisionByUseCase.set(id, DECISION_FOR[a.kind]);
  }

  const useCases: OverviewUseCase[] = useCaseRows.map((u) => {
    const hours = measuredBy.get(u.id) ?? null;
    const v = hours !== null && hourlyValue !== null ? hours * hourlyValue : null;
    const c = costIn(u.id, hoursAt);
    return {
      id: u.id,
      title: u.title,
      stage: u.stage,
      owner: u.owner,
      claimedHours: u.claimed,
      measuredHours: hours,
      cost: costIn(u.id, last),
      value: v === null ? null : round2(v),
      valuePerCost: v !== null && c > 0 ? round1(v / c) : null,
      decision:
        u.stage === "retired" ? "drop" : (decisionByUseCase.get(u.id) ?? (u.stage === "intake" ? "decide" : "keep")),
    };
  });
  // Highest return first; then the rest by cost; retired last.
  useCases.sort(
    (a, b) =>
      Number(a.stage === "retired") - Number(b.stage === "retired") ||
      (b.valuePerCost ?? -1) - (a.valuePerCost ?? -1) ||
      b.cost - a.cost ||
      a.title.localeCompare(b.title),
  );

  const bill = o.byMonth[last];
  const previous = o.byMonth[last - 1] ?? 0;
  const unowned = costIn("none", last);

  return {
    tenant: t?.name ?? "",
    notice: t?.notice ?? "",
    month,
    currency: o.currency,
    hourlyValue,
    bill: { amount: bill, previous, changePct: previous > 0 ? Math.round(((bill - previous) / previous) * 100) : null },
    months: o.months,
    byMonth: o.byMonth,
    hours: {
      month: hoursMonth,
      measured: round2(measured),
      claimed: round2(claimed),
      pct: claimed > 0 && measuredBy.size > 0 ? Math.round((measured / claimed) * 100) : null,
      value: value === null ? null : round2(value),
      measuringCost: round2(measuringCost),
      measuringUseCases: measuredBy.size,
      roi: value !== null && measuringCost > 0 ? round1(value / measuringCost) : null,
    },
    unowned: { amount: round2(unowned), share: bill > 0 ? Math.round((unowned / bill) * 100) : null },
    decisions: topDecisions(all, owners),
    alertCount: all.length,
    useCases,
  };
}
