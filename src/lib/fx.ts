/**
 * Exchange rates for showing spend in one currency: the ECB's monthly average
 * reference rates, quoted as units of a currency per 1 EUR. A cost line keeps
 * its original amount and currency; conversion happens only when it is read.
 *
 * Source: ECB Data Portal, series EXR.M.<CUR>.EUR.SP00.A
 * (https://data.ecb.europa.eu/data/datasets/EXR). The current month's average
 * covers the days published so far and settles when the month ends.
 */
import type { Sql } from "./db";
import type { FetchLike } from "./importers/types";

export const ECB_SOURCE = "ECB monthly average";

export interface FxRate {
  month: string; // YYYY-MM-01
  currency: string;
  perEur: number;
}

/** Monthly average rates for `currencies` from `from` to `to` (both "YYYY-MM"). */
export async function fetchEcbRates(currencies: string[], from: string, to: string, fetch: FetchLike): Promise<FxRate[]> {
  const wanted = currencies.map((c) => c.toUpperCase()).filter((c) => c !== "EUR");
  if (wanted.length === 0) return [];
  const url =
    `https://data-api.ecb.europa.eu/service/data/EXR/M.${wanted.join("+")}.EUR.SP00.A` +
    `?startPeriod=${from}&endPeriod=${to}&format=csvdata`;
  const res = await fetch(url, { headers: { accept: "text/csv" } });
  if (!res.ok) throw new Error(`ECB rates: HTTP ${res.status}`);
  const [header, ...rows] = (await res.text()).trim().split(/\r?\n/).map((l) => l.split(","));
  const col = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`ECB rates: no ${name} column`);
    return i;
  };
  const [cur, period, value] = [col("CURRENCY"), col("TIME_PERIOD"), col("OBS_VALUE")];
  return rows
    .filter((r) => r[value] !== "")
    .map((r) => ({ month: `${r[period]}-01`, currency: r[cur], perEur: Number(r[value]) }));
}

/** Owner role only: logbog_app can read the rates but not write them. */
export async function saveRates(sql: Sql, rates: FxRate[], source: string = ECB_SOURCE): Promise<void> {
  for (const r of rates) {
    await sql.query(
      `insert into logbog.fx_rates (month, currency, per_eur, source) values ($1, $2, $3, $4)
       on conflict (month, currency) do update set per_eur = excluded.per_eur, source = excluded.source, fetched_at = now()`,
      [r.month, r.currency, r.perEur, source],
    );
  }
}
