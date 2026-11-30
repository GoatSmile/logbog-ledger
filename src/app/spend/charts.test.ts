import { describe, expect, it } from "vitest";

import type { Kind } from "@/lib/spend";

import { categoryOrder, donut, pairScore, sparkPoints, trends } from "./charts";

const months = ["2026-08-01", "2026-09-01", "2026-10-01"];
const cat = (kind: Kind, byMonth: number[]) => ({
  kind,
  key: kind,
  label: kind,
  byMonth,
  total: byMonth.reduce((a, b) => a + b, 0),
});

describe("category order", () => {
  it("keeps the palette order when every touching pair is clear", () => {
    const o = { months, categories: [cat("assistant", [1, 1, 1]), cat("coding", [1, 1, 1]), cat("model_api", [1, 1, 1])] };
    expect(categoryOrder(o)).toEqual(["assistant", "coding", "model_api"]);
  });

  it("never puts model APIs beside agent platforms (ΔE 1.6 in dark mode)", () => {
    // The illustrative Northwind mix: voice is absent, so the palette order would make them touch.
    const o = {
      months,
      categories: [
        cat("assistant", [5, 5, 5]),
        cat("coding", [2, 2, 2]),
        cat("model_api", [4, 4, 4]),
        cat("agent_platform", [1, 1, 1]),
        cat("automation", [1, 1, 1]),
        cat("other", [0, 1, 1]),
      ],
    };
    const order = categoryOrder(o);
    expect([...order].sort()).toEqual(o.categories.map((c) => c.kind).sort());
    const ring = [...order, order[0]];
    for (let i = 1; i < ring.length; i++) {
      // Every touching pair, around the ring too, clears the normal-vision floor and the CVD floor.
      expect(pairScore(ring[i - 1], ring[i])).toBeGreaterThanOrEqual(6);
    }
  });

  it("leaves one or two categories as they are", () => {
    expect(categoryOrder({ months, categories: [cat("model_api", [1, 1, 1]), cat("automation", [1, 0, 1])] })).toEqual([
      "model_api",
      "automation",
    ]);
  });
});

describe("donut", () => {
  it("sweeps the whole ring in proportion, with gaps", () => {
    const s = donut([cat("assistant", [3]), cat("coding", [1])].map((c) => ({ kind: c.kind, label: c.label, total: c.total })), 80, 54);
    expect(s.map((x) => x.share)).toEqual([0.75, 0.25]);
    expect(s.every((x) => x.d.startsWith("M"))).toBe(true);
  });

  it("folds past six slices into one", () => {
    const kinds: Kind[] = ["assistant", "coding", "model_api", "voice", "agent_platform", "automation", "infrastructure"];
    const s = donut(kinds.map((k, i) => ({ kind: k, label: k, total: i + 1 })), 80, 54);
    expect(s).toHaveLength(6);
    expect(s[5].key).toBe("rest");
    expect(s[5].value).toBe(1 + 2);
  });

  it("draws one category as a full ring", () => {
    const [s] = donut([{ kind: "model_api", label: "x", total: 5 }], 80, 54);
    expect(s.share).toBe(1);
    expect(s.d).toContain("Z");
  });
});

describe("trends", () => {
  it("compares the last month with the one before, in words and arrows", () => {
    const rows = [
      { key: "a", label: "A", byMonth: [0, 100, 112], total: 212 },
      { key: "b", label: "B", byMonth: [10, 50, 25], total: 85 },
      { key: "c", label: "C", byMonth: [0, 0, 30], total: 30 },
      { key: "d", label: "D", byMonth: [0, 0, 0], total: 0 },
    ];
    const t = trends(rows, months);
    expect(t.map((x) => [x.key, x.changeText])).toEqual([
      ["a", "▲ 12%"],
      ["b", "▼ 50%"],
      ["c", "new"],
    ]);
    expect(t[0].changeWords).toBe("up 12% on Sep 2026");
  });

  it("draws a sparkline from zero to the row's own top", () => {
    const p = sparkPoints([0, 5, 10], 100, 30, 4);
    expect(p[0]).toEqual({ x: 4, y: 26 });
    expect(p[2]).toEqual({ x: 96, y: 4 });
    expect(sparkPoints([0, 0], 100, 30, 4).every((q) => q.y === 26)).toBe(true);
  });
});
