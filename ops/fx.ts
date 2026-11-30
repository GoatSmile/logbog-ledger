/**
 * Fetches ECB monthly average rates into logbog.fx_rates, for every currency
 * the ledger holds cost in and every tenant reports in.
 *
 *   npm run fx -- --from 2026-05 --to 2026-10
 *
 * With LOGBOG_DB=pglite, stop `npm run dev` first (one process per data folder).
 */
import { asSystem, openDriver } from "../src/lib/db";
import { fetchEcbRates, saveRates } from "../src/lib/fx";
import type { FetchLike } from "../src/lib/importers/types";
import { loadEnvLocal } from "./lib/env";

async function main(): Promise<void> {
  loadEnvLocal();
  const a = Object.fromEntries(process.argv.slice(2).join(" ").split("--").filter(Boolean).map((s) => s.trim().split(/\s+/)));
  if (!/^\d{4}-\d{2}$/.test(a.from ?? "") || !/^\d{4}-\d{2}$/.test(a.to ?? "")) {
    throw new Error("usage: npm run fx -- --from YYYY-MM --to YYYY-MM");
  }
  const driver = await openDriver();
  try {
    await asSystem(driver, async (sql) => {
      const rows = await sql.query<{ currency: string }>(
        `select distinct currency from logbog.cost_lines
         union select reporting_currency from logbog.tenants`,
      );
      const currencies = rows.map((r) => r.currency.trim());
      const rates = await fetchEcbRates(currencies, a.from, a.to, fetch as unknown as FetchLike);
      await saveRates(sql, rates);
      for (const r of rates) console.log(`${r.month.slice(0, 7)}  1 EUR = ${r.perEur} ${r.currency}`);
      console.log(`saved ${rates.length} rates for ${currencies.filter((c) => c !== "EUR").join(", ") || "no currency"}`);
    });
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
