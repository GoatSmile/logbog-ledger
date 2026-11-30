import { formatMoney } from "@/lib/format";
import type { Money } from "@/lib/ledger";

/**
 * An amount in the reporting currency, with what the vendor billed as small
 * secondary text when that was another currency. Lines whose month has no
 * rate stay in their own currency in `costs` (never guessed).
 */
export function Cost({ costs, billed = [] }: { costs: Money[]; billed?: Money[] }) {
  const main = costs[0]?.currency;
  const foreign = billed.some((b) => b.currency !== main);
  return (
    <>
      {formatMoney(costs)}
      {foreign && <span className="block text-xs text-[var(--muted)]">billed {formatMoney(billed)}</span>}
    </>
  );
}
