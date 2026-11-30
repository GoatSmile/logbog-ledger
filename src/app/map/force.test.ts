import { describe, expect, it } from "vitest";

import type { EstateGraph, GraphNode } from "@/lib/graph";

import { boundsOf, layoutGraph, radiusFor } from "./force";

const n = (id: string, type: GraphNode["type"], cost: number | null): GraphNode => ({
  id,
  type,
  label: id,
  href: "/",
  size: cost ?? 1,
  cost,
  status: null,
  inactive: false,
  meta: {},
});

const graph: EstateGraph = {
  currency: "DKK",
  month: "2026-10-01",
  unconverted: 0,
  nodes: [
    n("uc1", "use_case", 1000),
    n("uc2", "use_case", 10),
    n("a1", "agent", 900),
    n("t1", "tool", 1200),
    n("c1", "connector", null),
    n("cc", "cost_center", 1200),
    n("p", "person", null),
    n("lonely", "tool", 0),
  ],
  edges: [
    { source: "uc1", target: "a1", kind: "runs" },
    { source: "a1", target: "t1", kind: "uses" },
    { source: "a1", target: "c1", kind: "connects" },
    { source: "cc", target: "a1", kind: "pays" },
    { source: "p", target: "uc1", kind: "owns" },
    { source: "p", target: "uc2", kind: "owns" },
  ],
};

describe("map layout", () => {
  it("sizes by cost (area), with fixed sizes for connectors and people", () => {
    expect(radiusFor(graph.nodes[3], 1200)).toBe(28);
    expect(radiusFor(graph.nodes[4], 1200)).toBe(6);
    expect(radiusFor(graph.nodes[7], 1200)).toBe(6);
    expect(radiusFor(graph.nodes[1], 1200)).toBeLessThan(radiusFor(graph.nodes[0], 1200));
  });

  it("is deterministic and keeps nodes from overlapping", () => {
    const a = layoutGraph(graph);
    const b = layoutGraph(graph);
    expect(a.map((x) => [x.x, x.y])).toEqual(b.map((x) => [x.x, x.y]));
    for (let i = 0; i < a.length; i++) {
      for (let j = i + 1; j < a.length; j++) {
        const d = Math.hypot(a[i].x - a[j].x, a[i].y - a[j].y);
        expect(d).toBeGreaterThan(a[i].r + a[j].r);
      }
    }
    // Linked nodes end up closer than the unlinked one.
    const at = (id: string) => a.find((x) => x.id === id)!;
    const dist = (p: string, q: string) => Math.hypot(at(p).x - at(q).x, at(p).y - at(q).y);
    expect(dist("uc1", "a1")).toBeLessThan(dist("uc1", "lonely"));
    const box = boundsOf(a);
    for (const x of a) {
      expect(x.x - x.r).toBeGreaterThan(box.x);
      expect(x.y + x.r).toBeLessThan(box.y + box.h);
    }
  });

  it("copes with an empty estate", () => {
    expect(layoutGraph({ ...graph, nodes: [], edges: [] })).toEqual([]);
    expect(boundsOf([]).w).toBeGreaterThan(0);
  });
});
