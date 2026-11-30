import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { saveRates } from "./fx";
import { estateGraph, type EstateGraph } from "./graph";
import { seedDemo, type SeedResult } from "./seed";
import { seedNorthwind } from "./seed-northwind";
import { spendOverview } from "./spend";

let driver: Driver;
let s: SeedResult;
let valent: TenantContext;
let northwind: TenantContext;

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  valent = { tenantId: s.valentId, personId: s.valentOwnerId, role: "viewer" };
  const tenantId = await seedNorthwind(driver);
  const [p] = await asSystem(driver, (sql) =>
    sql.query<{ id: string }>("select id from logbog.people where email = 'aiops@northwind-demo.example'"),
  );
  northwind = { tenantId, personId: p.id, role: "viewer" };
  await asSystem(driver, (sql) =>
    saveRates(sql, [
      { month: "2026-10-01", currency: "USD", perEur: 1.12 },
      { month: "2026-10-01", currency: "DKK", perEur: 7.46 },
    ]),
  );
});
afterAll(() => driver.close());

const node = (g: EstateGraph, type: string, label: string) => {
  const n = g.nodes.find((x) => x.type === type && x.label === label);
  if (!n) throw new Error(`no ${type} ${label}`);
  return n;
};
const has = (g: EstateGraph, from: string, kind: string, to: string) =>
  g.edges.some((e) => e.source === from && e.kind === kind && e.target === to);

describe("estate graph", () => {
  it("draws a small tenant: its use case, agent, tools and who pays, in its own currency", async () => {
    const g = await asTenant(driver, valent, (sql) => estateGraph(sql, "2026-10-01"));
    expect(g.currency).toBe("EUR");
    const uc = node(g, "use_case", "Field-team call follow-up (MUNR)");
    const agent = node(g, "agent", "MUNR secretary");
    const anthropic = node(g, "tool", "Anthropic API");
    const notRecorded = node(g, "cost_center", "Not recorded");
    expect(uc.href).toBe(`/use-cases/${s.munrUseCaseId}`);
    expect(agent.href).toBe(`/use-cases/${s.munrUseCaseId}`);
    expect(notRecorded.href).toBe("/spend#who-pays");
    // 182.40 USD through the agent + 12 USD on the use case, at 1.12 USD per EUR.
    expect(uc.cost).toBeCloseTo((182.4 + 12) / 1.12, 1);
    expect(agent.cost).toBeCloseTo(182.4 / 1.12, 1);
    expect(anthropic.cost).toBeCloseTo((182.4 + 23.1) / 1.12, 1);
    expect(node(g, "tool", "n8n").cost).toBe(20);
    expect(uc.status).toBe("Pilot");

    expect(has(g, uc.id, "runs", agent.id)).toBe(true);
    expect(has(g, agent.id, "uses", anthropic.id)).toBe(true);
    expect(has(g, notRecorded.id, "pays", agent.id)).toBe(true);
    // The stray key is mapped to nothing, so it pays for the tool itself.
    expect(has(g, notRecorded.id, "pays", anthropic.id)).toBe(true);
    // The owner owns the use case; the agent's owner is the same person, so no second edge.
    const owner = node(g, "person", "Valent Owner");
    expect(has(g, owner.id, "owns", uc.id)).toBe(true);
    expect(g.edges.filter((e) => e.kind === "owns")).toHaveLength(1);
    // A member who owns nothing is not drawn.
    expect(g.nodes.some((n) => n.label === "Valent Viewer")).toBe(false);
  });

  it("never shows another tenant's rows (RLS)", async () => {
    const g = await asTenant(driver, valent, (sql) => estateGraph(sql, "2026-10-01"));
    const labels = g.nodes.map((n) => n.label);
    expect(labels).not.toContain("Order intake");
    expect(labels).not.toContain("Order intake assistant");
    expect(labels.some((l) => l.includes("Northwind") || l === "Support triage agent")).toBe(false);
  });

  it("joins every edge to two drawn nodes and uses unique ids", async () => {
    for (const ctx of [valent, northwind]) {
      const g = await asTenant(driver, ctx, (sql) => estateGraph(sql, "2026-10-01"));
      const ids = new Set(g.nodes.map((n) => n.id));
      expect(ids.size).toBe(g.nodes.length);
      for (const e of g.edges) {
        expect(ids.has(e.source)).toBe(true);
        expect(ids.has(e.target)).toBe(true);
      }
    }
  });

  it("maps the illustrative Northwind estate, and its tool costs add up to the spend page's month", async () => {
    const { g, o } = await asTenant(driver, northwind, async (sql) => ({
      g: await estateGraph(sql, "2026-10-01"),
      o: await spendOverview(sql, "2026-10-01", 1),
    }));
    expect(g.currency).toBe("DKK");
    const count = (t: string) => g.nodes.filter((n) => n.type === t).length;
    expect([count("use_case"), count("agent"), count("tool"), count("connector")]).toEqual([7, 5, 11, 6]);
    const tools = g.nodes.filter((n) => n.type === "tool").reduce((a, n) => a + (n.cost ?? 0), 0);
    expect(tools).toBeCloseTo(o.total, 0);
    const centers = g.nodes.filter((n) => n.type === "cost_center").reduce((a, n) => a + (n.cost ?? 0), 0);
    expect(centers).toBeCloseTo(o.total, 0);

    const assistant = node(g, "agent", "AI Assistant (production)");
    expect(has(g, node(g, "cost_center", "Product (cost of sales)").id, "pays", assistant.id)).toBe(true);
    expect(has(g, assistant.id, "connects", node(g, "connector", "Northwind Cloud API").id)).toBe(true);
    // Billed straight to a use case, no agent in between.
    expect(has(g, node(g, "use_case", "Coding assistants in R&D").id, "uses", node(g, "tool", "GitHub Copilot Business").id)).toBe(true);
    const retired = node(g, "use_case", "Meeting transcription");
    expect(retired.inactive).toBe(true);
    expect(retired.cost).toBe(0);
    expect(g.unconverted).toBe(0);
  });

  it("counts lines it cannot convert instead of guessing a rate", async () => {
    const g = await asTenant(driver, northwind, (sql) => estateGraph(sql, "2026-09-01"));
    expect(g.unconverted).toBeGreaterThan(0);
    // No DKK rate for September either, so even the EUR lines stay out.
    expect(node(g, "tool", "n8n Cloud").cost).toBe(0);
    expect(g.nodes.every((n) => !n.cost)).toBe(true);
  });
});
