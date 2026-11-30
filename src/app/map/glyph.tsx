import type { NodeType } from "@/lib/graph";

/**
 * One node's mark, centred on 0,0. Three types carry a hue (use case, agent,
 * tool: the three slots that stay distinguishable in any pairing, see
 * map.css); the other three are neutral and told apart by shape: a diamond
 * for a connector, a square for who pays, a ring for an owner. A 2px ring in
 * the surface colour keeps overlapping marks apart.
 */
export function NodeShape({ type, r, lifted = false }: { type: NodeType; r: number; lifted?: boolean }) {
  const ring = {
    stroke: lifted ? "var(--fg)" : "var(--card)",
    strokeWidth: 2,
    vectorEffect: "non-scaling-stroke" as const,
  };
  switch (type) {
    case "connector": {
      const d = r * 1.25;
      return <path d={`M0,${-d}L${d},0L0,${d}L${-d},0Z`} fill="var(--map-neutral)" {...ring} />;
    }
    case "cost_center": {
      // Same area as a circle of radius r.
      const s = r * 0.886;
      return <rect x={-s} y={-s} width={2 * s} height={2 * s} rx={Math.min(3, s / 3)} fill="var(--map-neutral)" {...ring} />;
    }
    case "person":
      return (
        <circle
          r={r}
          fill="var(--card)"
          stroke={lifted ? "var(--fg)" : "var(--map-neutral)"}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      );
    default:
      return <circle r={r} fill={`var(--map-${type})`} {...ring} />;
  }
}

/** A legend swatch: the node's mark at a fixed size. */
export function NodeSwatch({ type }: { type: NodeType }) {
  return (
    <svg width={16} height={16} viewBox="-8 -8 16 16" aria-hidden="true" className="shrink-0">
      <NodeShape type={type} r={type === "connector" ? 5 : 6} />
    </svg>
  );
}
