import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { decideGate } from "./gates";
import { recordMeasurement } from "./ledger";
import { costLinesCsv, csvField, steeringReport, toCsv, useCasesCsv } from "./report";
import { seedDemo, type SeedResult } from "./seed";

const OCT = "2026-10-01";
let driver: Driver;
let s: SeedResult;
let owner: TenantContext;

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  owner = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  await asTenant(driver, owner, (sql) =>
    recordMeasurement(sql, owner, { useCaseId: s.munrUseCaseId, month: OCT, hoursSaved: 36, otherBenefit: "", method: "Time sheets" }),
  );
  await asTenant(driver, owner, (sql) =>
    decideGate(
      sql,
      owner,
      { useCaseId: s.munrUseCaseId, to: "retired", decision: "rejected", attestations: {}, note: "Keep it" },
      new Date("2026-10-20T09:00:00Z"),
    ),
  );
});
afterAll(() => driver.close());

describe("steering report", () => {
  it("splits spend into attributed and not, per currency", async () => {
    const r = await asTenant(driver, owner, (sql) => steeringReport(sql, OCT));
    expect(r.totals).toEqual({
      all: [
        { currency: "EUR", amount: 20 },
        { currency: "USD", amount: 217.5 },
      ],
      attributed: [{ currency: "USD", amount: 194.4 }],
      unattributed: [
        { currency: "EUR", amount: 20 },
        { currency: "USD", amount: 23.1 },
      ],
    });
  });

  it("lists use cases with the month's cost, measured hours and cost per hour, and the month's decisions", async () => {
    const r = await asTenant(driver, owner, (sql) => steeringReport(sql, OCT));
    expect(r.useCases).toEqual([
      expect.objectContaining({
        title: "Field-team call follow-up (MUNR)",
        stage: "pilot",
        measuredHours: 36,
        costs: [{ currency: "USD", amount: 194.4 }],
        costPerHour: [{ currency: "USD", amount: 5.4 }],
      }),
    ]);
    expect(r.hoursSaved).toBe(36);
    expect(r.decisions).toEqual([
      expect.objectContaining({ to: "retired", decision: "rejected", decidedAt: "2026-10-20", selfApproved: true }),
    ]);
    expect(r.agents).toMatchObject({ active: 1, total: 1 });
    const sep = await asTenant(driver, owner, (sql) => steeringReport(sql, "2026-09-01"));
    expect(sep.decisions).toEqual([]);
  });

  it("exports use cases and cost lines as CSV", async () => {
    const r = await asTenant(driver, owner, (sql) => steeringReport(sql, OCT));
    expect(useCasesCsv(r).split("\r\n")[1]).toBe(
      "2026-10,Field-team call follow-up (MUNR),pilot,Valent Owner,40,36,Time sheets,USD,194.4,5.4",
    );
    const lines = await asTenant(driver, owner, (sql) => costLinesCsv(sql, OCT));
    expect(lines.split("\r\n")[0]).toBe("month,vendor,tool,billing_key,agent,use_case,currency,amount,source,imported_at");
    expect(lines).toContain("2026-10,Anthropic,Anthropic API,key:apikey_demo_munr,MUNR secretary,Field-team call follow-up (MUNR),USD,182.4000,sample,");
    expect(lines).not.toContain("Workshop");
  });
});

describe("csv", () => {
  it("quotes separators and neutralises formulas but not negative numbers", () => {
    expect(csvField('a "b", c')).toBe('"a ""b"", c"');
    expect(csvField("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvField("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvField("-12.5")).toBe("-12.5");
    expect(csvField(null)).toBe("");
    expect(toCsv(["x"], [["line\nbreak"]])).toBe('x\r\n"line\nbreak"\r\n');
  });
});

describe("tenant deletion", () => {
  it("removes every row of the tenant and nothing of another", async () => {
    const { asSystem } = await import("./db");
    const tables = [
      "members", "use_cases", "tools", "agents", "connectors", "agent_connectors", "billing_keys", "cost_lines",
      "evaluations", "gate_decisions", "agent_versions", "api_tokens", "import_runs", "value_measurements",
    ];
    const count = (tenantId: string) =>
      asSystem(driver, async (sql) => {
        let n = 0;
        for (const t of tables) {
          const [r] = await sql.query<{ n: number }>(`select count(*)::int as n from logbog.${t} where tenant_id = $1`, [tenantId]);
          n += r.n;
        }
        return n;
      });
    const valentBefore = await count(s.valentId);
    expect(await count(s.workshopId)).toBeGreaterThan(0);
    await asSystem(driver, (sql) => sql.query("delete from logbog.tenants where id = $1", [s.workshopId]));
    expect(await count(s.workshopId)).toBe(0);
    expect(await count(s.valentId)).toBe(valentBefore);
  });
});
