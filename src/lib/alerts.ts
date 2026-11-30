/**
 * What an AI operations owner gets warned about, computed from the ledger
 * alone: nothing is stored, so the same data and the same `now` always give
 * the same alerts. Money is in the tenant's reporting currency, converted line
 * by line at its month's rate exactly as on the spend page (spendLines in
 * src/lib/spend.ts). "This month" is the month of `now`, so month to date.
 *
 * The rules, each with its severity:
 *
 *   budget_exceeded       critical  this month's spend in a budget's scope is above its limit
 *   budget_approaching    warning   … at or above the budget's warn_at_pct
 *   orphaned_key          critical  a billing key with cost this month, mapped to no agent
 *                                   or use case and with no cost center, billed since before
 *                                   this month: nobody answers for it. A key new this month
 *                                   only counts under unattributed_spend.
 *   spend_spike           warning   a use case or tool costs more than 50% more than last
 *                                   month and at least SPIKE_FLOOR_EUR more; a tool's spike is
 *                                   left out when one use case's spike explains half or more
 *                                   of it (one cause, one alert)
 *   unattributed_spend    warning   cost this month that pays for no use case; info when it is
 *                                   under 10% of the month. Keys are counted with
 *                                   unattributedKeys (src/lib/spend.ts), as on Insights.
 *   paid_before_approval  warning   cost this month on use cases still at intake; one alert
 *                                   listing them all
 *
 * Spend alerts (spike, unattributed, paid before approval) stay quiet below
 * MATERIAL_FLOOR_EUR in the reporting currency: a few kroner of hosting on a
 * side project is not worth a manager's attention.
 *   shadow_ai             warning   an assistant (tool kind "assistant") paid outside a company
 *                                   agreement: the tool's name contains "expensed" or "personal
 *                                   plan". An empty cost center is not enough (every imported
 *                                   key starts without one). Takes precedence over orphaned_key.
 *   value_below_claim     warning   the latest two measured months both below 70% of the hours
 *                                   claimed at intake
 *   evaluation_stale      warning   a use case in controlled production or scale with no
 *                                   evaluation in the last 90 days
 *   gate_rejected         info      a gate decision rejected in the last 30 days
 *   missing_rate          warning   cost this month left out of every total for want of a rate
 *
 * Seat utilisation is not in the ledger (importers record cost, not usage), so
 * there is no rule for unused seats.
 */
import type { Sql } from "./db";
import { formatMonth } from "./format";
import { currentMonth, type Money } from "./ledger";
import { STAGE_LABELS, type Stage } from "./schemas";
import { convertedAmount as converted, monthsBack, reportingCurrency, spendLines, unattributedKeys, type SpendLine } from "./spend";

export type Severity = "critical" | "warning" | "info";
export const SEVERITIES: Severity[] = ["critical", "warning", "info"];

export const ALERT_KINDS = [
  "budget_exceeded",
  "orphaned_key",
  "budget_approaching",
  "missing_rate",
  "spend_spike",
  "paid_before_approval",
  "shadow_ai",
  "unattributed_spend",
  "value_below_claim",
  "evaluation_stale",
  "gate_rejected",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export interface Alert {
  /** Stable for the same data: kind plus the row(s) and month it is about. */
  id: string;
  severity: Severity;
  kind: AlertKind;
  /** Plain English, at most 80 characters. */
  title: string;
  /** One or two sentences with the numbers. */
  detail: string;
  /** App path to the evidence. */
  link: string;
  /** YYYY-MM-01 the alert is about. */
  month: string;
  /** Budget alerts only, in the reporting currency. */
  budget?: { actual: number; limit: number; warnAtPct: number; currency: string };
}

export const SPIKE_RATIO = 1.5;
export const SPIKE_FLOOR_EUR = 150;
/** Below this (EUR, converted to the reporting currency) no spend alert fires. */
export const MATERIAL_FLOOR_EUR = 10;
export const VALUE_FLOOR = 0.7;
export const EVALUATION_MAX_DAYS = 90;
export const GATE_RECENT_DAYS = 30;
export const UNATTRIBUTED_WARN_SHARE = 0.1;

export type BudgetScope = "tenant" | "cost_center" | "use_case" | "tool";
export const SCOPE_LABELS: Record<BudgetScope, string> = {
  tenant: "Company",
  cost_center: "Cost center",
  use_case: "Use case",
  tool: "Service",
};

export interface BudgetStatus {
  id: string;
  scope: BudgetScope;
  scopeRef: string | null;
  label: string;
  owner: string;
  /** The limit as set, in its own currency. */
  limitOriginal: Money;
  /** The limit in the reporting currency; null when the month has no rate for it. */
  limit: number | null;
  warnAtPct: number;
  actual: number;
  /** actual / limit × 100, rounded; null when the limit cannot be converted. */
  pct: number | null;
  status: "over" | "warning" | "ok" | "unknown";
  link: string;
}

export interface BudgetReport {
  currency: string;
  month: string;
  budgets: BudgetStatus[];
}

const DAY = 24 * 60 * 60 * 1000;
const round2 = (n: number) => Math.round(n * 100) / 100;

const money = (currency: string, n: number) =>
  `${currency} ${Math.round(n).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;
const money2 = (currency: string, n: number) =>
  `${currency} ${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const monthName = formatMonth;
const dayName = (d: Date) =>
  d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** Shortens to `max` characters with an ellipsis. */
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** Rates for one month: units of each currency per EUR. */
async function ratesFor(sql: Sql, month: string): Promise<(from: string, to: string) => number | null> {
  const rows = await sql.query<{ currency: string; perEur: number }>(
    `select currency, per_eur::float8 as "perEur" from logbog.fx_rates where month = $1`,
    [month],
  );
  const perEur = new Map(rows.map((r) => [r.currency, r.perEur]));
  perEur.set("EUR", 1);
  return (from, to) => {
    if (from === to) return 1;
    const a = perEur.get(from);
    const b = perEur.get(to);
    return a && b ? b / a : null;
  };
}

interface Context {
  currency: string;
  month: string;
  months: string[];
  lines: SpendLine[];
  convert: (from: string, to: string) => number | null;
}

async function load(sql: Sql, now: Date, count: number): Promise<Context> {
  const month = currentMonth(now);
  const months = monthsBack(month, Math.max(2, count));
  const currency = await reportingCurrency(sql);
  const lines = await spendLines(sql, months[0], month, currency);
  return { currency, month, months, lines, convert: await ratesFor(sql, month) };
}

async function budgetsFrom(sql: Sql, c: Context): Promise<BudgetStatus[]> {
  const rows = await sql.query<{
    id: string;
    scope: BudgetScope;
    scopeRef: string | null;
    amount: number;
    currency: string;
    warnAtPct: number;
    owner: string;
    useCase: string | null;
    tool: string | null;
  }>(
    `select b.id, b.scope, b.scope_ref as "scopeRef", b.monthly_amount::float8 as amount, b.currency,
            b.warn_at_pct as "warnAtPct", p.display_name as owner,
            (select u.title from logbog.use_cases u where b.scope = 'use_case' and u.id::text = b.scope_ref) as "useCase",
            (select t.name from logbog.tools t where b.scope = 'tool' and t.id::text = b.scope_ref) as tool
       from logbog.budgets b join logbog.people p on p.id = b.owner_person_id
      order by array_position(array['tenant', 'cost_center', 'use_case', 'tool'], b.scope), b.monthly_amount desc, b.scope_ref`,
  );
  const thisMonth = c.lines.filter((l) => l.month === c.month);
  return rows.map((b) => {
    const inScope = (l: SpendLine) =>
      b.scope === "tenant" ||
      (b.scope === "cost_center" && l.costCenter === b.scopeRef) ||
      (b.scope === "use_case" && l.useCaseId === b.scopeRef) ||
      (b.scope === "tool" && l.toolId === b.scopeRef);
    const actual = round2(thisMonth.filter(inScope).reduce((s, l) => s + converted(l), 0));
    const factor = c.convert(b.currency, c.currency);
    const limit = factor === null ? null : round2(b.amount * factor);
    const pct = limit === null ? null : Math.round((actual / limit) * 100);
    const label =
      b.scope === "tenant"
        ? "Company total"
        : b.scope === "cost_center"
          ? b.scopeRef!
          : b.scope === "use_case"
            ? (b.useCase ?? "Use case no longer in the ledger")
            : (b.tool ?? "Service no longer in the ledger");
    return {
      id: b.id,
      scope: b.scope,
      scopeRef: b.scopeRef,
      label,
      owner: b.owner,
      limitOriginal: { currency: b.currency, amount: b.amount },
      limit,
      warnAtPct: b.warnAtPct,
      actual,
      pct,
      status: limit === null ? "unknown" : actual > limit ? "over" : (actual / limit) * 100 >= b.warnAtPct ? "warning" : "ok",
      link: b.scope === "use_case" && b.useCase ? `/use-cases/${b.scopeRef}` : "/spend",
    };
  });
}

/** Every budget with this month's spend against it, in the reporting currency. */
export async function budgetReport(sql: Sql, now: Date): Promise<BudgetReport> {
  const c = await load(sql, now, 1);
  return { currency: c.currency, month: c.month, budgets: await budgetsFrom(sql, c) };
}

export async function alertsFor(sql: Sql, now: Date, months = 6): Promise<Alert[]> {
  const c = await load(sql, now, months);
  const { currency: cur, month } = c;
  const prevMonth = c.months[c.months.length - 2];
  const alerts: Alert[] = [];
  const add = (a: Alert) => alerts.push({ ...a, title: clip(a.title, 80) });
  const thisMonth = c.lines.filter((l) => l.month === month);
  const monthTotal = thisMonth.reduce((s, l) => s + converted(l), 0);

  // Budgets.
  for (const b of await budgetsFrom(sql, c)) {
    if (b.status !== "over" && b.status !== "warning") continue;
    const over = b.status === "over";
    const what = b.scope === "tenant" ? "Company AI spend" : b.label;
    add({
      id: `budget:${b.id}:${month}`,
      severity: over ? "critical" : "warning",
      kind: over ? "budget_exceeded" : "budget_approaching",
      title: over ? `${clip(what, 50)} is over budget in ${monthName(month)}` : `${clip(what, 50)} at ${b.pct}% of its monthly budget`,
      detail:
        `${money(cur, b.actual)} spent so far in ${monthName(month)} against a ${money(cur, b.limit!)} monthly budget (${b.pct}%` +
        `${over ? "" : `; warning from ${b.warnAtPct}%`}). Budget owner: ${b.owner}.`,
      link: b.link,
      month,
      budget: { actual: b.actual, limit: b.limit!, warnAtPct: b.warnAtPct, currency: cur },
    });
  }

  // Spend without a rate.
  const noRate = thisMonth.filter((l) => l.factor === null);
  if (noRate.length > 0) {
    const byCurrency = new Map<string, number>();
    for (const l of noRate) byCurrency.set(l.currency, (byCurrency.get(l.currency) ?? 0) + l.amount);
    add({
      id: `missing_rate:${month}`,
      severity: "warning",
      kind: "missing_rate",
      title: `Spend in ${monthName(month)} has no exchange rate to ${cur}`,
      detail: `${[...byCurrency].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => money2(k, v)).join(" and ")} is left out of every total and budget until the month's rate is loaded (npm run fx).`,
      link: "/spend",
      month,
    });
  }

  // Month-on-month spikes, per use case first, then per tool.
  const eur = c.convert("EUR", cur) ?? 1;
  const floor = SPIKE_FLOOR_EUR * eur;
  const material = MATERIAL_FLOOR_EUR * eur;
  const sumBy = (key: (l: SpendLine) => string | null, m: string) => {
    const out = new Map<string, number>();
    for (const l of c.lines) {
      const k = key(l);
      if (l.month !== m || k === null) continue;
      out.set(k, (out.get(k) ?? 0) + converted(l));
    }
    return out;
  };
  const isSpike = (prev: number, now_: number) =>
    prev > 0 && now_ >= material && now_ > prev * SPIKE_RATIO && now_ - prev >= floor;
  const pctUp = (prev: number, now_: number) => Math.round(((now_ - prev) / prev) * 100);
  const ucPrev = sumBy((l) => l.useCaseId, prevMonth);
  const ucNow = sumBy((l) => l.useCaseId, month);
  /** tool id → increase explained by one spiking use case */
  const explained = new Map<string, number>();
  for (const [ucId, v] of ucNow) {
    const p = ucPrev.get(ucId) ?? 0;
    if (!isSpike(p, v)) continue;
    const toolPrev = sumBy((l) => (l.useCaseId === ucId ? l.toolId : null), prevMonth);
    const toolNow = sumBy((l) => (l.useCaseId === ucId ? l.toolId : null), month);
    const deltas = [...toolNow].map(([t, x]) => [t, x - (toolPrev.get(t) ?? 0)] as const).sort((a, b) => b[1] - a[1]);
    for (const [t, d] of deltas) explained.set(t, Math.max(explained.get(t) ?? 0, d));
    const [topTool, topDelta] = deltas[0];
    const title = c.lines.find((l) => l.useCaseId === ucId)!.useCase!;
    const toolName = c.lines.find((l) => l.toolId === topTool)!.tool;
    add({
      id: `spend_spike:use_case:${ucId}:${month}`,
      severity: "warning",
      kind: "spend_spike",
      title: `${clip(title, 50)}: spend up ${pctUp(p, v)}% on last month`,
      detail:
        `${money(cur, v)} in ${monthName(month)} against ${money(cur, p)} in ${monthName(prevMonth)} (+${money(cur, v - p)}). ` +
        `Most of the increase is on ${toolName} (+${money(cur, topDelta)}).`,
      link: `/use-cases/${ucId}`,
      month,
    });
  }
  const toolPrev = sumBy((l) => l.toolId, prevMonth);
  for (const [toolId, v] of sumBy((l) => l.toolId, month)) {
    const p = toolPrev.get(toolId) ?? 0;
    if (!isSpike(p, v) || (explained.get(toolId) ?? 0) >= (v - p) / 2) continue;
    const name = c.lines.find((l) => l.toolId === toolId)!.tool;
    add({
      id: `spend_spike:tool:${toolId}:${month}`,
      severity: "warning",
      kind: "spend_spike",
      title: `${clip(name, 50)}: spend up ${pctUp(p, v)}% on last month`,
      detail: `${money(cur, v)} in ${monthName(month)} against ${money(cur, p)} in ${monthName(prevMonth)} (+${money(cur, v - p)}).`,
      link: "/spend",
      month,
    });
  }

  // Billing keys: unattributed, orphaned, shadow AI.
  const keys = await sql.query<{
    id: string;
    label: string;
    externalId: string;
    mapped: boolean;
    costCenter: string;
  }>(
    `select id, label, external_id as "externalId", (agent_id is not null or use_case_id is not null) as mapped,
            cost_center as "costCenter" from logbog.billing_keys`,
  );
  const keyById = new Map(keys.map((k) => [k.id, k]));
  const unattributedTotal = thisMonth.filter((l) => l.useCaseId === null).reduce((s, l) => s + converted(l), 0);
  const unKeys = unattributedKeys(c.lines, month);
  if (unattributedTotal >= material && unKeys.length > 0) {
    const largest = unKeys[0];
    const share = monthTotal > 0 ? unattributedTotal / monthTotal : 0;
    const n = unKeys.length;
    add({
      id: `unattributed_spend:${month}`,
      severity: share >= UNATTRIBUTED_WARN_SHARE ? "warning" : "info",
      kind: "unattributed_spend",
      title: `${money(cur, unattributedTotal)} of ${monthName(month)} spend pays for no use case`,
      detail:
        `${Math.round(share * 100)}% of the month, on ${n} billing key${n === 1 ? "" : "s"} with spend; ` +
        `the largest is ${largest.tool}, ${largest.label} (${money(cur, largest.amount)}). Map them to an agent or use case.`,
      link: "/billing",
      month,
    });
  }

  // Per key (or per tool for lines without a key) this month, in the vendor's currency.
  const perKey = new Map<string, { lines: SpendLine[] }>();
  for (const l of thisMonth) {
    const k = l.billingKeyId ?? `tool:${l.toolId}`;
    (perKey.get(k) ?? perKey.set(k, { lines: [] }).get(k)!).lines.push(l);
  }
  const firstMonthOf = (k: string) =>
    c.lines.filter((l) => (l.billingKeyId ?? `tool:${l.toolId}`) === k && l.amount !== 0).map((l) => l.month).sort()[0];
  const billed = (ls: SpendLine[]) => {
    const byCur = new Map<string, number>();
    for (const l of ls) byCur.set(l.currency, (byCur.get(l.currency) ?? 0) + l.amount);
    const original = [...byCur].map(([k, v]) => money2(k, v)).join(" and ");
    const conv = ls.reduce((s, l) => s + converted(l), 0);
    return ls.every((l) => l.currency === cur) ? original : `${original} (${money(cur, conv)})`;
  };
  for (const [k, { lines }] of perKey) {
    const l0 = lines[0];
    const key = l0.billingKeyId ? keyById.get(l0.billingKeyId) : undefined;
    // Only plans the company does not hold itself: expensed or personal. An empty cost center alone is not
    // evidence: every imported key starts without one.
    const shadow = l0.kind === "assistant" && /expensed|personal plan/i.test(l0.tool);
    const since = firstMonthOf(k);
    const sinceText = since && since < month ? ` (first billed ${monthName(since)})` : "";
    const keyName = key ? key.label || key.externalId : l0.tool;
    if (shadow) {
      add({
        id: `shadow_ai:${k}:${month}`,
        severity: "warning",
        kind: "shadow_ai",
        title: `Shadow AI: ${clip(l0.tool, 40)} paid outside a company agreement`,
        detail:
          `${keyName}: ${billed(lines)} in ${monthName(month)}${sinceText}. ` +
          `Personal plans keep company data in accounts the company does not control; move these users to a company workspace.`,
        link: "/billing",
        month,
      });
    } else if (
      key &&
      !key.mapped &&
      key.costCenter === "" &&
      since !== undefined &&
      since < month &&
      lines.reduce((s, l) => s + l.amount, 0) > 0
    ) {
      // Billed for more than a month with nobody answering for it. A key that is new this month is
      // only counted under unattributed spend until someone maps it.
      add({
        id: `orphaned_key:${k}:${month}`,
        severity: "critical",
        kind: "orphaned_key",
        title: `Orphaned key: ${clip(keyName, 40)} on ${clip(l0.tool, 25)}`,
        detail:
          `Billed ${billed(lines)} in ${monthName(month)}${sinceText} with no agent, use case or cost center, so nobody answers for it. ` +
          `Revoke it or give it an owner.`,
        link: "/billing",
        month,
      });
    }
  }

  // Use cases: paid before approval, value below claim, stale evaluation.
  const useCases = await sql.query<{ id: string; title: string; stage: Stage; claimed: number | null }>(
    `select id, title, stage, claimed_hours_per_month::float8 as claimed from logbog.use_cases order by created_at, title`,
  );
  // One alert for every use case paid for while still at intake, each above the materiality floor.
  const paidEarly = useCases
    .filter((x) => x.stage === "intake")
    .map((u) => {
      const ls = thisMonth.filter((l) => l.useCaseId === u.id);
      const since = c.lines.filter((l) => l.useCaseId === u.id).map((l) => l.month).sort()[0];
      return { u, v: ls.reduce((s, l) => s + converted(l), 0), tools: [...new Set(ls.map((l) => l.tool))].join(", "), since };
    })
    .filter((x) => x.v >= material)
    .sort((a, b) => b.v - a.v || a.u.title.localeCompare(b.u.title));
  if (paidEarly.length === 1) {
    const [{ u, v, tools, since }] = paidEarly;
    add({
      id: `paid_before_approval:${u.id}:${month}`,
      severity: "warning",
      kind: "paid_before_approval",
      title: `Paid before approval: ${clip(u.title, 58)}`,
      detail:
        `Still at intake, yet ${tools} billed ${money(cur, v)} for it in ${monthName(month)}` +
        `${since < month ? ` (first billed ${monthName(since)})` : ""}. Take it through the pilot gate or stop the spend.`,
      link: `/use-cases/${u.id}`,
      month,
    });
  } else if (paidEarly.length > 1) {
    const total = paidEarly.reduce((s, x) => s + x.v, 0);
    add({
      id: `paid_before_approval:${paidEarly.map((x) => x.u.id).sort().join("+")}:${month}`,
      severity: "warning",
      kind: "paid_before_approval",
      title: `Paid before approval: ${paidEarly.length} use cases still at intake`,
      detail:
        `${money(cur, total)} billed in ${monthName(month)} for use cases no gate has approved: ` +
        `${paidEarly.map((x) => `${clip(x.u.title, 50)} (${money(cur, x.v)})`).join(", ")}. ` +
        `Take them through the pilot gate or stop the spend.`,
      link: "/inventory",
      month,
    });
  }

  const measured = await sql.query<{ useCaseId: string; month: string; hours: number; method: string }>(
    `select use_case_id as "useCaseId", to_char(month, 'YYYY-MM-DD') as month, hours_saved::float8 as hours, method
       from logbog.value_measurements
      where hours_saved is not null and month between $1::date and $2::date
      order by month desc`,
    [c.months[0], month],
  );
  for (const u of useCases.filter((x) => x.stage !== "retired" && x.claimed)) {
    const ms = measured.filter((m) => m.useCaseId === u.id);
    if (ms.length < 2) continue;
    let below = 0;
    while (below < ms.length && ms[below].hours < u.claimed! * VALUE_FLOOR) below++;
    if (below < 2) continue;
    const [a, b] = ms;
    add({
      id: `value_below_claim:${u.id}:${a.month}`,
      severity: "warning",
      kind: "value_below_claim",
      title: `${clip(u.title, 45)} delivers ${Math.round((a.hours / u.claimed!) * 100)}% of the hours claimed`,
      detail:
        `Measured ${a.hours} h in ${monthName(a.month)} and ${b.hours} h in ${monthName(b.month)} against ${u.claimed} h/month claimed at intake; ` +
        `below ${VALUE_FLOOR * 100}% for ${below} measured months in a row. Method: ${clip(a.method, 80)}.`,
      link: `/use-cases/${u.id}`,
      month: a.month,
    });
  }

  const evals = await sql.query<{ id: string; title: string; stage: Stage; lastAt: string | null; lastName: string | null }>(
    `select u.id, u.title, u.stage,
            to_char(max(e.run_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "lastAt",
            (array_agg(e.name order by e.run_at desc) filter (where e.id is not null))[1] as "lastName"
       from logbog.use_cases u
       left join logbog.agents a on a.use_case_id = u.id
       left join logbog.evaluations e on e.agent_id = a.id and e.run_at <= $1::timestamptz
      where u.stage in ('controlled_production', 'scale')
      group by u.id, u.title, u.stage, u.created_at
      order by u.created_at, u.title`,
    [now.toISOString()],
  );
  for (const u of evals) {
    const last = u.lastAt ? new Date(u.lastAt) : null;
    const days = last ? Math.floor((now.getTime() - last.getTime()) / DAY) : null;
    if (days !== null && days <= EVALUATION_MAX_DAYS) continue;
    add({
      id: `evaluation_stale:${u.id}:${month}`,
      severity: "warning",
      kind: "evaluation_stale",
      title: `Evaluation overdue: ${clip(u.title, 58)}`,
      detail:
        (last
          ? `At ${STAGE_LABELS[u.stage].toLowerCase()}, last evaluated ${dayName(last)} (${u.lastName}), ${days} days ago. `
          : `At ${STAGE_LABELS[u.stage].toLowerCase()} with no evaluation recorded. `) +
        `A use case in production should be re-evaluated at least every ${EVALUATION_MAX_DAYS} days.`,
      link: `/use-cases/${u.id}`,
      month,
    });
  }

  // Gates rejected recently.
  const rejected = await sql.query<{
    id: string;
    useCaseId: string;
    title: string;
    from: Stage;
    to: Stage;
    by: string;
    note: string;
    at: string;
  }>(
    `select g.id, g.use_case_id as "useCaseId", u.title, g.from_stage as "from", g.to_stage as "to",
            p.display_name as "by", g.note,
            to_char(g.decided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at
       from logbog.gate_decisions g
       join logbog.use_cases u on u.id = g.use_case_id
       join logbog.people p on p.id = g.approver_person_id
      where g.decision = 'rejected' and g.decided_at <= $1::timestamptz
        and g.decided_at > $1::timestamptz - make_interval(days => $2::int)
      order by g.decided_at desc`,
    [now.toISOString(), GATE_RECENT_DAYS],
  );
  for (const g of rejected) {
    const at = new Date(g.at);
    add({
      id: `gate_rejected:${g.id}`,
      severity: "info",
      kind: "gate_rejected",
      title: `Gate rejected: ${clip(g.title, 64)}`,
      detail:
        `${STAGE_LABELS[g.from]} → ${STAGE_LABELS[g.to].toLowerCase()} rejected on ${dayName(at)} by ${g.by}` +
        `${g.note ? `: “${clip(g.note, 140)}”` : "."}`,
      link: `/use-cases/${g.useCaseId}`,
      month: currentMonth(at),
    });
  }

  const rank = (a: Alert) => SEVERITIES.indexOf(a.severity) * 100 + ALERT_KINDS.indexOf(a.kind);
  return alerts.sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}

export interface AlertCounts {
  critical: number;
  warning: number;
  info: number;
  total: number;
}

/** How many alerts of each severity a list holds. */
export function countBy(alerts: Alert[]): AlertCounts {
  const counts: AlertCounts = { critical: 0, warning: 0, info: 0, total: 0 };
  for (const a of alerts) {
    counts[a.severity]++;
    counts.total++;
  }
  return counts;
}

/** For a nav badge: how many alerts of each severity there are now. */
export async function alertCounts(sql: Sql, now: Date): Promise<AlertCounts> {
  return countBy(await alertsFor(sql, now));
}
