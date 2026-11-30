"use client";

/**
 * The interactive Map. The server lays the graph out and renders it; here we
 * add what needs a browser: hover and focus show a node's neighbourhood and a
 * tooltip, click opens the node's page, drag moves a node (its neighbours
 * follow), pinch or ctrl/⌘ + scroll zooms, dragging the background pans.
 * On a touch screen the first tap shows the tooltip, the second opens.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { GraphEdge, NodeType } from "@/lib/graph";

import { placeLabels, Simulation, type LaidOutNode } from "./force";
import { NodeShape } from "./glyph";

interface Props {
  nodes: LaidOutNode[];
  edges: GraphEdge[];
  bounds: { x: number; y: number; w: number; h: number };
  currency: string;
  monthLabel: string;
  typeLabels: Record<NodeType, string>;
}

interface View {
  k: number;
  tx: number;
  ty: number;
}

const K_MIN = 0.4;
const K_MAX = 5;
const LABEL_PX = 11;

const money = (currency: string, n: number) =>
  `${currency} ${Math.round(n).toLocaleString("en-GB")}`;
const short = (s: string, max = 24) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export function MapCanvas({ nodes, edges, bounds, currency, monthLabel, typeLabels }: Props) {
  const router = useRouter();
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // Portrait screens get the layout turned a quarter (x↔y): still the same graph.
  const [transposed, setTransposed] = useState(false);
  const [pos, setPos] = useState(() => nodes.map((n) => ({ x: n.x, y: n.y })));
  const [view, setView] = useState<View>({ k: 1, tx: 0, ty: 0 });
  /** Screen pixels per viewBox unit at zoom 1, so labels stay 11px on any screen. */
  const [scale, setScale] = useState(1);
  /** On a phone the canvas is as tall as the turned picture needs; elsewhere the CSS height holds. */
  const [height, setHeight] = useState<number | null>(null);
  const [active, setActive] = useState<number | null>(null);
  /** The tooltip sits in the canvas corner away from the node, so it never hides the neighbourhood. */
  const [tip, setTip] = useState<{ i: number; right: boolean; bottom: boolean } | null>(null);

  const vb = transposed ? { x: bounds.y, y: bounds.x, w: bounds.h, h: bounds.w } : bounds;

  const viewRef = useRef(view);
  viewRef.current = view;
  const posRef = useRef(pos);
  posRef.current = pos;
  const transposedRef = useRef(false);
  const simRef = useRef<Simulation | null>(null);
  const rafRef = useRef(0);

  const index = useMemo(() => new Map(nodes.map((n, i) => [n.id, i])), [nodes]);
  const links = useMemo(
    () => edges.map((e) => ({ s: index.get(e.source)!, t: index.get(e.target)!, kind: e.kind })),
    [edges, index],
  );
  const neighbours = useMemo(() => {
    const nb = nodes.map(() => new Set<number>());
    for (const l of links) {
      nb[l.s].add(l.t);
      nb[l.t].add(l.s);
    }
    return nb;
  }, [nodes, links]);

  // Size and orientation follow the container's width: under 640px the
  // layout turns a quarter and the canvas grows to the picture's height.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const { width, height: cssHeight } = el.getBoundingClientRect();
      if (!width) return;
      const portrait = width < 640;
      if (portrait !== transposedRef.current) {
        transposedRef.current = portrait;
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
        simRef.current = null;
        setTransposed(portrait);
        setPos((p) => p.map(({ x, y }) => ({ x: y, y: x })));
        setView({ k: 1, tx: 0, ty: 0 });
      }
      const box = portrait ? { w: bounds.h, h: bounds.w } : { w: bounds.w, h: bounds.h };
      const h = portrait ? Math.round(Math.min(Math.max((width * box.h) / box.w, 380), window.innerHeight * 0.8)) : null;
      setHeight(h);
      setScale(Math.min(width / box.w, (h ?? cssHeight) / box.h));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [bounds]);

  // The simulation exists only once something is dragged.
  const ensureSim = useCallback(() => {
    if (!simRef.current) {
      const s = new Simulation(
        posRef.current.map((p, i) => ({ x: p.x, y: p.y, vx: 0, vy: 0, fx: null, fy: null, r: nodes[i].r })),
        links,
      );
      s.alpha = 0;
      if (transposed) [s.gx, s.gy] = [s.gy, s.gx];
      simRef.current = s;
    }
    return simRef.current;
  }, [links, nodes, transposed]);
  const loop = useCallback(() => {
    const s = simRef.current;
    if (!s) {
      rafRef.current = 0;
      return;
    }
    s.tick();
    setPos(s.nodes.map((n) => ({ x: n.x, y: n.y })));
    rafRef.current = s.settled ? 0 : requestAnimationFrame(loop);
  }, []);
  const kick = useCallback(() => {
    if (!rafRef.current) rafRef.current = requestAnimationFrame(loop);
  }, [loop]);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  /** Client point → viewBox point (before the zoom/pan transform). */
  const toSvg = (clientX: number, clientY: number) => {
    const svg = svgRef.current!;
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  };
  const toGraph = (clientX: number, clientY: number) => {
    const p = toSvg(clientX, clientY);
    const v = viewRef.current;
    return { x: (p.x - v.tx) / v.k, y: (p.y - v.ty) / v.k };
  };
  const zoomAt = useCallback((p: { x: number; y: number }, factor: number) => {
    setView((v) => {
      const k = Math.min(K_MAX, Math.max(K_MIN, v.k * factor));
      return { k, tx: p.x - (p.x - v.tx) * (k / v.k), ty: p.y - (p.y - v.ty) * (k / v.k) };
    });
  }, []);

  // ctrl/⌘ + wheel (and a trackpad pinch, which arrives as one) zooms; a plain wheel scrolls the page.
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const m = svg.getScreenCTM();
      if (!m) return;
      const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
      zoomAt({ x: p.x, y: p.y }, Math.exp(-e.deltaY * 0.01));
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    return () => svg.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  const showTip = (i: number, clientX: number, clientY: number) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const r = wrap.getBoundingClientRect();
    setTip({ i, right: clientX - r.left < r.width / 2, bottom: clientY - r.top < r.height / 2 });
  };
  const clearHover = () => {
    setActive(null);
    setTip(null);
  };
  const open = (i: number) => router.push(nodes[i].href);

  // Node dragging -----------------------------------------------------------
  const drag = useRef<{ i: number; pid: number; sx: number; sy: number; moved: boolean } | null>(null);

  const onNodeDown = (i: number) => (e: React.PointerEvent<SVGGElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { i, pid: e.pointerId, sx: e.clientX, sy: e.clientY, moved: false };
  };
  const onNodeMove = (i: number) => (e: React.PointerEvent<SVGGElement>) => {
    const d = drag.current;
    if (d && d.pid === e.pointerId) {
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4) {
        d.moved = true;
        setTip(null);
        setActive(d.i);
        const s = ensureSim();
        s.alphaTarget = 0.25;
        s.alpha = Math.max(s.alpha, 0.25);
      }
      if (d.moved) {
        const s = ensureSim();
        const p = toGraph(e.clientX, e.clientY);
        s.nodes[d.i].fx = p.x;
        s.nodes[d.i].fy = p.y;
        kick();
      }
      return;
    }
    if (e.pointerType === "mouse") {
      setActive(i);
      showTip(i, e.clientX, e.clientY);
    }
  };
  const onNodeUp = (i: number) => (e: React.PointerEvent<SVGGElement>) => {
    const d = drag.current;
    if (!d || d.pid !== e.pointerId) return;
    drag.current = null;
    if (d.moved) {
      const s = simRef.current;
      if (s) {
        s.nodes[d.i].fx = null;
        s.nodes[d.i].fy = null;
        s.alphaTarget = 0;
        kick();
      }
      if (e.pointerType !== "mouse") clearHover();
      return;
    }
    if (e.pointerType !== "mouse" && active !== i) {
      // First tap on a touch screen: show what it is.
      setActive(i);
      showTip(i, e.clientX, e.clientY);
      return;
    }
    open(i);
  };

  // Background: pan with one pointer, pinch with two ---------------------------
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ v: View; a: { x: number; y: number }; dist: number } | null>(null);

  const startGesture = () => {
    const pts = [...pointers.current.values()].map((p) => toSvg(p.x, p.y));
    const a =
      pts.length >= 2 ? { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 } : pts[0];
    const dist = pts.length >= 2 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    gesture.current = { v: viewRef.current, a, dist };
  };
  const onBgDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    startGesture();
    clearHover();
  };
  const onBgMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()].map((p) => toSvg(p.x, p.y));
    const g = gesture.current;
    if (pts.length >= 2 && g.dist > 0) {
      const mid = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const k = Math.min(K_MAX, Math.max(K_MIN, (g.v.k * dist) / g.dist));
      const gx = (g.a.x - g.v.tx) / g.v.k;
      const gy = (g.a.y - g.v.ty) / g.v.k;
      setView({ k, tx: mid.x - gx * k, ty: mid.y - gy * k });
    } else if (pts.length === 1) {
      setView({ k: g.v.k, tx: g.v.tx + pts[0].x - g.a.x, ty: g.v.ty + pts[0].y - g.a.y });
    }
  };
  const onBgUp = (e: React.PointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size > 0) startGesture();
    else gesture.current = null;
  };

  const centre = { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 };
  const unit = 1 / (scale * view.k); // viewBox units per screen pixel
  // Phones (the turned layout) get slightly smaller, shorter labels.
  const font = (transposed ? LABEL_PX - 1 : LABEL_PX) * unit;
  const nb = active === null ? null : neighbours[active];
  const lit = (i: number) => active === null || i === active || nb!.has(i);

  // Labels: the hovered node and its neighbours, else the bigger nodes and
  // every use case; whatever would collide is left to the tooltip.
  const texts = useMemo(() => nodes.map((n) => short(n.label, transposed ? 20 : 24)), [nodes, transposed]);
  const labels = useMemo(() => {
    const weight = (i: number) => nodes[i].r + (nodes[i].type === "use_case" ? 1000 : 0);
    const zoomedIn = scale * view.k >= 1.6;
    const order =
      active === null
        ? nodes
            .map((_, i) => i)
            .filter((i) => zoomedIn || nodes[i].type === "use_case" || nodes[i].r >= 9)
            .sort((a, b) => weight(b) - weight(a))
        : [active, ...[...neighbours[active]].sort((a, b) => weight(b) - weight(a))];
    // A use-case label may run over small marks (its halo keeps it legible), not over big ones.
    const obstacle = (j: number, self: number) =>
      (active === null || j === active || neighbours[active].has(j)) &&
      (nodes[self].type !== "use_case" || nodes[j].r >= 9);
    return placeLabels(
      pos.map((p, i) => ({ ...p, r: nodes[i].r })),
      texts,
      order,
      font,
      obstacle,
      { x: (vb.x - view.tx) / view.k, y: (vb.y - view.ty) / view.k, w: vb.w / view.k, h: vb.h / view.k },
    );
  }, [nodes, neighbours, pos, texts, font, active, scale, view, vb.x, vb.y, vb.w, vb.h]);

  const t = tip ? nodes[tip.i] : null;

  return (
    <div
      ref={wrapRef}
      className="relative h-[min(72vh,640px)] min-h-[380px] w-full overflow-hidden"
      style={height ? { height } : undefined}
    >
      <svg
        ref={svgRef}
        viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
        className="h-full w-full touch-none select-none"
        role="group"
        aria-label={`Map of the AI estate: ${nodes.length} items and ${edges.length} links. The same links are listed under the map.`}
        onPointerDown={onBgDown}
        onPointerMove={onBgMove}
        onPointerUp={onBgUp}
        onPointerCancel={onBgUp}
      >
        <g transform={`translate(${view.tx} ${view.ty}) scale(${view.k})`}>
          {links.map((l, j) => {
            const on = active !== null && (l.s === active || l.t === active);
            return (
              <line
                key={j}
                className="map-edge"
                x1={pos[l.s].x}
                y1={pos[l.s].y}
                x2={pos[l.t].x}
                y2={pos[l.t].y}
                stroke={on ? "var(--map-edge-hi)" : "var(--map-edge)"}
                strokeWidth={on ? 1.5 : 1}
                vectorEffect="non-scaling-stroke"
                opacity={active === null || on ? 1 : 0.15}
              />
            );
          })}
          {nodes.map((n, i) => {
            const on = lit(i);
            const hit = Math.max(n.r + 2 * unit, 12 * unit);
            return (
              <g
                key={n.id}
                className="map-node"
                transform={`translate(${pos[i].x} ${pos[i].y})`}
                opacity={active === null ? (n.inactive ? 0.45 : 1) : on ? 1 : 0.12}
                role="link"
                tabIndex={0}
                aria-label={`${typeLabels[n.type]}: ${n.label}${n.cost !== null ? `, ${money(currency, n.cost)} in ${monthLabel}` : ""}${n.status ? `, ${n.status}` : ""}`}
                onPointerDown={onNodeDown(i)}
                onPointerMove={onNodeMove(i)}
                onPointerUp={onNodeUp(i)}
                onPointerLeave={(e) => {
                  if (e.pointerType === "mouse" && !drag.current) clearHover();
                }}
                onFocus={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setActive(i);
                  showTip(i, r.right, r.bottom);
                }}
                onBlur={clearHover}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    open(i);
                  }
                }}
              >
                <circle r={hit} fill="transparent" className="map-focus" />
                <NodeShape type={n.type} r={n.r} lifted={active === i} />
              </g>
            );
          })}
          {/* Labels above every mark, so no node hides one. */}
          <g aria-hidden="true">
            {labels.map((at, i) =>
              at ? (
                <text
                  key={nodes[i].id}
                  className="map-label"
                  x={at.x}
                  y={at.y}
                  textAnchor={at.anchor}
                  fontSize={font}
                  strokeWidth={3 * unit}
                  fill={nodes[i].type === "use_case" || active === i ? "var(--fg)" : "var(--muted)"}
                  fontWeight={nodes[i].type === "use_case" || active === i ? 600 : 400}
                  opacity={active === null && nodes[i].inactive ? 0.6 : 1}
                >
                  {texts[i]}
                </text>
              ) : null,
            )}
          </g>
        </g>
      </svg>

      <div className="absolute right-2 top-2 flex flex-col overflow-hidden rounded border border-[var(--line)] bg-[var(--card)] text-sm shadow-sm">
        <button type="button" className="px-2.5 py-1 hover:bg-[var(--bg)]" aria-label="Zoom in" onClick={() => zoomAt(centre, 1.4)}>
          +
        </button>
        <button
          type="button"
          className="border-t border-[var(--line)] px-2.5 py-1 hover:bg-[var(--bg)]"
          aria-label="Zoom out"
          onClick={() => zoomAt(centre, 1 / 1.4)}
        >
          −
        </button>
        <button
          type="button"
          className="border-t border-[var(--line)] px-2.5 py-1 text-xs hover:bg-[var(--bg)]"
          aria-label="Fit the whole map"
          onClick={() => setView({ k: 1, tx: 0, ty: 0 })}
        >
          Fit
        </button>
      </div>

      {t && tip && (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-10 w-60 rounded border border-[var(--line)] bg-[var(--card)] p-3 text-sm shadow-md"
          style={{
            ...(tip.right ? { right: tip.bottom ? 8 : 56 } : { left: 8 }),
            ...(tip.bottom ? { bottom: 8 } : { top: 8 }),
          }}
        >
          {t.cost !== null && (
            <div className="text-base font-semibold">
              {money(currency, t.cost)} <span className="text-xs font-normal text-[var(--muted)]">in {monthLabel}</span>
            </div>
          )}
          <div className={t.cost !== null ? "mt-0.5" : "font-semibold"}>{t.label}</div>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--muted)]">
            <svg width={12} height={12} viewBox="-7 -7 14 14" aria-hidden="true">
              <NodeShape type={t.type} r={5} />
            </svg>
            {typeLabels[t.type]}
            {t.status ? ` · ${t.status}` : ""}
          </div>
          {Object.entries(t.meta).filter(([, v]) => v).length > 0 && (
            <dl className="mt-2 space-y-0.5 text-xs">
              {Object.entries(t.meta)
                .filter(([, v]) => v)
                .slice(0, 4)
                .map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <dt className="text-[var(--muted)]">{k}</dt>
                    <dd className="truncate">{v}</dd>
                  </div>
                ))}
            </dl>
          )}
          <div className="mt-2 text-xs text-[var(--muted)]">
            {neighbours[tip.i].size} link{neighbours[tip.i].size === 1 ? "" : "s"} · click to open
          </div>
        </div>
      )}
    </div>
  );
}
