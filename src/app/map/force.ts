/**
 * A small force-directed layout for the Map, in the manner of d3-force
 * (velocity Verlet with decaying alpha): springs along edges, every node
 * pushing every other away, a weak pull to the centre so loose nodes stay in
 * view, and collision so circles never overlap. O(n²) per tick, which is
 * nothing at the size of an AI estate (tens of nodes).
 *
 * Pure and deterministic: the server runs it to completion for a static first
 * render, the browser keeps ticking it while a node is dragged.
 */
import type { EstateGraph, GraphNode } from "@/lib/graph";

export interface SimNode {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Pinned position while dragged. */
  fx: number | null;
  fy: number | null;
  r: number;
}

interface SimLink {
  s: number;
  t: number;
  distance: number;
  strength: number;
  bias: number;
}

export interface LaidOutNode extends GraphNode {
  x: number;
  y: number;
  r: number;
}

const R_MIN = 5;
const R_MAX = 28;

/** Area follows cost, so a node twice as expensive has twice the ink. */
export function radiusFor(n: GraphNode, maxCost: number): number {
  if (n.type === "connector") return 6;
  if (n.type === "person") return 5.5;
  if (!maxCost || !n.cost) return R_MIN + 1;
  return R_MIN + (R_MAX - R_MIN) * Math.sqrt(n.cost / maxCost);
}

export class Simulation {
  alpha = 1;
  alphaMin = 0.001;
  alphaDecay = 1 - Math.pow(0.001, 1 / 300);
  alphaTarget = 0;
  velocityDecay = 0.4;
  /** Pull to the centre per axis; a stronger vertical pull gives a landscape picture. */
  gx = 0.03;
  gy = 0.05;
  readonly nodes: SimNode[];
  private readonly links: SimLink[];

  constructor(nodes: SimNode[], edges: { s: number; t: number }[]) {
    this.nodes = nodes;
    const degree = nodes.map(() => 0);
    for (const e of edges) {
      degree[e.s]++;
      degree[e.t]++;
    }
    this.links = edges.map(({ s, t }) => ({
      s,
      t,
      distance: nodes[s].r + nodes[t].r + 46,
      strength: 1 / Math.min(degree[s], degree[t]),
      bias: degree[s] / (degree[s] + degree[t]),
    }));
  }

  tick(): void {
    this.alpha += (this.alphaTarget - this.alpha) * this.alphaDecay;
    const a = this.alpha;
    const ns = this.nodes;

    for (const l of this.links) {
      const s = ns[l.s];
      const t = ns[l.t];
      let x = t.x + t.vx - s.x - s.vx || 1e-6;
      let y = t.y + t.vy - s.y - s.vy || 1e-6;
      const d = Math.sqrt(x * x + y * y);
      const k = ((d - l.distance) / d) * a * l.strength;
      x *= k;
      y *= k;
      t.vx -= x * l.bias;
      t.vy -= y * l.bias;
      s.vx += x * (1 - l.bias);
      s.vy += y * (1 - l.bias);
    }

    // Repulsion, stronger for bigger nodes so they get room for their label.
    for (let i = 0; i < ns.length; i++) {
      const p = ns[i];
      for (let j = 0; j < ns.length; j++) {
        if (i === j) continue;
        const q = ns[j];
        const dx = q.x - p.x;
        const dy = q.y - p.y;
        let l2 = dx * dx + dy * dy;
        if (l2 > 500 * 500) continue;
        if (l2 < 1) l2 = 1;
        const w = (-(150 + q.r * 8) * a) / l2;
        p.vx += dx * w;
        p.vy += dy * w;
      }
      p.vx -= p.x * this.gx * a;
      p.vy -= p.y * this.gy * a;
    }

    for (const n of ns) {
      if (n.fx !== null && n.fy !== null) {
        n.x = n.fx;
        n.y = n.fy;
        n.vx = 0;
        n.vy = 0;
        continue;
      }
      n.vx *= 1 - this.velocityDecay;
      n.vy *= 1 - this.velocityDecay;
      n.x += n.vx;
      n.y += n.vy;
    }

    // Collision: resolve overlaps directly, leaving a little air between rims.
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        const p = ns[i];
        const q = ns[j];
        const dx = q.x - p.x || 1e-3;
        const dy = q.y - p.y;
        const d = Math.sqrt(dx * dx + dy * dy);
        const min = p.r + q.r + 6;
        if (d >= min) continue;
        const push = ((min - d) / d) * 0.5;
        const pPinned = p.fx !== null;
        const qPinned = q.fx !== null;
        const ps = pPinned ? 0 : qPinned ? 1 : 0.5;
        const qs = qPinned ? 0 : pPinned ? 1 : 0.5;
        p.x -= dx * push * ps * 2;
        p.y -= dy * push * ps * 2;
        q.x += dx * push * qs * 2;
        q.y += dy * push * qs * 2;
      }
    }
  }

  run(ticks: number): void {
    for (let i = 0; i < ticks; i++) this.tick();
  }

  get settled(): boolean {
    return this.alpha < this.alphaMin && this.alphaTarget === 0;
  }
}

const TYPE_ORDER = ["use_case", "agent", "tool", "cost_center", "connector", "person"];

/** Places every node, deterministically: same graph, same picture. */
export function layoutGraph(g: EstateGraph): LaidOutNode[] {
  const maxCost = Math.max(0, ...g.nodes.map((n) => n.cost ?? 0));
  // Start from a sunflower spiral, use cases in the middle.
  const order = g.nodes
    .map((n, i) => ({ n, i }))
    .sort((a, b) => TYPE_ORDER.indexOf(a.n.type) - TYPE_ORDER.indexOf(b.n.type) || (b.n.cost ?? 0) - (a.n.cost ?? 0));
  const sim: SimNode[] = g.nodes.map(() => ({ x: 0, y: 0, vx: 0, vy: 0, fx: null, fy: null, r: 0 }));
  order.forEach(({ n, i }, rank) => {
    const radius = 14 * Math.sqrt(0.5 + rank);
    const angle = rank * Math.PI * (3 - Math.sqrt(5));
    sim[i] = { x: radius * Math.cos(angle) * 1.4, y: radius * Math.sin(angle), vx: 0, vy: 0, fx: null, fy: null, r: radiusFor(n, maxCost) };
  });
  const index = new Map(g.nodes.map((n, i) => [n.id, i]));
  const s = new Simulation(
    sim,
    g.edges.map((e) => ({ s: index.get(e.source)!, t: index.get(e.target)! })),
  );
  s.run(320);
  return g.nodes.map((n, i) => ({ ...n, x: Math.round(sim[i].x * 10) / 10, y: Math.round(sim[i].y * 10) / 10, r: Math.round(sim[i].r * 10) / 10 }));
}

/** The box that holds every node with room for a label under it. */
export function boundsOf(nodes: { x: number; y: number; r: number }[], pad = 48): { x: number; y: number; w: number; h: number } {
  if (nodes.length === 0) return { x: -200, y: -120, w: 400, h: 240 };
  const x0 = Math.min(...nodes.map((n) => n.x - n.r)) - pad - 60;
  const x1 = Math.max(...nodes.map((n) => n.x + n.r)) + pad + 60;
  const y0 = Math.min(...nodes.map((n) => n.y - n.r)) - pad;
  const y1 = Math.max(...nodes.map((n) => n.y + n.r)) + pad + 14;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export interface LabelSpot {
  x: number;
  /** Text baseline. */
  y: number;
  anchor: "middle" | "start" | "end";
}

/**
 * Greedy label placement: in priority order, each label goes under its node,
 * else over it, else to its right or left, else nowhere (its tooltip and the list still name it). A
 * label may not cover another label or an obstacle node other than its own.
 * Text width is estimated from the character count.
 */
export function placeLabels(
  nodes: { x: number; y: number; r: number }[],
  texts: string[],
  order: number[],
  font: number,
  isObstacle: (j: number, self: number) => boolean,
  /** The visible area, in the same coordinates: a label must fit inside it. */
  view?: { x: number; y: number; w: number; h: number },
): (LabelSpot | null)[] {
  const out: (LabelSpot | null)[] = nodes.map(() => null);
  const placed: [number, number, number, number][] = [];
  const h = font * 1.2;
  const gap = font * 0.2;
  const free = (b: [number, number, number, number], self: number) =>
    (!view || (b[0] >= view.x && b[1] >= view.y && b[2] <= view.x + view.w && b[3] <= view.y + view.h)) &&
    !placed.some((p) => p[0] < b[2] && p[2] > b[0] && p[1] < b[3] && p[3] > b[1]) &&
    !nodes.some(
      (n, j) => j !== self && isObstacle(j, self) && n.x + n.r > b[0] && n.x - n.r < b[2] && n.y + n.r > b[1] && n.y - n.r < b[3],
    );
  for (const i of order) {
    const n = nodes[i];
    const w = texts[i].length * font * 0.62;
    const below: [number, number, number, number] = [n.x - w / 2, n.y + n.r + gap, n.x + w / 2, n.y + n.r + gap + h];
    const above: [number, number, number, number] = [n.x - w / 2, n.y - n.r - gap - h, n.x + w / 2, n.y - n.r - gap];
    const side = n.r + gap * 2;
    const right: [number, number, number, number] = [n.x + side, n.y - h / 2, n.x + side + w, n.y + h / 2];
    const left: [number, number, number, number] = [n.x - side - w, n.y - h / 2, n.x - side, n.y + h / 2];
    const spots: [[number, number, number, number], LabelSpot][] = [
      [below, { x: n.x, y: below[1] + font * 0.95, anchor: "middle" }],
      [above, { x: n.x, y: above[1] + font * 0.95, anchor: "middle" }],
      [right, { x: right[0], y: right[1] + font * 0.95, anchor: "start" }],
      [left, { x: left[2], y: left[1] + font * 0.95, anchor: "end" }],
    ];
    for (const [b, spot] of spots) {
      if (free(b, i)) {
        placed.push(b);
        out[i] = spot;
        break;
      }
    }
  }
  return out;
}
