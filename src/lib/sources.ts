/**
 * Where each figure comes from: per service, whether its cost was read from
 * the vendor's API, typed in from invoices (a spend file), or is an
 * illustrative sample; how much money each kind of source accounts for, in
 * the reporting currency; and for API imports, the provenance of the latest
 * fetch per month (request, records read, SHA-256 of the response).
 */
import type { Sql } from "./db";
import { reportingCurrency, spendLines } from "./spend";

export type SourceKind = "api" | "invoice" | "sample";

export function sourceKind(source: string): SourceKind {
  if (source === "sample") return "sample";
  if (source === "csv" || source === "manual") return "invoice";
  return "api";
}

export const SOURCE_LABELS: Record<SourceKind, string> = {
  api: "Vendor API",
  invoice: "Invoice (entered)",
  sample: "Illustrative",
};

export interface SourceFetch {
  month: string; // YYYY-MM
  importer: string;
  endpoint: string;
  records: number | null;
  sha256: string | null;
  fetchedAt: string | null;
  lines: number;
}

export interface ServiceSource {
  service: string;
  vendor: string;
  kinds: SourceKind[];
  months: string[]; // YYYY-MM with cost
  /** All of the service's cost, in the reporting currency. */
  amount: number;
  fetches: SourceFetch[]; // newest month first
}

export interface SourcesSummary {
  services: ServiceSource[];
  /** Cost lines per kind of source, for "how much of this is from APIs". */
  lineCounts: Record<SourceKind, number>;
  /** Money per kind of source, in `currency`, each month at its own rate (as on Spend). */
  amounts: Record<SourceKind, number>;
  currency: string;
  /** Cost lines left out of `amounts` for want of an exchange rate. */
  unconvertedLines: number;
}

export async function dataSources(sql: Sql): Promise<SourcesSummary> {
  const lines = await sql.query<{
    service: string;
    vendor: string;
    source: string;
    month: string;
    currency: string;
    amount: number;
    n: number;
  }>(
    `select t.name as service, t.vendor, cl.source, to_char(cl.month, 'YYYY-MM') as month, cl.currency,
            sum(cl.amount)::float8 as amount, count(*)::int as n
       from logbog.cost_lines cl join logbog.tools t on t.id = cl.tool_id
      group by t.name, t.vendor, cl.source, cl.month, cl.currency`,
  );
  // Conversion comes from spendLines, so this page and Spend use the same rate for a month and currency.
  const currency = await reportingCurrency(sql);
  const months = lines.map((l) => l.month).sort();
  const factors = new Map<string, number | null>();
  if (months.length > 0)
    for (const l of await spendLines(sql, `${months[0]}-01`, `${months[months.length - 1]}-01`, currency))
      factors.set(`${l.month.slice(0, 7)}|${l.currency}`, l.factor);
  const runs = await sql.query<SourceFetch & { service: string }>(
    `select distinct on (r.tool_id, r.month, r.importer)
            t.name as service, to_char(r.month, 'YYYY-MM') as month, r.importer, r.endpoint, r.records,
            r.response_sha256 as sha256,
            to_char(coalesce(r.fetched_at, r.ran_at) at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as "fetchedAt",
            r.line_count as lines
       from logbog.import_runs r join logbog.tools t on t.id = r.tool_id
      where r.error is null and r.importer not in ('csv', 'sample', 'manual')
      order by r.tool_id, r.month, r.importer, r.ran_at desc`,
  );

  const byService = new Map<string, ServiceSource>();
  const lineCounts: Record<SourceKind, number> = { api: 0, invoice: 0, sample: 0 };
  const amounts: Record<SourceKind, number> = { api: 0, invoice: 0, sample: 0 };
  let unconvertedLines = 0;
  for (const l of lines) {
    const s =
      byService.get(l.service) ??
      byService
        .set(l.service, { service: l.service, vendor: l.vendor, kinds: [], months: [], amount: 0, fetches: [] })
        .get(l.service)!;
    const kind = sourceKind(l.source);
    if (!s.kinds.includes(kind)) s.kinds.push(kind);
    if (!s.months.includes(l.month)) s.months.push(l.month);
    lineCounts[kind] += l.n;
    const factor = factors.get(`${l.month}|${l.currency}`) ?? null;
    if (factor === null) unconvertedLines += l.n;
    else {
      amounts[kind] += l.amount * factor;
      s.amount += l.amount * factor;
    }
  }
  for (const r of runs) {
    const { service, ...fetch } = r;
    byService.get(service)?.fetches.push(fetch);
  }
  const order: SourceKind[] = ["api", "invoice", "sample"];
  const services = [...byService.values()].map((s) => ({
    ...s,
    amount: round2(s.amount),
    kinds: s.kinds.sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    months: s.months.sort(),
    fetches: s.fetches.sort((a, b) => b.month.localeCompare(a.month)),
  }));
  services.sort((a, b) => order.indexOf(a.kinds[0]) - order.indexOf(b.kinds[0]) || a.service.localeCompare(b.service));
  return {
    services,
    lineCounts,
    amounts: { api: round2(amounts.api), invoice: round2(amounts.invoice), sample: round2(amounts.sample) },
    currency,
    unconvertedLines,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
