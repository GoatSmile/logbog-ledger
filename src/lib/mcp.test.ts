import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openMemoryDriver, type Driver, type TenantContext } from "./db";
import { createLedgerServer } from "./mcp";
import { seedDemo } from "./seed";

let driver: Driver;
let owner: TenantContext;
let viewer: TenantContext;

async function connect(ctx: TenantContext): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createLedgerServer(driver, ctx).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  return client;
}

function text(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return (result.content as { text: string }[])[0].text;
}

beforeAll(async () => {
  driver = await openMemoryDriver();
  const s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  owner = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  viewer = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
});

afterAll(() => driver.close());

describe("MCP server", () => {
  it("offers the three ledger tools", async () => {
    const client = await connect(owner);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "alerts",
      "cost_for",
      "data_sources",
      "insights",
      "list_agents",
      "record_evaluation",
      "register_agent",
      "spend_summary",
    ]);
  });

  it("registers an agent, lists it, and reports its cost", async () => {
    const client = await connect(owner);
    const reg = await client.callTool({ name: "register_agent", arguments: { name: "CLI helper", toolName: "Anthropic API" } });
    expect(reg.isError).toBeFalsy();
    const list = JSON.parse(text(await client.callTool({ name: "list_agents", arguments: { month: "2026-10" } })));
    expect(list.map((a: { name: string }) => a.name)).toEqual(["CLI helper", "MUNR secretary"]);
    const cost = JSON.parse(
      text(await client.callTool({ name: "cost_for", arguments: { agentName: "MUNR secretary", month: "2026-10" } })),
    );
    expect(cost.totals).toEqual([{ currency: "USD", amount: 182.4 }]);
  });

  it("records an evaluation by agent name", async () => {
    const client = await connect(owner);
    const r = await client.callTool({
      name: "record_evaluation",
      arguments: { agentName: "MUNR secretary", name: "promise extraction F1", score: 0.91, dataset: "calls-v3" },
    });
    expect(r.isError).toBeFalsy();
    const bad = await client.callTool({ name: "record_evaluation", arguments: { agentName: "Nobody", name: "x" } });
    expect(text(bad)).toMatch(/No agent/);
  });

  it("returns readable errors instead of throwing", async () => {
    const client = await connect(viewer);
    const reg = await client.callTool({ name: "register_agent", arguments: { name: "Viewer agent" } });
    expect(reg.isError).toBe(true);
    expect(text(reg)).toMatch(/Viewers cannot/);
    const cost = await client.callTool({ name: "cost_for", arguments: { month: "2026-10" } });
    expect(text(cost)).toMatch(/exactly one/);
  });

  it("summarises spend and says where each figure comes from, for a viewer too", async () => {
    const client = await connect(viewer);
    const spend = JSON.parse(text(await client.callTool({ name: "spend_summary", arguments: { until: "2026-10", months: 2 } })));
    expect(spend.months).toEqual(["2026-09", "2026-10"]);
    expect(spend.services.map((s: { label: string }) => s.label)).toContain("Anthropic API");
    const sources = JSON.parse(text(await client.callTool({ name: "data_sources", arguments: {} })));
    expect(sources.lineCounts.sample).toBeGreaterThan(0);
    expect(sources.services[0].kinds).toEqual(["sample"]);
  });
});
