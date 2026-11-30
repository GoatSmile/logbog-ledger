import Link from "next/link";

import { appMonth } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMonth } from "@/lib/format";
import { EDGE_LABELS, NODE_TYPE_LABELS, NODE_TYPES, estateGraph, type EdgeKind, type GraphNode } from "@/lib/graph";
import { tenantName } from "@/lib/ledger";
import { monthSchema } from "@/lib/schemas";
import { requireContext } from "@/lib/session";

import { boundsOf, layoutGraph } from "./force";
import { NodeSwatch } from "./glyph";
import { MapCanvas } from "./MapCanvas";
import "./map.css";

export const dynamic = "force-dynamic";

const EDGE_ORDER: EdgeKind[] = ["runs", "uses", "connects", "pays", "owns"];
const EDGE_HEADINGS: Record<EdgeKind, string> = {
  runs: "Use cases and the agents that run them",
  uses: "What is billed on which tool",
  connects: "Agents and the systems they reach",
  pays: "Who pays for what",
  owns: "Who owns what",
};

const amount = (n: number) => Math.round(n).toLocaleString("en-GB");

export default async function MapPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await requireContext();
  const parsed = monthSchema.safeParse((await searchParams).month ?? "");
  const month = parsed.success ? parsed.data : appMonth();
  const { tenant, g } = await asTenant(await getDriver(), ctx, async (sql) => ({
    tenant: await tenantName(sql),
    g: await estateGraph(sql, month),
  }));
  const nodes = layoutGraph(g);
  const bounds = boundsOf(nodes);
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const count = (t: string) => g.nodes.filter((n) => n.type === t).length;
  const total = g.nodes.filter((n) => n.type === "tool").reduce((a, n) => a + (n.cost ?? 0), 0);
  const present = NODE_TYPES.filter((t) => count(t) > 0);

  return (
    <div className="estate-map space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Map of the AI setup</h1>
        <p className="text-sm text-[var(--muted)]">
          {tenant} · {formatMonth(month)} · in {g.currency}
        </p>
        <p className="mt-2 max-w-3xl text-sm">
          Every project, the tools it runs on, who pays and who owns it. Bigger dots cost more: {g.currency}{" "}
          {amount(total)} in all.
        </p>
      </div>

      {g.nodes.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          Nothing to map yet. Start with a <Link href="/intake" className="underline">use case</Link> or import cost on{" "}
          <Link href="/billing" className="underline">Billing keys</Link>.
        </p>
      ) : (
        <>
          <section className="space-y-2">
            <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm" aria-label="Legend">
              {present.map((t) => (
                <li key={t} className="flex items-center gap-1.5">
                  <NodeSwatch type={t} />
                  <span>{NODE_TYPE_LABELS[t]}</span>
                  <span className="tabular-nums text-[var(--muted)]">{count(t)}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-[var(--muted)]">
              Faded dots are retired or paused. Tap a dot to see its links. Drag to move; pinch or ctrl + scroll to zoom.
            </p>
            <div className="rounded border border-[var(--line)] bg-[var(--card)]">
              <MapCanvas
                nodes={nodes}
                edges={g.edges}
                bounds={bounds}
                currency={g.currency}
                monthLabel={formatMonth(month)}
                typeLabels={NODE_TYPE_LABELS}
              />
            </div>
            {g.unconverted > 0 && (
              <p className="text-xs text-[var(--muted)]">
                {g.unconverted} {g.unconverted === 1 ? "cost has" : "costs have"} no exchange rate yet and{" "}
                {g.unconverted === 1 ? "is" : "are"} left out.
              </p>
            )}
          </section>

          <details className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
            <summary className="cursor-pointer text-sm font-medium">
              The same map as a list ({g.edges.length} links)
            </summary>
            <div className="mt-4 grid gap-6 md:grid-cols-2">
              {EDGE_ORDER.map((kind) => {
                const rows = g.edges
                  .filter((e) => e.kind === kind)
                  .map((e) => ({ from: byId.get(e.source)!, to: byId.get(e.target)! }))
                  .sort((a, b) => a.from.label.localeCompare(b.from.label) || a.to.label.localeCompare(b.to.label));
                if (rows.length === 0) return null;
                return (
                  <section key={kind} className="space-y-2">
                    <h2 className="text-sm font-semibold">{EDGE_HEADINGS[kind]}</h2>
                    <ul className="space-y-1 text-sm">
                      {rows.map(({ from, to }) => (
                        <li key={`${from.id}|${to.id}`} className="flex flex-wrap items-center gap-x-1.5">
                          <NodeRef n={from} currency={g.currency} />
                          <span className="text-[var(--muted)]">{EDGE_LABELS[kind]}</span>
                          <NodeRef n={to} currency={g.currency} />
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
            <p className="mt-4 text-xs text-[var(--muted)]">
              Amounts are for {formatMonth(month)}, in {g.currency}, at the ECB&apos;s average rate for the month.
            </p>
          </details>
        </>
      )}
    </div>
  );
}

function NodeRef({ n, currency }: { n: GraphNode; currency: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <NodeSwatch type={n.type} />
      <Link href={n.href} className="hover:underline">
        {n.label}
      </Link>
      {n.cost ? (
        <span className="tabular-nums text-xs text-[var(--muted)]">
          ({currency} {amount(n.cost)})
        </span>
      ) : null}
      {n.inactive && <span className="text-xs text-[var(--muted)]">({n.status?.toLowerCase()})</span>}
    </span>
  );
}
