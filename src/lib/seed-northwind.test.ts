import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { saveRates } from "./fx";
import { gatesFor } from "./gates";
import { NORTHWIND_TENANT, seedNorthwind } from "./seed-northwind";
import { seedDemo } from "./seed";
import { spendOverview } from "./spend";
import { steeringReport } from "./report";

let driver: Driver;
let ctx: TenantContext;

beforeAll(async () => {
  driver = await openMemoryDriver();
  await seedDemo(driver);
  await seedNorthwind(driver);
  const tenantId = await seedNorthwind(driver); // a re-run replaces, it does not duplicate
  const [p] = await asSystem(driver, (sql) =>
    sql.query<{ id: string }>("select id from logbog.people where email = 'aiops@northwind-demo.example'"),
  );
  ctx = { tenantId, personId: p.id, role: "owner" };
  await asSystem(driver, (sql) =>
    saveRates(sql, ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"].flatMap((m) => [
      { month: `${m}-01`, currency: "USD", perEur: 1.15 },
      { month: `${m}-01`, currency: "DKK", perEur: 7.46 },
    ])),
  );
});
afterAll(() => driver.close());

describe("illustrative Northwind tenant", () => {
  it("is one tenant with a notice, reporting in DKK", async () => {
    const rows = await asSystem(driver, (sql) =>
      sql.query<{ notice: string; reporting_currency: string }>("select notice, reporting_currency from logbog.tenants where name = $1", [NORTHWIND_TENANT]),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].notice).toMatch(/made up/);
    expect(rows[0].reporting_currency).toBe("DKK");
  });

  it("fills every view: spend by category, who pays and use case, with some spend unattributed", async () => {
    const o = await asTenant(driver, ctx, (sql) => spendOverview(sql, "2026-10-01", 6));
    expect(o.unconverted).toEqual([]);
    expect(o.categories.map((c) => c.kind)).toEqual(["assistant", "coding", "model_api", "agent_platform", "automation", "other"]);
    expect(o.costCenters.map((c) => c.label)).toContain("Customer Support");
    expect(o.costCenters.at(-1)?.label).toBe("Not recorded");
    expect(o.useCases.at(-1)).toMatchObject({ label: "Not attributed" });
    expect(o.useCases.at(-1)!.total).toBeGreaterThan(0);
  });

  it("has a steering report with decisions and measured hours for October", async () => {
    const r = await asTenant(driver, ctx, (sql) => steeringReport(sql, "2026-10-01"));
    expect(r.decisions.map((d) => d.decision)).toEqual(["rejected"]);
    expect(r.hoursSaved).toBe(49 + 16 + 9 + 52);
  });

  it("reports in one currency, with the in-product assistant's cost per answer and its sources", async () => {
    const r = await asTenant(driver, ctx, (sql) => steeringReport(sql, "2026-10-01"));
    expect(r.currency).toBe("DKK");
    expect(r.totals.all).toHaveLength(1);
    expect(r.totals.all[0].currency).toBe("DKK");
    for (const u of r.useCases) expect(u.costs.every((c) => c.currency === "DKK")).toBe(true);
    const assistant = r.useCases.find((u) => u.title.startsWith("Manufacturing AI Assistant"))!;
    // Production deployment EUR 1,210 × 7.46 = DKK 9,026.60, over 2,140 answers; staging (R&D) is left out.
    expect(assistant.answers).toBe(2140);
    expect(assistant.costPerAnswer).toEqual([{ currency: "DKK", amount: 4.22 }]);
    expect(assistant.costs).toEqual([{ currency: "DKK", amount: 10444 }]); // EUR 1,400 × 7.46
    expect(assistant.perAnswerNote).toMatch(/Deployment assistant-prod \(paid by Product \(cost of sales\)\)/);
    expect(assistant.perAnswerNote).toMatch(/Deployment assistant-staging is development, paid by R&D, which is why Product \(cost of sales\) shows less than the Azure OpenAI total/);
    expect(r.sources).toEqual([expect.objectContaining({ kind: "sample" })]);
  });

  it("has each use case added before its first gate, by someone in the job at the time", async () => {
    const rows = await asTenant(driver, ctx, (sql) =>
      sql.query<{ title: string; addedBy: string; added: string; firstGate: string | null; firstAgent: string | null }>(
        `select u.title, p.display_name as "addedBy", to_char(u.created_at, 'YYYY-MM-DD') as added,
                (select to_char(min(g.decided_at), 'YYYY-MM-DD') from logbog.gate_decisions g where g.use_case_id = u.id) as "firstGate",
                (select to_char(min(a.created_at), 'YYYY-MM-DD') from logbog.agents a where a.use_case_id = u.id) as "firstAgent"
           from logbog.use_cases u join logbog.people p on p.id = u.created_by`,
      ),
    );
    expect(rows).toHaveLength(7);
    for (const r of rows) {
      // The AI Operations Specialist starts in May 2026; earlier use cases come from the Head of Operations.
      expect(r.addedBy).toBe(r.added < "2026-05-01" ? "Head of Operations" : "AI Operations Specialist");
      if (r.firstGate) expect(r.added < r.firstGate).toBe(true);
      if (r.firstAgent) expect(r.added <= r.firstAgent).toBe(true);
    }
    expect(rows.filter((r) => r.addedBy === "AI Operations Specialist").map((r) => r.title).sort()).toEqual([
      "Commissioning report drafting",
      "RFP and security questionnaire answers",
      "Support ticket triage and draft replies",
      "Website and datasheet translation (DE, PL)",
    ]);
  });

  it("lets the RFP pilot's next gate show a failing evaluation check", async () => {
    const [{ id }] = await asTenant(driver, ctx, (sql) =>
      sql.query<{ id: string }>("select id from logbog.use_cases where title like 'RFP%'"),
    );
    const [next] = await asTenant(driver, ctx, (sql) => gatesFor(sql, id, new Date("2026-10-31T12:00:00Z")));
    expect(next.to).toBe("controlled_production");
    expect(next.checks.find((c) => c.id === "evaluation")?.ok).toBe(false);
  });
});
