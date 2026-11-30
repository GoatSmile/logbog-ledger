/**
 * Helpers for the Spend page's charts: the order categories are stacked and
 * ringed in, donut geometry and per-use-case trends. Pure functions over
 * spendOverview's result; spendOverview itself stays as it is.
 */
import { formatMonth } from "@/lib/format";
import { KINDS, type Kind, type SpendOverview, type SpendRow } from "@/lib/spend";

/**
 * How far apart two category colours are (globals.css, --cat-*), worst case
 * over light and dark mode: [colour-vision-deficiency ΔE, normal-vision ΔE],
 * OKLab ×100, protan and deutan simulated (Machado 2009). Computed with the
 * dataviz skill's validate_palette.js on 31 Oct 2026. "rest" is the neutral
 * --muted used for folded categories. Targets: CVD ≥ 8 (≥ 6 only with a
 * second cue: the 2px gaps, legend and tooltip all apply here), normal ≥ 15.
 *
 * Neighbours in the fixed palette order all pass; categories that are absent
 * make non-neighbours touch (model APIs beside agent platforms is ΔE 1.6 in
 * dark mode), so the order is chosen per page instead of always KINDS order.
 */
const PAIRS: Record<string, [number, number]> = {
  "assistant|coding": [24.7, 31.8], "assistant|model_api": [19.6, 20.9], "assistant|voice": [27.4, 30.7],
  "assistant|agent_platform": [13, 26.5], "assistant|automation": [26.5, 29], "assistant|infrastructure": [1.9, 9.8],
  "assistant|other": [19.2, 29], "coding|model_api": [9.2, 26.5], "coding|voice": [4.8, 10.6],
  "coding|agent_platform": [10.5, 11.6], "coding|automation": [2.7, 29], "coding|infrastructure": [26, 27],
  "coding|other": [5.6, 7.1], "model_api|voice": [8.4, 19.8], "model_api|agent_platform": [1.6, 28.3],
  "model_api|automation": [11.5, 11.9], "model_api|infrastructure": [17.3, 24.6], "model_api|other": [6.5, 27.5],
  "voice|agent_platform": [13.2, 19.3], "voice|automation": [6.9, 23.3], "voice|infrastructure": [27.3, 27.5],
  "voice|other": [6.7, 13], "agent_platform|automation": [13, 34.5], "agent_platform|infrastructure": [16, 19.7],
  "agent_platform|other": [7.5, 7.8], "automation|infrastructure": [26.9, 34], "automation|other": [7.2, 32.6],
  "infrastructure|other": [19.5, 22.5], "assistant|rest": [16.4, 17.5], "coding|rest": [10.1, 18.9],
  "model_api|rest": [7.2, 16.2], "voice|rest": [13.7, 14.2], "agent_platform|rest": [8.6, 19.1],
  "automation|rest": [9.3, 18.1], "infrastructure|rest": [15.5, 15.8], "other|rest": [5.1, 15.8],
};
const CVD_TARGET = 8;
const NORMAL_FLOOR = 15;

type Slot = Kind | "rest";
const SLOTS: Slot[] = [...KINDS, "rest"];

/** One number per pair: the CVD distance, pushed below zero when normal vision fails too. */
export function pairScore(a: Slot, b: Slot): number {
  if (a === b) return 0;
  const [x, y] = SLOTS.indexOf(a) < SLOTS.indexOf(b) ? [a, b] : [b, a];
  const [cvd, normal] = PAIRS[`${x}|${y}`];
  return normal >= NORMAL_FLOOR ? cvd : cvd - 100;
}

function worstAdjacent(seq: Slot[], ring: boolean): number {
  let worst = Infinity;
  for (let i = 1; i < seq.length; i++) worst = Math.min(worst, pairScore(seq[i - 1], seq[i]));
  if (ring && seq.length >= 3) worst = Math.min(worst, pairScore(seq[seq.length - 1], seq[0]));
  return worst;
}

function* permutations<T>(items: T[]): Generator<T[]> {
  if (items.length <= 1) {
    yield items;
    return;
  }
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) yield [items[i], ...p];
  }
}

/**
 * The order to stack (bottom to top), ring (clockwise from 12) and list the
 * categories in. Keeps the palette's own order when every pair that touches
 * clears the target, in every month's column and around the ring; otherwise
 * the first order (closest to the palette's) whose worst touching pair is
 * best.
 */
export function categoryOrder(o: Pick<SpendOverview, "categories" | "months">): Kind[] {
  const kinds = o.categories.map((c) => c.kind);
  if (kinds.length <= 2) return kinds;
  const value = new Map(o.categories.map((c) => [c.kind, c]));
  const score = (p: Kind[]) => {
    let worst = worstAdjacent(p, true);
    for (let m = 0; m < o.months.length; m++) {
      worst = Math.min(worst, worstAdjacent(p.filter((k) => value.get(k)!.byMonth[m] > 0), false));
    }
    return worst;
  };
  let best = kinds;
  let bestScore = -Infinity;
  for (const p of permutations(kinds)) {
    const s = score(p);
    if (s > bestScore) {
      best = p;
      bestScore = s;
      if (s >= CVD_TARGET) break;
    }
  }
  return best;
}

// Donut --------------------------------------------------------------------

export interface DonutSegment {
  key: Slot;
  label: string;
  value: number;
  share: number;
  /** SVG path, centred on 0,0. Empty when the slice is too thin to draw. */
  d: string;
}

const MAX_SLICES = 6;

/** Slices in the given order; past six, the smallest fold into one neutral slice. */
export function donut(
  rows: { kind: Kind; label: string; total: number }[],
  outer: number,
  inner: number,
  gapPx = 2,
): DonutSegment[] {
  const total = rows.reduce((a, r) => a + r.total, 0);
  if (total <= 0) return [];
  let slices: { key: Slot; label: string; value: number }[] = rows
    .filter((r) => r.total > 0)
    .map((r) => ({ key: r.kind, label: r.label, value: r.total }));
  if (slices.length > MAX_SLICES) {
    const keep = new Set([...slices].sort((a, b) => b.value - a.value).slice(0, MAX_SLICES - 1).map((s) => s.key));
    const folded = slices.filter((s) => !keep.has(s.key));
    slices = [
      ...slices.filter((s) => keep.has(s.key)),
      { key: "rest", label: `${folded.length} smaller categories`, value: folded.reduce((a, s) => a + s.value, 0) },
    ];
  }
  const pad = gapPx / ((outer + inner) / 2);
  let a = -Math.PI / 2;
  return slices.map((s) => {
    const sweep = (s.value / total) * Math.PI * 2;
    const a0 = a + (slices.length > 1 ? pad / 2 : 0);
    const a1 = a + sweep - (slices.length > 1 ? pad / 2 : 0);
    a += sweep;
    return { ...s, share: s.value / total, d: a1 - a0 > 0.002 ? arc(a0, a1, outer, inner) : "" };
  });
}

function arc(a0: number, a1: number, R: number, r: number): string {
  // A full ring needs two halves: one arc cannot start and end at the same point.
  if (a1 - a0 >= Math.PI * 2 - 1e-6) {
    return `M0,${-R}A${R},${R} 0 1 1 0,${R}A${R},${R} 0 1 1 0,${-R}ZM0,${-r}A${r},${r} 0 1 0 0,${r}A${r},${r} 0 1 0 0,${-r}Z`;
  }
  const p = (rad: number, ang: number) => `${(rad * Math.cos(ang)).toFixed(2)},${(rad * Math.sin(ang)).toFixed(2)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(R, a0)}A${R},${R} 0 ${large} 1 ${p(R, a1)}L${p(r, a1)}A${r},${r} 0 ${large} 0 ${p(r, a0)}Z`;
}

// Trends -------------------------------------------------------------------

export interface Trend {
  key: string;
  label: string;
  byMonth: number[];
  last: number;
  previous: number;
  /** Change last month vs the one before, as a fraction; null when there was nothing before. */
  change: number | null;
  /** "▲ 12%", "▼ 4%", "new", "no change". */
  changeText: string;
  /** Words for a screen reader and the tooltip: "up 12% on Sep 2026". */
  changeWords: string;
}

export function trends(rows: SpendRow[], months: string[]): Trend[] {
  const prevLabel = months.length >= 2 ? formatMonth(months[months.length - 2]) : "";
  return rows
    .filter((r) => r.total > 0)
    .map((r) => {
      const last = r.byMonth[r.byMonth.length - 1] ?? 0;
      const previous = r.byMonth[r.byMonth.length - 2] ?? 0;
      const change = previous > 0 ? (last - previous) / previous : null;
      const pct = change === null ? 0 : Math.round(Math.abs(change) * 100);
      const changeText =
        change === null ? (last > 0 ? "new" : "–") : pct === 0 ? "no change" : `${change > 0 ? "▲" : "▼"} ${pct}%`;
      const changeWords =
        change === null
          ? last > 0
            ? `new since ${prevLabel}`
            : `no cost in ${prevLabel} or since`
          : pct === 0
            ? `about the same as ${prevLabel}`
            : `${change > 0 ? "up" : "down"} ${pct}% on ${prevLabel}`;
      return { key: r.key, label: r.label, byMonth: r.byMonth, last, previous, change, changeText, changeWords };
    });
}

/** Points for a sparkline from zero to the row's own maximum. */
export function sparkPoints(values: number[], w: number, h: number, pad = 4): { x: number; y: number }[] {
  const max = Math.max(...values, 0);
  const step = values.length > 1 ? (w - 2 * pad) / (values.length - 1) : 0;
  return values.map((v, i) => ({
    x: pad + i * step,
    y: max > 0 ? h - pad - (v / max) * (h - 2 * pad) : h - pad,
  }));
}
