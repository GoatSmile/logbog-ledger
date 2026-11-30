import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { contextFromToken, issueToken } from "./auth";
import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { saveRates } from "./fx";
import {
  answersIn,
  costFor,
  createUseCase,
  currentMonth,
  ForbiddenError,
  getUseCase,
  listAgents,
  listBillingKeys,
  listUseCases,
  mapBillingKey,
  parseMappingTarget,
  recordMeasurement,
  registerAgent,
  unattributedSpend,
  useCaseCostHistory,
  valueSummary,
} from "./ledger";
import { costForSchema, intakeSchema, measurementSchema, registerAgentSchema } from "./schemas";
import { seedDemo, type SeedResult } from "./seed";
import { spendOverview } from "./spend";

const NOW = new Date("2026-10-30T12:00:00Z");
const OCT = "2026-10-01";

let driver: Driver;
let s: SeedResult;
let valent: TenantContext;
let workshop: TenantContext;
let viewer: TenantContext;

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, NOW))!;
  valent = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  viewer = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
  workshop = { tenantId: s.workshopId, personId: s.workshopOwnerId, role: "owner" };
});

afterAll(() => driver.close());

describe("migrations", () => {
  it("records each applied file in the Supabase migration ledger", async () => {
    const rows = await asSystem(driver, (sql) =>
      sql.query<{ name: string }>("select name from supabase_migrations.schema_migrations"),
    );
    expect(rows.map((r) => r.name)).toContain("01_schema");
  });

  it("does not seed twice", async () => {
    expect(await seedDemo(driver, NOW)).toBeNull();
  });
});

describe("tenant isolation (RLS)", () => {
  it("shows each tenant only its own agents", async () => {
    const v = await asTenant(driver, valent, (sql) => listAgents(sql, OCT));
    const j = await asTenant(driver, workshop, (sql) => listAgents(sql, OCT));
    expect(v.map((a) => a.name)).toEqual(["MUNR secretary"]);
    expect(j.map((a) => a.name)).toEqual(["Order intake assistant"]);
  });

  it("refuses a row written with another tenant's id", async () => {
    await expect(
      asTenant(driver, valent, (sql) =>
        sql.query("insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, 'x', 'x', 'other')", [s.workshopId]),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot read api_tokens or see another tenant's people", async () => {
    await expect(asTenant(driver, valent, (sql) => sql.query("select * from logbog.api_tokens"))).rejects.toThrow(
      /permission denied/,
    );
    const people = await asTenant(driver, valent, (sql) => sql.query<{ email: string }>("select email from logbog.people"));
    expect(people.map((p) => p.email).sort()).toEqual(["owner@valent.test", "viewer@valent.test"]);
  });

  it("sees nothing without a tenant set", async () => {
    const rows = await driver.transaction(async (sql) => {
      await sql.query("set local role logbog_app");
      return sql.query("select * from logbog.agents");
    });
    expect(rows).toEqual([]);
  });

  it("rejects an owner who is not a member of the tenant", async () => {
    const input = intakeSchema.parse({ title: "Cross-tenant owner", ownerPersonId: s.workshopOwnerId });
    await expect(asTenant(driver, valent, (sql) => createUseCase(sql, valent, input))).rejects.toThrow(/foreign key/);
  });
});

describe("intake", () => {
  it("parses comma lists and empty numbers", () => {
    const v = intakeSchema.parse({
      title: "  AP matching ",
      ownerPersonId: "8f1f6d5e-2b7a-4c1e-9a3b-0d2c4e6f8a10",
      systemsTouched: "Business Central, , SharePoint",
    });
    expect(v.title).toBe("AP matching");
    expect(v.systemsTouched).toEqual(["Business Central", "SharePoint"]);
    expect(v.claimedHoursPerMonth).toBeUndefined();
  });

  it("rejects a missing title and negative hours", () => {
    const r = intakeSchema.safeParse({ title: "", ownerPersonId: s.valentOwnerId, claimedHoursPerMonth: -1 });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path[0]).sort()).toEqual(["claimedHoursPerMonth", "title"]);
  });

  it("creates a use case at stage intake", async () => {
    const input = intakeSchema.parse({ title: "AP matching", ownerPersonId: s.valentOwnerId, claimedHoursPerMonth: "12.5" });
    const id = await asTenant(driver, valent, (sql) => createUseCase(sql, valent, input));
    const rows = await asTenant(driver, valent, (sql) => listUseCases(sql, OCT));
    const row = rows.find((r) => r.id === id)!;
    expect(row).toMatchObject({ stage: "intake", claimedHoursPerMonth: 12.5, agentCount: 0, costs: [] });
  });

  it("refuses a viewer", async () => {
    const input = intakeSchema.parse({ title: "Nope", ownerPersonId: s.valentViewerId });
    await expect(asTenant(driver, viewer, (sql) => createUseCase(sql, viewer, input))).rejects.toThrow(ForbiddenError);
  });
});

describe("cost", () => {
  it("adds a use case's own lines to its agents' lines, per currency", async () => {
    const r = await asTenant(driver, valent, (sql) =>
      costFor(sql, costForSchema.parse({ useCaseId: s.munrUseCaseId, month: "2026-10" })),
    );
    expect(r.totals).toEqual([{ currency: "USD", amount: 194.4 }]);
    expect(r.lines.map((l) => l.via).sort()).toEqual(["agent", "use_case"]);
  });

  it("counts an agent's lines only, by name", async () => {
    const r = await asTenant(driver, valent, (sql) =>
      costFor(sql, costForSchema.parse({ agentName: "MUNR secretary", month: "2026-09" })),
    );
    expect(r.totals).toEqual([{ currency: "USD", amount: 164.1 }]);
  });

  it("does not find another tenant's agent", async () => {
    await expect(
      asTenant(driver, workshop, (sql) => costFor(sql, costForSchema.parse({ agentId: s.munrAgentId, month: "2026-10" }))),
    ).rejects.toThrow(/No agent/);
  });

  it("refuses a line attributed to both an agent and a use case", async () => {
    await expect(
      asSystem(driver, async (sql) => {
        const [tool] = await sql.query<{ id: string }>("select id from logbog.tools where tenant_id = $1 limit 1", [s.valentId]);
        await sql.query(
          `insert into logbog.cost_lines (tenant_id, tool_id, agent_id, use_case_id, month, amount, currency, source)
           values ($1, $2, $3, $4, '2026-10-01', 1, 'USD', 'test')`,
          [s.valentId, tool.id, s.munrAgentId, s.munrUseCaseId],
        );
      }),
    ).rejects.toThrow(/check constraint/);
  });

  it("needs exactly one subject and a YYYY-MM month", () => {
    expect(costForSchema.safeParse({ month: "2026-10" }).success).toBe(false);
    expect(costForSchema.safeParse({ agentName: "a", useCaseId: s.munrUseCaseId, month: "2026-10" }).success).toBe(false);
    expect(costForSchema.safeParse({ agentName: "a", month: "2026-13" }).success).toBe(false);
  });

  it("currentMonth is the first of the UTC month", () => {
    expect(currentMonth(new Date("2026-12-31T23:30:00-02:00"))).toBe("2027-01-01");
  });
});

describe("agents and tokens", () => {
  it("registers an agent with new tool and connectors, and records a version", async () => {
    const input = registerAgentSchema.parse({
      name: "Spend reporter",
      toolName: "n8n",
      model: "claude-haiku-5-5",
      connectors: ["Logbog", "SharePoint"],
    });
    const id = await asTenant(driver, valent, (sql) => registerAgent(sql, valent, input, "mcp"));
    const agents = await asTenant(driver, valent, (sql) => listAgents(sql, OCT));
    expect(agents.find((a) => a.id === id)).toMatchObject({ tool: "n8n", source: "mcp", connectors: ["Logbog", "SharePoint"] });
    const versions = await asTenant(driver, valent, (sql) =>
      sql.query("select 1 from logbog.agent_versions where agent_id = $1", [id]),
    );
    expect(versions).toHaveLength(1);
  });

  it("refuses a duplicate name", async () => {
    const input = registerAgentSchema.parse({ name: "MUNR secretary" });
    await expect(asTenant(driver, valent, (sql) => registerAgent(sql, valent, input, "mcp"))).rejects.toThrow(/already/);
  });

  it("resolves an issued token and stops resolving it once revoked", async () => {
    const token = await issueToken(driver, s.valentId, s.valentOwnerId, "test");
    expect(await contextFromToken(driver, token)).toEqual(valent);
    expect(await contextFromToken(driver, `${token}x`)).toBeNull();
    await asSystem(driver, (sql) => sql.query("update logbog.api_tokens set revoked_at = now() where label = 'test'"));
    expect(await contextFromToken(driver, token)).toBeNull();
  });
});

describe("use-case detail", () => {
  it("returns the intake fields and null for unknown, malformed or foreign ids", async () => {
    const d = await asTenant(driver, valent, (sql) => getUseCase(sql, s.munrUseCaseId));
    expect(d).toMatchObject({ stage: "pilot", owner: "Valent Owner", claimedHoursPerMonth: 40, systemsTouched: ["Calendar", "Telephony"] });
    expect(await asTenant(driver, valent, (sql) => getUseCase(sql, "not-a-uuid"))).toBeNull();
    expect(await asTenant(driver, workshop, (sql) => getUseCase(sql, s.munrUseCaseId))).toBeNull();
  });

  it("gives a gap-free cost history with agent and use-case lines summed", async () => {
    const h = await asTenant(driver, valent, (sql) => useCaseCostHistory(sql, s.munrUseCaseId, OCT, 3));
    // No USD rate in this database: the cost stays in USD rather than being guessed.
    expect(h.map(({ month, costs, billed, viaAgents }) => ({ month, costs, billed, viaAgents }))).toEqual([
      { month: "2026-08-01", costs: [], billed: [], viaAgents: [] },
      { month: "2026-09-01", costs: [{ currency: "USD", amount: 164.1 }], billed: [{ currency: "USD", amount: 164.1 }], viaAgents: [{ currency: "USD", amount: 164.1 }] },
      { month: "2026-10-01", costs: [{ currency: "USD", amount: 194.4 }], billed: [{ currency: "USD", amount: 194.4 }], viaAgents: [{ currency: "USD", amount: 182.4 }] },
    ]);
    expect(h[2].parts.map((p) => [p.tool, p.viaAgent])).toEqual([
      ["Anthropic API", true],
      ["OpenAI API", false],
    ]);
  });
});

describe("billing-key mapping", () => {
  it("lists unmapped keys first with the month's cost, and totals unattributed spend", async () => {
    const keys = await asTenant(driver, valent, (sql) => listBillingKeys(sql, OCT));
    expect(keys.map((k) => [k.externalId, k.agent])).toEqual([
      ["key:apikey_demo_stray", null],
      ["key:apikey_demo_munr", "MUNR secretary"],
    ]);
    expect(keys[0].costs).toEqual([{ currency: "USD", amount: 23.1 }]);
    const spend = await asTenant(driver, valent, (sql) => unattributedSpend(sql, OCT));
    expect(spend).toEqual([
      { currency: "EUR", amount: 20 },
      { currency: "USD", amount: 23.1 },
    ]);
  });

  it("re-attributes imported history when a key is mapped, and back when unmapped", async () => {
    const [stray] = await asTenant(driver, valent, (sql) => listBillingKeys(sql, OCT));
    const moved = await asTenant(driver, valent, (sql) =>
      mapBillingKey(sql, valent, stray.id, parseMappingTarget(`use_case:${s.munrUseCaseId}`)),
    );
    expect(moved).toBe(1);
    const uc = await asTenant(driver, valent, (sql) =>
      costFor(sql, costForSchema.parse({ useCaseId: s.munrUseCaseId, month: "2026-10" })),
    );
    expect(uc.totals).toEqual([{ currency: "USD", amount: 217.5 }]);
    await asTenant(driver, valent, (sql) => mapBillingKey(sql, valent, stray.id, parseMappingTarget("")));
    const spend = await asTenant(driver, valent, (sql) => unattributedSpend(sql, OCT));
    expect(spend).toContainEqual({ currency: "USD", amount: 23.1 });
  });

  it("refuses viewers, foreign targets and malformed values", async () => {
    const [stray] = await asTenant(driver, valent, (sql) => listBillingKeys(sql, OCT));
    await expect(
      asTenant(driver, viewer, (sql) => mapBillingKey(sql, viewer, stray.id, { kind: "none" })),
    ).rejects.toThrow(ForbiddenError);
    const [workshopAgent] = await asTenant(driver, workshop, (sql) => listAgents(sql, OCT));
    await expect(
      asTenant(driver, valent, (sql) => mapBillingKey(sql, valent, stray.id, { kind: "agent", id: workshopAgent.id })),
    ).rejects.toThrow(/foreign key/);
    expect(() => parseMappingTarget("agent:nope")).toThrow();
  });
});

describe("value", () => {
  it("records, corrects and summarises measured benefit against the claim, with cost per hour", async () => {
    const m = (month: string, hoursSaved: number | string, method = "Time sheets") =>
      asTenant(driver, valent, (sql) =>
        recordMeasurement(sql, valent, measurementSchema.parse({ useCaseId: s.munrUseCaseId, month, hoursSaved, method })),
      );
    await m("2026-09", 20);
    await m("2026-10", 25);
    await m("2026-10", 36, "Time sheets, corrected"); // overwrites October
    const v = await asTenant(driver, valent, (sql) => valueSummary(sql, s.munrUseCaseId, OCT, 2));
    // Measured = the latest measured month (October, 36 h), not the mean of the months: one definition on every page.
    expect(v).toMatchObject({
      claimedHoursPerMonth: 40,
      measuredHoursPerMonth: 36,
      measuredMonth: "2026-10-01",
      measuredMonths: 2,
      realisation: 0.9,
    });
    expect(v.latest?.month).toBe("2026-10-01");
    const [row] = (await asTenant(driver, valent, (sql) => listUseCases(sql, OCT))).filter((u) => u.id === s.munrUseCaseId);
    expect(row).toMatchObject({ measuredHoursPerMonth: 36, measuredMonth: "2026-10-01" });
    const sept = await asTenant(driver, valent, (sql) => listUseCases(sql, "2026-09-01"));
    expect(sept.find((u) => u.id === s.munrUseCaseId)).toMatchObject({ measuredHoursPerMonth: 20, measuredMonth: "2026-09-01" });
    expect(v.months[1]).toMatchObject({ month: "2026-10-01", hoursSaved: 36, method: "Time sheets, corrected" });
    // October use-case cost: 182.40 agent + 12 use-case line (the stray key was unmapped again above).
    expect(v.months[1].costPerHour).toEqual([{ currency: "USD", amount: 5.4 }]);
  });

  it("needs a method and some benefit, and refuses viewers", async () => {
    expect(measurementSchema.safeParse({ useCaseId: s.munrUseCaseId, month: "2026-10", hoursSaved: "", method: "x" }).success).toBe(false);
    expect(measurementSchema.safeParse({ useCaseId: s.munrUseCaseId, month: "2026-10", hoursSaved: 3, method: " " }).success).toBe(false);
    const input = measurementSchema.parse({ useCaseId: s.munrUseCaseId, month: "2026-10", otherBenefit: "Fewer missed calls", method: "CRM" });
    await expect(asTenant(driver, viewer, (sql) => recordMeasurement(sql, viewer, input))).rejects.toThrow(ForbiddenError);
  });
});

describe("one currency on every page", () => {
  it("converts every cost column into the reporting currency exactly as the spend page does", async () => {
    // EUR reporting currency; 1 EUR = 1.25 USD in October.
    await asSystem(driver, (sql) => saveRates(sql, [{ month: OCT, currency: "USD", perEur: 1.25 }], "test"));
    try {
      const o = await asTenant(driver, valent, (sql) => spendOverview(sql, OCT, 1));
      const munr = o.useCases.find((u) => u.key === s.munrUseCaseId)!;
      const [row] = (await asTenant(driver, valent, (sql) => listUseCases(sql, OCT))).filter((u) => u.id === s.munrUseCaseId);
      // 194.40 USD / 1.25 = 155.52 EUR.
      expect(row.costs).toEqual([{ currency: "EUR", amount: 155.52 }]);
      expect(row.costs[0].amount).toBe(munr.byMonth[0]);
      expect(row.billed).toEqual([{ currency: "USD", amount: 194.4 }]);

      const agent = (await asTenant(driver, valent, (sql) => listAgents(sql, OCT))).find((a) => a.name === "MUNR secretary")!;
      expect(agent.costs).toEqual([{ currency: "EUR", amount: 145.92 }]);
      const stray = (await asTenant(driver, valent, (sql) => listBillingKeys(sql, OCT))).find((k) => k.externalId === "key:apikey_demo_stray")!;
      expect(stray.costs).toEqual([{ currency: "EUR", amount: 18.48 }]);
      expect(stray.billed).toEqual([{ currency: "USD", amount: 23.1 }]);
      // 20 EUR + 23.10 USD as one amount; the spend page's "Not attributed" row says the same.
      expect(await asTenant(driver, valent, (sql) => unattributedSpend(sql, OCT))).toEqual([{ currency: "EUR", amount: 38.48 }]);
      expect(o.useCases.find((u) => u.key === "none")!.total).toBe(38.48);

      const c = await asTenant(driver, valent, (sql) => costFor(sql, costForSchema.parse({ useCaseId: s.munrUseCaseId, month: "2026-10" })));
      expect(c.totals).toEqual([{ currency: "EUR", amount: 155.52 }]);
      expect(c.billed).toEqual([{ currency: "USD", amount: 194.4 }]);
      const v = await asTenant(driver, valent, (sql) => valueSummary(sql, s.munrUseCaseId, OCT, 1));
      expect(v.months[0].costs).toEqual([{ currency: "EUR", amount: 155.52 }]);
      expect(v.months[0].costPerHour).toEqual([{ currency: "EUR", amount: 4.32 }]); // 155.52 / 36 h
    } finally {
      await asSystem(driver, (sql) => sql.query("delete from logbog.fx_rates where source = 'test'"));
    }
  });

  it("reads answers out of an other-benefit note", () => {
    expect(answersIn("2140 questions answered at customer sites; rated 4.3/5")).toBe(2140);
    expect(answersIn("1,480 answers given")).toBe(1480);
    expect(answersIn("Fewer missed calls")).toBeNull();
    expect(answersIn("rated 4.3/5")).toBeNull();
  });
});
