import { formatMonth } from "@/lib/format";

import { TipLayer, type Tip } from "../spend/TipLayer";

const H = 200;
const LEFT = 44;
const BOTTOM = 26;
const TOP = 22;
const R = 4;

function niceMax(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 100, step: 25 };
  const rough = max / 3;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough)!;
  return { top: Math.ceil(max / step) * step, step };
}

const compact = (n: number) =>
  n >= 1000 ? `${(n / 1000).toLocaleString("en-GB", { maximumFractionDigits: 1 })}K` : n.toLocaleString("en-GB");
const whole = (n: number) => Math.round(n).toLocaleString("en-GB");

/** A column with a 4px rounded top and a square base. */
function roundedTop(x: number, y: number, w: number, h: number): string {
  const r = Math.min(R, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

/**
 * The AI bill per month: one series, so no legend. Past months in a light
 * step of the accent, the current month in the accent itself and labelled;
 * every column has a hover and focus tooltip with the month on month change.
 */
export function BillChart({
  months,
  byMonth,
  currency,
  width: W = 520,
  className = "",
}: {
  months: string[];
  byMonth: number[];
  currency: string;
  width?: number;
  className?: string;
}) {
  const narrow = W < 420;
  const { top, step } = niceMax(Math.max(...byMonth));
  const plotH = H - TOP - BOTTOM;
  const band = (W - LEFT) / months.length;
  const bar = Math.min(36, band * 0.56);
  const y = (v: number) => TOP + plotH - (v / top) * plotH;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const last = months.length - 1;

  const tips: Record<string, Tip> = Object.fromEntries(
    months.map((m, i) => {
      const prev = i > 0 ? byMonth[i - 1] : 0;
      const change = prev > 0 ? Math.round(((byMonth[i] - prev) / prev) * 100) : null;
      return [
        `bill-${i}`,
        {
          title: formatMonth(m) + (i === last ? " (so far)" : ""),
          rows: [
            { label: "AI bill", value: `${currency} ${whole(byMonth[i])}`, strong: true },
            ...(change === null ? [] : [{ label: `vs ${formatMonth(months[i - 1])}`, value: `${change > 0 ? "+" : ""}${change}%` }]),
          ],
        },
      ];
    }),
  );

  return (
    <TipLayer tips={tips} className={className}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full"
        role="img"
        aria-label={`AI bill per month in ${currency}: ${months.map((m, i) => `${formatMonth(m)} ${whole(byMonth[i])}`).join(", ")}.`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={LEFT} x2={W} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} />
            <text x={LEFT - 8} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--muted)">
              {compact(t)}
            </text>
          </g>
        ))}
        {months.map((m, i) => {
          const x = LEFT + band * i + (band - bar) / 2;
          const h = y(0) - y(byMonth[i]);
          const current = i === last;
          return (
            <g key={m} data-tip={`bill-${i}`} tabIndex={0} aria-label={`${formatMonth(m)}: ${currency} ${whole(byMonth[i])}`}>
              <rect x={LEFT + band * i} y={TOP} width={band} height={plotH} fill="transparent" />
              {h > 0 && (
                <path
                  d={roundedTop(x, y(byMonth[i]), bar, h)}
                  fill={current ? "var(--accent)" : "color-mix(in srgb, var(--accent) 40%, var(--card))"}
                />
              )}
              {current && byMonth[i] > 0 && (
                <text x={x + bar / 2} y={y(byMonth[i]) - 7} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--fg)">
                  {whole(byMonth[i])}
                </text>
              )}
              <text x={x + bar / 2} y={H - 8} textAnchor="middle" fontSize={11} fill="var(--muted)">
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
