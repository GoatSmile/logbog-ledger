import type { Money } from "./ledger";

/** "USD 194.40 · EUR 20.00", or an en dash when there is no cost. */
export function formatMoney(costs: Money[]): string {
  if (costs.length === 0) return "–";
  return costs
    .map((c) => `${c.currency} ${c.amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
    .join(" · ");
}

/** "2026-10-01" → "Oct 2026". */
export function formatMonth(month: string): string {
  return new Date(`${month.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
