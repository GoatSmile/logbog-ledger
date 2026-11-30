/**
 * AI spend over several months in one currency: by category, by tool, and by
 * the use case it pays for. Each line is converted with its own month's rate
 * (src/lib/fx.ts); a line whose rate is missing stays out of the converted
 * totals and is listed instead, never guessed.
 */
import type { Sql } from "./db";
import type { Money } from "./ledger";

export const KINDS = ["assistant", "coding", "model_api", "voice", "agent_platform", "automation", "infrastructure", "other"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_LABELS: Record<Kind, string> = {
  assistant: "Chat assistants",
  coding: "Coding assistants",
  model_api: "Model APIs",
  voice: "Voice and speech",
  agent_platform: "Agent platforms",
  automation: "Automation",
  infrastructure: "Hosting and telephony",
  other: "Other AI services",
};

export interface SpendRow {
  key: string;
  label: string;
  /** Converted amount per month, aligned with SpendOverview.months. */
  byMonth: number[];
  total: number;
}

export interface ToolSpendRow extends SpendRow {
  vendor: string;
  kind: Kind;
  /** What the vendor billed over the period, in its own currencies. */
  original: Money[];
}

export interface SpendOverview {
  currency: string;
  months: string[]; // YYYY-MM-01, oldest first
  byMonth: number[];
  total: number;
  categories: (SpendRow & { kind: Kind })[];
  tools: ToolSpendRow[];
  useCases: SpendRow[];
  /** Who carries the cost (billing key's cost center); "" when not recorded. */
  costCenters: SpendRow[];
  /** Lines left out of the converted totals for want of a rate. */
  unconverted: { month: string; currency: string; amount: number }[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function monthsBack(until: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(`${until.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - (count - 1));
  for (let i = 0; i < count; i++) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return out;
}

/** Cost lines summed per month, tool, billing key, use case, cost center and currency. */
export interface SpendLine {
  month: string; // YYYY-MM-01
  toolId: string;
  tool: string;
  vendor: string;
  kind: Kind;
  billingKeyId: string | null;
  /** The billing key's label, else its external id; "" for a line without a key. */
  billingKey: string;
  /** The agent the line is billed to; null for lines mapped straight to a use case or to nothing. */
  agentId: string | null;
  /** The use case the line pays for, directly or through its agent. */
  useCaseId: string | null;
  useCase: string | null;
  costCenter: string;
  currency: string;
  amount: number;
  /** Multiplies amount into the reporting currency; null when a rate is missing. */
  factor: number | null;
}

export async function reportingCurrency(sql: Sql): Promise<string> {
  const [{ currency }] = await sql.query<{ currency: string }>(
    "select reporting_currency as currency from logbog.tenants limit 1",
  );
  return currency;
}

/**
 * Cost lines from `from` to `to` (YYYY-MM-01, inclusive), each group with its
 * own month's factor into `currency`. Shared by the spend overview and alerts
 * (src/lib/alerts.ts), so both convert the same way.
 */
export async function spendLines(sql: Sql, from: string, to: string, currency: string): Promise<SpendLine[]> {
  return sql.query<SpendLine>(
    `select to_char(cl.month, 'YYYY-MM-DD') as month, t.id as "toolId", t.name as tool, t.vendor, t.kind,
            cl.billing_key_id as "billingKeyId", coalesce(nullif(bk.label, ''), bk.external_id, '') as "billingKey",
            cl.agent_id as "agentId",
            coalesce(cl.use_case_id, a.use_case_id) as "useCaseId", coalesce(u.title, ua.title) as "useCase",
            coalesce(bk.cost_center, '') as "costCenter", cl.currency, sum(cl.amount)::float8 as amount,
            (case when cl.currency = $3 then 1
                  else (case when $3 = 'EUR' then 1 else rto.per_eur end)
                       / (case when cl.currency = 'EUR' then 1 else rfrom.per_eur end) end)::float8 as factor
       from logbog.cost_lines cl
       join logbog.tools t on t.id = cl.tool_id
       left join logbog.billing_keys bk on bk.id = cl.billing_key_id
       left join logbog.agents a on a.id = cl.agent_id
       left join logbog.use_cases u on u.id = cl.use_case_id
       left join logbog.use_cases ua on ua.id = a.use_case_id
       left join logbog.fx_rates rfrom on rfrom.month = cl.month and rfrom.currency = cl.currency
       left join logbog.fx_rates rto on rto.month = cl.month and rto.currency = $3
      where cl.month between $1::date and $2::date
      group by cl.month, t.id, t.name, t.vendor, t.kind, cl.billing_key_id, bk.label, bk.external_id, cl.agent_id, coalesce(cl.use_case_id, a.use_case_id),
               coalesce(u.title, ua.title), coalesce(bk.cost_center, ''), cl.currency, rfrom.per_eur, rto.per_eur`,
    [from, to, currency],
  );
}

/** A line's amount in the reporting currency; 0 when its month has no rate. */
export const convertedAmount = (l: SpendLine): number => (l.factor === null ? 0 : l.amount * l.factor);

/**
 * Lines summed into `currency` exactly as the spend page does. Lines whose
 * month has no rate are not guessed: they follow, one entry per original
 * currency, so nothing billed disappears. With every rate present the result
 * is one amount in `currency` (or nothing, without lines).
 */
export function inReportingCurrency(lines: SpendLine[], currency: string): Money[] {
  let converted = 0;
  let any = false;
  const missing = new Map<string, number>();
  for (const l of lines) {
    if (l.factor === null) missing.set(l.currency, (missing.get(l.currency) ?? 0) + l.amount);
    else {
      converted += l.amount * l.factor;
      any = true;
    }
  }
  return [
    ...(any ? [{ currency, amount: round2(converted) }] : []),
    ...[...missing].sort(([a], [b]) => a.localeCompare(b)).map(([c, amount]) => ({ currency: c, amount: round2(amount) })),
  ];
}

/** What the vendors billed, per original currency. */
export function asBilled(lines: SpendLine[]): Money[] {
  const by = new Map<string, number>();
  for (const l of lines) by.set(l.currency, (by.get(l.currency) ?? 0) + l.amount);
  return [...by].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: round2(amount) }));
}

export interface UnattributedKey {
  /** The billing key's id, or "tool:<id>" for lines billed without a key. */
  key: string;
  tool: string;
  /** The key's label or external id; "No billing key" for keyless lines. */
  label: string;
  costCenter: string;
  /** Converted into the reporting currency. */
  amount: number;
}

/**
 * One month's spend that pays for no use case, per billing key (or per
 * service, for lines billed without a key), largest first. A key whose
 * converted amount for the month is not above zero is left out, so a key
 * billed 0.00 does not count as one with spend. Alerts and insights both
 * count keys with this, so the two pages give the same number.
 */
export function unattributedKeys(lines: SpendLine[], month: string): UnattributedKey[] {
  const by = new Map<string, UnattributedKey>();
  for (const l of lines) {
    if (l.month !== month || l.useCaseId !== null) continue;
    const key = l.billingKeyId ?? `tool:${l.toolId}`;
    const row =
      by.get(key) ??
      by
        .set(key, { key, tool: l.tool, label: l.billingKeyId ? l.billingKey : "No billing key", costCenter: l.costCenter, amount: 0 })
        .get(key)!;
    row.amount += convertedAmount(l);
  }
  return [...by.values()]
    .filter((k) => k.amount > 0)
    .sort((a, b) => b.amount - a.amount || a.tool.localeCompare(b.tool) || a.label.localeCompare(b.label));
}

export async function spendOverview(sql: Sql, until: string, count: number): Promise<SpendOverview> {
  const months = monthsBack(until, count);
  const currency = await reportingCurrency(sql);
  const lines = await spendLines(sql, months[0], months[months.length - 1], currency);

  const at = new Map(months.map((m, i) => [m, i]));
  const empty = () => months.map(() => 0);
  const categories = new Map<Kind, number[]>();
  const tools = new Map<string, { row: ToolSpendRow; original: Map<string, number> }>();
  // Every live use case gets a row, so one with no attributed cost shows as such.
  const useCases = new Map<string, { label: string; byMonth: number[] }>(
    (await sql.query<{ id: string; title: string }>("select id, title from logbog.use_cases where stage <> 'retired'")).map(
      (u) => [u.id, { label: u.title, byMonth: empty() }],
    ),
  );
  const costCenters = new Map<string, number[]>();
  const byMonth = empty();
  // Keyed as before billing keys were part of the line grouping, so the list stays one entry per
  // month, tool, use case, cost center and currency.
  const unconvertedBy = new Map<string, SpendOverview["unconverted"][number]>();

  for (const l of lines) {
    const i = at.get(l.month)!;
    const tool =
      tools.get(l.toolId) ??
      tools
        .set(l.toolId, {
          row: { key: l.toolId, label: l.tool, vendor: l.vendor, kind: l.kind, byMonth: empty(), total: 0, original: [] },
          original: new Map(),
        })
        .get(l.toolId)!;
    tool.original.set(l.currency, (tool.original.get(l.currency) ?? 0) + l.amount);
    if (l.factor === null) {
      const k = [l.month, l.toolId, l.useCaseId ?? "", l.costCenter, l.currency].join("|");
      const u = unconvertedBy.get(k) ?? unconvertedBy.set(k, { month: l.month, currency: l.currency, amount: 0 }).get(k)!;
      u.amount += l.amount;
      continue;
    }
    const v = l.amount * l.factor;
    byMonth[i] += v;
    tool.row.byMonth[i] += v;
    const cat = categories.get(l.kind) ?? categories.set(l.kind, empty()).get(l.kind)!;
    cat[i] += v;
    const ucKey = l.useCaseId ?? "";
    const uc =
      useCases.get(ucKey) ?? useCases.set(ucKey, { label: l.useCase ?? "Not attributed", byMonth: empty() }).get(ucKey)!;
    uc.byMonth[i] += v;
    const cc = costCenters.get(l.costCenter) ?? costCenters.set(l.costCenter, empty()).get(l.costCenter)!;
    cc[i] += v;
  }

  const finish = (key: string, label: string, values: number[]): SpendRow => {
    const rounded = values.map(round2);
    return { key, label, byMonth: rounded, total: round2(values.reduce((a, b) => a + b, 0)) };
  };
  const byTotal = (a: SpendRow, b: SpendRow) => b.total - a.total || a.label.localeCompare(b.label);

  return {
    currency,
    months,
    byMonth: byMonth.map(round2),
    total: round2(byMonth.reduce((a, b) => a + b, 0)),
    // Fixed category order, so a category keeps its colour from page to page.
    categories: KINDS.filter((k) => categories.has(k)).map((k) => ({ ...finish(k, KIND_LABELS[k], categories.get(k)!), kind: k })),
    tools: [...tools.values()]
      .map(({ row, original }) => ({
        ...row,
        ...finish(row.key, row.label, row.byMonth),
        original: [...original]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([c, amount]) => ({ currency: c, amount: round2(amount) })),
      }))
      .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || byTotal(a, b)),
    useCases: [...useCases]
      .map(([key, u]) => finish(key || "none", u.label, u.byMonth))
      .sort((a, b) => (a.key === "none" ? 1 : b.key === "none" ? -1 : byTotal(a, b))),
    costCenters: [...costCenters]
      .map(([key, values]) => finish(key || "none", key || "Not recorded", values))
      .sort((a, b) => (a.key === "none" ? 1 : b.key === "none" ? -1 : byTotal(a, b))),
    unconverted: [...unconvertedBy.values()].map((u) => ({ ...u, amount: round2(u.amount) })),
  };
}
