import { formatMonth } from "@/lib/format";
import type { Kind, SpendOverview } from "@/lib/spend";

import { TipLayer, type Tip } from "./TipLayer";

const H = 260;
const LEFT = 52;
const BOTTOM = 28;
const TOP = 20;
const BAR = 24;
const GAP = 2;
const R = 4;

function niceMax(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 100, step: 25 };
  const rough = max / 4;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough)!;
  return { top: Math.ceil(max / step) * step, step };
}

const compact = (n: number) =>
  n >= 1000 ? `${(n / 1000).toLocaleString("en-GB", { maximumFractionDigits: 1 })}K` : n.toLocaleString("en-GB");
const money = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 0 });

/** A column with a 4px rounded top and a square base. */
function roundedTop(x: number, y: number, w: number, h: number): string {
  const r = Math.min(R, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

/**
 * Stacked columns: one per month, one segment per category, stacked bottom
 * to top in `order` (charts.ts, categoryOrder). Each month's band is one
 * hover and focus target with the whole month in its tooltip.
 */
export function SpendChart({
  o,
  order,
  width: W = 640,
  className = "",
}: {
  o: SpendOverview;
  order: Kind[];
  /** viewBox width: 640 on wider screens, about 360 on a phone so the 11px text stays 11px. */
  width?: number;
  className?: string;
}) {
  const narrow = W < 500;
  const { top, step } = niceMax(Math.max(...o.byMonth));
  const plotH = H - TOP - BOTTOM;
  const band = (W - LEFT) / o.months.length;
  const y = (v: number) => TOP + plotH - (v / top) * plotH;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const cats = order.map((k) => o.categories.find((c) => c.kind === k)!);

  const tips: Record<string, Tip> = Object.fromEntries(
    o.months.map((m, i) => [
      `month-${i}`,
      {
        title: formatMonth(m),
        rows: [
          // Top of the stack first, as it reads on screen.
          ...[...cats]
            .reverse()
            .filter((c) => c.byMonth[i] > 0)
            .map((c) => ({ label: c.label, value: `${o.currency} ${money(c.byMonth[i])}`, color: `var(--cat-${c.kind})` })),
          { label: "Total", value: `${o.currency} ${money(o.byMonth[i])}`, strong: true },
        ],
      },
    ]),
  );

  return (
    <TipLayer tips={tips} className={className}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`AI spend per month in ${o.currency}, by category. The same numbers are in the table By service.`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} />
            <text x={LEFT - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)" className="tabular-nums">
              {compact(t)}
            </text>
          </g>
        ))}
        {o.months.map((m, i) => {
          const x = LEFT + band * i + (band - BAR) / 2;
          const segments = cats.map((c) => ({ kind: c.kind, v: c.byMonth[i] })).filter((s) => s.v > 0);
          let base = 0;
          return (
            <g key={m} data-tip={`month-${i}`} tabIndex={0} aria-label={`${formatMonth(m)}: ${o.currency} ${money(o.byMonth[i])}`}>
              {/* The hit target is the whole band, not only the painted column. */}
              <rect x={LEFT + band * i} y={TOP} width={band} height={plotH} fill="transparent" />
              {segments.map((s, j) => {
                const y0 = y(base);
                base += s.v;
                const y1 = y(base);
                const last = j === segments.length - 1;
                const h = Math.max(0, y0 - y1 - (j > 0 ? GAP : 0));
                const d = last ? roundedTop(x, y1, BAR, h) : `M${x},${y1} h${BAR} v${h} h${-BAR} Z`;
                return <path key={s.kind} d={d} fill={`var(--cat-${s.kind})`} />;
              })}
              {o.byMonth[i] > 0 && (
                <text x={x + BAR / 2} y={y(o.byMonth[i]) - 6} textAnchor="middle" fontSize={11} fill="var(--fg)" className="tabular-nums">
                  {Math.round(o.byMonth[i]).toLocaleString("en-GB")}
                </text>
              )}
              <text x={x + BAR / 2} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">
                {narrow ? formatMonth(m).slice(0, 3) : formatMonth(m)}
              </text>
            </g>
          );
        })}
        <line x1={LEFT} x2={W} y1={y(0)} y2={y(0)} stroke="var(--muted)" strokeWidth={1} />
      </svg>
    </TipLayer>
  );
}
