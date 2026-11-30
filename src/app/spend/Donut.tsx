import type { Kind, SpendOverview } from "@/lib/spend";

import { donut } from "./charts";
import { TipLayer, type Tip } from "./TipLayer";

const OUTER = 80;
const INNER = 54;

const amount = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 0 });
const pct = (share: number) => (share > 0 && share < 0.005 ? "<1%" : `${Math.round(share * 100)}%`);
const fill = (key: string) => (key === "rest" ? "var(--muted)" : `var(--cat-${key})`);

/**
 * Share of the period's spend by category: a thin ring beside its legend.
 * The legend carries every amount and share, so the ring is never the only
 * place to read them; two categories or fewer get the legend alone (a
 * two-slice ring says less than the two numbers).
 */
export function CategoryDonut({ o, order }: { o: SpendOverview; order: Kind[] }) {
  const rows = order.map((k) => o.categories.find((c) => c.kind === k)!);
  const segments = rows.length >= 3 ? donut(rows, OUTER, INNER) : [];
  const tips: Record<string, Tip> = Object.fromEntries(
    segments.map((s) => [
      `cat-${s.key}`,
      {
        title: s.label,
        rows: [
          { label: "Spend", value: `${o.currency} ${amount(s.value)}`, color: fill(s.key), strong: true },
          { label: "Share", value: pct(s.share) },
        ],
        note: `${o.months.length} months`,
      },
    ]),
  );

  return (
    <TipLayer tips={tips} className="flex flex-col items-center gap-5 sm:flex-row lg:flex-col">
      {segments.length > 0 && (
        <svg
          viewBox={`${-OUTER - 2} ${-OUTER - 2} ${2 * OUTER + 4} ${2 * OUTER + 4}`}
          className="w-44 shrink-0"
          role="img"
          aria-label={`Share of spend by category. The amounts are in the list beside it.`}
        >
          {segments.map(
            (s) =>
              s.d && (
                <path
                  key={s.key}
                  d={s.d}
                  fill={fill(s.key)}
                  fillRule="evenodd"
                  data-tip={`cat-${s.key}`}
                  tabIndex={0}
                  aria-label={`${s.label}: ${o.currency} ${amount(s.value)}, ${pct(s.share)}`}
                />
              ),
          )}
          <text y={-2} textAnchor="middle" fontSize={15} fontWeight={600} fill="var(--fg)">
            {o.currency} {o.total >= 10000 ? `${amount(o.total / 1000)}K` : amount(o.total)}
          </text>
          <text y={15} textAnchor="middle" fontSize={11} fill="var(--muted)">
            {o.months.length} months
          </text>
        </svg>
      )}
      <ul className="w-full min-w-0 flex-1 space-y-2.5">
        {rows.map((c) => (
          <li key={c.kind} className="flex items-center gap-3 text-sm">
            <span className="inline-block size-2.5 shrink-0 rounded-sm" style={{ background: `var(--cat-${c.kind})` }} />
            <span className="min-w-0 flex-1">{c.label}</span>
            <span className="whitespace-nowrap tabular-nums font-medium">
              {o.currency} {amount(c.total)}
            </span>
            <span className="w-10 text-right tabular-nums text-[var(--muted)]">{pct(o.total ? c.total / o.total : 0)}</span>
          </li>
        ))}
      </ul>
    </TipLayer>
  );
}
