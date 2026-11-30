/**
 * The AI estate as a graph, for the Map page: use cases, the agents that run
 * them, the tools they are billed on, the connectors they reach, who pays and
 * who owns. One month of cost in the tenant's reporting currency sizes the
 * nodes that carry cost; conversion follows src/lib/spend.ts (each line at its
 * own month's rate, a line without a rate left out and counted).
 *
 * Every query runs on the Sql of an asTenant transaction: RLS scopes it.
 * Metadata only, like the rest of the ledger.
 */
import type { Sql } from "./db";
import { STAGE_LABELS, type Stage } from "./schemas";
import { KIND_LABELS, type Kind } from "./spend";

export const NODE_TYPES = ["use_case", "agent", "tool", "connector", "cost_center", "person"] as const;
export type NodeType = (typeof NODE_TYPES)[number];
export const NODE_TYPE_LABELS: Record<NodeType, string> = {
  use_case: "Use case",
  agent: "Agent",
  tool: "Tool (billed service)",
  connector: "Connector",
  cost_center: "Who pays",
  person: "Owner",
};

export type EdgeKind = "runs" | "uses" | "connects" | "pays" | "owns";
/** How an edge reads from source to target: "Support triage runs Support triage agent". */
export const EDGE_LABELS: Record<EdgeKind, string> = {
  runs: "runs",
  uses: "is billed on",
  connects: "connects to",
  pays: "pays for",
  owns: "owns",
};

export interface GraphNode {
  /** Type-prefixed: "use_case:<uuid>", "cost_center:R&D". */
  id: string;
  type: NodeType;
  label: string;
  href: string;
  /** Cost this month in the reporting currency for nodes that carry cost, else 1. */
  size: number;
  /** Cost this month, or null for nodes that never carry cost (connectors, people). */
  cost: number | null;
  /** Use-case stage or agent status, human-readable; null where it does not apply. */
  status: string | null;
  /** True for retired use cases and retired or paused agents: drawn faded. */
  inactive: boolean;
  /** A few short facts for the tooltip and the list, in display order. */
  meta: Record<string, string>;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: EdgeKind;
}

export interface EstateGraph {
  currency: string;
  month: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Cost lines this month left out of node sizes for want of an exchange rate. */
  unconverted: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const NOT_RECORDED = "Not recorded";

export async function estateGraph(sql: Sql, month: string): Promise<EstateGraph> {
  const [{ currency }] = await sql.query<{ currency: string }>(
    "select reporting_currency as currency from logbog.tenants limit 1",
  );

  const useCases = await sql.query<{ id: string; title: string; stage: Stage; ownerId: string }>(
    `select id, title, stage, owner_person_id as "ownerId" from logbog.use_cases order by created_at, title`,
  );
  const agents = await sql.query<{
    id: string;
    name: string;
    status: string;
    model: string;
    useCaseId: string | null;
    toolId: string | null;
    ownerId: string;
  }>(
    `select id, name, status, model, use_case_id as "useCaseId", tool_id as "toolId", owner_person_id as "ownerId"
       from logbog.agents order by name`,
  );
  const tools = await sql.query<{ id: string; name: string; vendor: string; kind: Kind }>(
    "select id, name, vendor, kind from logbog.tools order by name",
  );
  const connectors = await sql.query<{ id: string; name: string; kind: string; dataClasses: string[] }>(
    `select id, name, kind, data_classes as "dataClasses" from logbog.connectors order by name`,
  );
  const links = await sql.query<{ agentId: string; connectorId: string }>(
    `select agent_id as "agentId", connector_id as "connectorId" from logbog.agent_connectors`,
  );
  const keys = await sql.query<{ toolId: string; agentId: string | null; useCaseId: string | null; costCenter: string }>(
    `select tool_id as "toolId", agent_id as "agentId", use_case_id as "useCaseId", cost_center as "costCenter"
       from logbog.billing_keys`,
  );
  const people = await sql.query<{ id: string; name: string }>(
    `select p.id, p.display_name as name from logbog.members m join logbog.people p on p.id = m.person_id`,
  );
  // The month's cost, one row per tool × agent × use case × cost center, with
  // the factor to the reporting currency (null when a rate is missing).
  const lines = await sql.query<{
    toolId: string;
    agentId: string | null;
    useCaseId: string | null;
    costCenter: string;
    hasKey: boolean;
    amount: number;
    factor: number | null;
  }>(
    `select cl.tool_id as "toolId", cl.agent_id as "agentId", coalesce(cl.use_case_id, a.use_case_id) as "useCaseId",
            coalesce(bk.cost_center, '') as "costCenter", (cl.billing_key_id is not null) as "hasKey",
            sum(cl.amount)::float8 as amount,
            (case when cl.currency = $2 then 1
                  else (case when $2 = 'EUR' then 1 else rto.per_eur end)
                       / (case when cl.currency = 'EUR' then 1 else rfrom.per_eur end) end)::float8 as factor
       from logbog.cost_lines cl
       left join logbog.billing_keys bk on bk.id = cl.billing_key_id
       left join logbog.agents a on a.id = cl.agent_id
       left join logbog.fx_rates rfrom on rfrom.month = cl.month and rfrom.currency = cl.currency
       left join logbog.fx_rates rto on rto.month = cl.month and rto.currency = $2
      where cl.month = $1::date
      group by cl.tool_id, cl.agent_id, coalesce(cl.use_case_id, a.use_case_id), coalesce(bk.cost_center, ''),
               (cl.billing_key_id is not null), cl.currency, rfrom.per_eur, rto.per_eur`,
    [month, currency],
  );

  const id = {
    useCase: (x: string) => `use_case:${x}`,
    agent: (x: string) => `agent:${x}`,
    tool: (x: string) => `tool:${x}`,
    connector: (x: string) => `connector:${x}`,
    costCenter: (x: string) => `cost_center:${x || NOT_RECORDED}`,
    person: (x: string) => `person:${x}`,
  };

  const cost = new Map<string, number>();
  const addCost = (key: string, v: number) => cost.set(key, (cost.get(key) ?? 0) + v);
  let unconverted = 0;
  const edges = new Map<string, GraphEdge>();
  const edge = (source: string, target: string, kind: EdgeKind) => {
    const k = `${source}|${target}|${kind}`;
    if (!edges.has(k)) edges.set(k, { source, target, kind });
  };
  // A billing handle pays for the most specific thing it is mapped to.
  const payee = (toolId: string, agentId: string | null, useCaseId: string | null) =>
    agentId ? id.agent(agentId) : useCaseId ? id.useCase(useCaseId) : id.tool(toolId);

  const costCenters = new Set<string>();
  for (const k of keys) {
    costCenters.add(k.costCenter);
    edge(id.costCenter(k.costCenter), payee(k.toolId, k.agentId, k.useCaseId), "pays");
    if (k.useCaseId) edge(id.useCase(k.useCaseId), id.tool(k.toolId), "uses");
  }
  for (const l of lines) {
    if (!l.hasKey) {
      costCenters.add("");
      edge(id.costCenter(""), payee(l.toolId, l.agentId, l.useCaseId), "pays");
    }
    if (l.useCaseId && !l.agentId) edge(id.useCase(l.useCaseId), id.tool(l.toolId), "uses");
    if (l.factor === null) {
      unconverted++;
      continue;
    }
    const v = l.amount * l.factor;
    addCost(id.tool(l.toolId), v);
    if (l.agentId) addCost(id.agent(l.agentId), v);
    if (l.useCaseId) addCost(id.useCase(l.useCaseId), v);
    addCost(id.costCenter(l.costCenter), v);
  }

  const nodes: GraphNode[] = [];
  const costed = (key: string) => {
    const c = round2(cost.get(key) ?? 0);
    return { cost: c, size: c };
  };
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  const owners = new Set<string>();
  const ucOwner = new Map(useCases.map((u) => [u.id, u.ownerId]));
  const agentsPerUseCase = new Map<string, number>();
  for (const a of agents) if (a.useCaseId) agentsPerUseCase.set(a.useCaseId, (agentsPerUseCase.get(a.useCaseId) ?? 0) + 1);

  for (const u of useCases) {
    const n = agentsPerUseCase.get(u.id) ?? 0;
    nodes.push({
      id: id.useCase(u.id),
      type: "use_case",
      label: u.title,
      href: `/use-cases/${u.id}`,
      ...costed(id.useCase(u.id)),
      status: STAGE_LABELS[u.stage] ?? u.stage,
      inactive: u.stage === "retired",
      meta: { Owner: nameOf.get(u.ownerId) ?? "", Agents: String(n) },
    });
    owners.add(u.ownerId);
    edge(id.person(u.ownerId), id.useCase(u.id), "owns");
  }
  const toolName = new Map(tools.map((t) => [t.id, t.name]));
  for (const a of agents) {
    nodes.push({
      id: id.agent(a.id),
      type: "agent",
      label: a.name,
      href: a.useCaseId ? `/use-cases/${a.useCaseId}` : "/inventory",
      ...costed(id.agent(a.id)),
      status: a.status.charAt(0).toUpperCase() + a.status.slice(1),
      inactive: a.status === "retired" || a.status === "paused",
      meta: {
        ...(a.model ? { Model: a.model } : {}),
        ...(a.toolId ? { Tool: toolName.get(a.toolId) ?? "" } : {}),
        Owner: nameOf.get(a.ownerId) ?? "",
      },
    });
    if (a.useCaseId) edge(id.useCase(a.useCaseId), id.agent(a.id), "runs");
    if (a.toolId) edge(id.agent(a.id), id.tool(a.toolId), "uses");
    // The owner is drawn only where it adds something: a use case's agents are usually its owner's.
    if (!a.useCaseId || ucOwner.get(a.useCaseId) !== a.ownerId) {
      owners.add(a.ownerId);
      edge(id.person(a.ownerId), id.agent(a.id), "owns");
    }
  }
  for (const t of tools) {
    nodes.push({
      id: id.tool(t.id),
      type: "tool",
      label: t.name,
      href: "/spend",
      ...costed(id.tool(t.id)),
      status: null,
      inactive: false,
      meta: { ...(t.vendor && t.vendor !== t.name ? { Vendor: t.vendor } : {}), Category: KIND_LABELS[t.kind] ?? t.kind },
    });
  }
  const linked = new Map<string, number>();
  for (const l of links) {
    edge(id.agent(l.agentId), id.connector(l.connectorId), "connects");
    linked.set(l.connectorId, (linked.get(l.connectorId) ?? 0) + 1);
  }
  for (const c of connectors) {
    nodes.push({
      id: id.connector(c.id),
      type: "connector",
      label: c.name,
      href: "/inventory",
      size: 1,
      cost: null,
      status: null,
      inactive: false,
      meta: {
        Kind: c.kind.replace("_", " "),
        ...(c.dataClasses.length ? { Data: c.dataClasses.join(", ") } : {}),
        Agents: String(linked.get(c.id) ?? 0),
      },
    });
  }
  for (const cc of [...costCenters].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))) {
    nodes.push({
      id: id.costCenter(cc),
      type: "cost_center",
      label: cc || NOT_RECORDED,
      href: "/spend#who-pays",
      ...costed(id.costCenter(cc)),
      status: null,
      inactive: false,
      meta: cc ? {} : { Note: "Billing handles with no cost center set" },
    });
  }
  for (const p of people) {
    if (!owners.has(p.id)) continue;
    nodes.push({
      id: id.person(p.id),
      type: "person",
      label: p.name,
      href: "/inventory",
      size: 1,
      cost: null,
      status: null,
      inactive: false,
      meta: {},
    });
  }

  // Every edge joins two drawn nodes (a dangling reference would break the layout).
  const known = new Set(nodes.map((n) => n.id));
  return {
    currency,
    month,
    nodes,
    edges: [...edges.values()].filter((e) => known.has(e.source) && known.has(e.target)),
    unconverted,
  };
}
