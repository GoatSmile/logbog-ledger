import Link from "next/link";

import { formatMonth } from "@/lib/format";
import type { SpendOverview } from "@/lib/spend";

import { sparkPoints, trends } from "./charts";
import { TipLayer, type Tip } from "./TipLayer";

const SW = 120;
const SH = 36;

const amount = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: 0 });

/**
 * One small card per use case with cost: six months as a sparkline (each on
 * its own scale from zero; the shape is the point, the number beside it is
 * the value) and last month against the month before, as an arrow and words.
 */
export function UseCaseTrends({ o, toDate }: { o: SpendOverview; toDate: boolean }) {
  // A use case with no cost in either of the last two months has nothing to compare: no tile.
  const rows = trends(o.useCases, o.months).filter((t) => t.last > 0 || t.previous > 0);
  if (rows.length === 0) return null;
  const last = formatMonth(o.months[o.months.length - 1]);
  const prev = o.months.length >= 2 ? formatMonth(o.months[o.months.length - 2]) : "";
  const tips: Record<string, Tip> = Object.fromEntries(
    rows.map((t) => [
      `trend-${t.key}`,
      {
        title: t.label,
        rows: o.months.map((m, i) => ({
          label: formatMonth(m),
          value: `${o.currency} ${amount(t.byMonth[i])}`,
          strong: i === o.months.length - 1,
        })),
        note: t.changeWords,
      },
    ]),
  );
  const hidden = o.useCases.length - rows.length;

  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Trend by use case</h2>
      <p className="text-sm text-[var(--muted)]">
        {last}
        {toDate ? " so far" : ""} against {prev}, and the last {o.months.length} months.
        {hidden > 0 ? ` ${hidden} use case${hidden === 1 ? "" : "s"} with no cost in ${prev} or ${last} left out.` : ""}
      </p>
      <TipLayer tips={tips}>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((t) => {
            const pts = sparkPoints(t.byMonth, SW, SH);
            const end = pts[pts.length - 1];
            return (
              <li key={t.key} className="rounded border border-[var(--line)] bg-[var(--card)] p-3">
                <div className="truncate text-sm font-medium" title={t.label}>
                  {t.key === "none" ? t.label : <Link href={`/use-cases/${t.key}`} className="hover:underline">{t.label}</Link>}
                </div>
                <div className="mt-2 flex items-end justify-between gap-3">
                  <div>
                    <div className="text-lg font-semibold">
                      {o.currency} {amount(t.last)}
                    </div>
                    <div className="text-xs text-[var(--muted)]">
                      <span aria-hidden="true">{t.changeText}</span>
                      <span className="sr-only">{t.changeWords}</span>
                      <span aria-hidden="true">{t.change !== null || t.last > 0 ? ` vs ${prev}` : ""}</span>
                    </div>
                  </div>
                  <svg
                    viewBox={`0 0 ${SW} ${SH}`}
                    width={SW}
                    height={SH}
                    className="shrink-0 overflow-visible"
                    data-tip={`trend-${t.key}`}
                    tabIndex={0}
                    role="img"
                    aria-label={`${t.label}, ${o.months.length} months: ${t.byMonth.map((v) => amount(v)).join(", ")} ${o.currency}`}
                  >
                    <rect width={SW} height={SH} fill="transparent" />
                    <line x1={0} x2={SW} y1={SH - 4} y2={SH - 4} stroke="var(--grid)" strokeWidth={1} />
                    <polyline
                      points={pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                      fill="none"
                      stroke="var(--muted)"
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                    <circle cx={end.x} cy={end.y} r={4} fill="var(--accent)" stroke="var(--card)" strokeWidth={2} />
                  </svg>
                </div>
              </li>
            );
          })}
        </ul>
      </TipLayer>
    </section>
  );
}
