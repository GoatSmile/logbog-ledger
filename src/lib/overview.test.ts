import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, type Driver, type TenantContext } from "./db";
import { NORTHWIND_HOURLY_VALUE_DKK, openDemoDriver } from "./demo";
import { DEMO_NOW } from "./clock";
import { companyOverview, setHourlyValue, type CompanyOverview } from "./overview";
import { NORTHWIND_TENANT } from "./seed-northwind";

// The demo database: the Northwind seed, the checked-in ECB rates and DKK 450/h,
// so these are the numbers the demo's Overview page shows.
let driver: Driver;
let ctx: TenantContext;
let o: CompanyOverview;
const now = new Date(DEMO_NOW);

beforeAll(async () => {
  driver = await openDemoDriver({} as NodeJS.ProcessEnv);
  const [row] = await asSystem(driver, (sql) =>
    sql.query<{ tenantId: string; personId: string }>(
      `select t.id as "tenantId", p.id as "personId" from logbog.tenants t, logbog.people p
        where t.name = $1 and p.email = 'aiops@northwind-demo.example'`,
      [NORTHWIND_TENANT],
    ),
  );
  ctx = { ...row, role: "viewer" };
  o = await asTenant(driver, ctx, (sql) => companyOverview(sql, now));
});
afterAll(() => driver.close());

describe("company overview, illustrative Northwind", () => {
  it("shows October's bill against September, over six months", () => {
    expect(o.tenant).toBe(NORTHWIND_TENANT);
    expect(o.month).toBe("2026-10-01");
    expect(o.currency).toBe("DKK");
    expect(o.months).toHaveLength(6);
    expect(Math.round(o.bill.amount)).toBe(39332);
    expect(o.bill.changePct).toBe(24);
    expect(o.byMonth.at(-1)).toBe(o.bill.amount);
  });

  it("counts October's measured hours against the claims of use cases past intake", () => {
    expect(o.hours.month).toBe("2026-10-01");
    expect(o.hours.measured).toBe(49 + 16 + 9 + 52);
    // Triage 60, commissioning 40, RFP 25, coding 80; translation is at intake, meetings retired.
    expect(o.hours.claimed).toBe(205);
    expect(o.hours.pct).toBe(61);
    expect(o.hourlyValue).toBe(NORTHWIND_HOURLY_VALUE_DKK);
    expect(o.hours.value).toBe(126 * 450);
    expect(o.hours.measuringUseCases).toBe(4);
  });

  it("sets value against the cost of the use cases that measured hours, not the whole bill", () => {
    const measuring = o.useCases.filter((u) => u.measuredHours !== null);
    const cost = measuring.reduce((s, u) => s + u.cost, 0);
    expect(o.hours.measuringCost).toBeCloseTo(cost, 1);
    expect(o.hours.measuringCost).toBeLessThan(o.bill.amount);
    expect(o.hours.roi).toBe(Math.round((56700 / o.hours.measuringCost) * 10) / 10);
    expect(Math.round(o.hours.measuringCost)).toBe(EXPECTED.measuringCost);
    expect(o.hours.roi).toBe(EXPECTED.roi);
  });

  it("shows spend with no use case as unowned", () => {
    expect(Math.round(o.unowned.amount)).toBe(12818);
    expect(o.unowned.share).toBe(33);
  });

  it("turns the top alerts into three decisions about three different problems", () => {
    expect(o.decisions).toHaveLength(3);
    expect(new Set(o.decisions.map((d) => d.kind)).size).toBe(3);
    expect(o.decisions.map((d) => [d.kind, d.decision, d.owner])).toEqual(EXPECTED.decisions);
    expect(o.alertCount).toBeGreaterThan(3);
  });

  it("lists use cases by value for money, the retired one last as dropped", () => {
    expect(o.useCases.map((u) => [u.title.split(" ")[0], u.decision, u.valuePerCost])).toEqual(EXPECTED.useCases);
    const triage = o.useCases.find((u) => u.title.startsWith("Support"))!;
    expect(triage).toMatchObject({ stage: "controlled_production", claimedHours: 60, measuredHours: 49, value: 49 * 450 });
  });
});

describe("company overview without an hourly value", () => {
  it("keeps the hours and gives no money value or ratio", async () => {
    await asSystem(driver, (sql) => setHourlyValue(sql, ctx.tenantId, null));
    const bare = await asTenant(driver, ctx, (sql) => companyOverview(sql, now));
    await asSystem(driver, (sql) => setHourlyValue(sql, ctx.tenantId, NORTHWIND_HOURLY_VALUE_DKK));
    expect(bare.hourlyValue).toBeNull();
    expect(bare.hours.measured).toBe(126);
    expect(bare.hours.value).toBeNull();
    expect(bare.hours.roi).toBeNull();
    expect(bare.useCases.every((u) => u.value === null && u.valuePerCost === null)).toBe(true);
  });
});


const EXPECTED = {
  // Triage DKK 5,105 + coding 9,582 + commissioning 734 + RFP 367 in October.
  measuringCost: 15788,
  roi: 3.6,
  decisions: [
    ["budget_exceeded", "fix", "Head of R&D"],
    ["orphaned_key", "drop", null],
    ["budget_approaching", "decide", "CFO"],
  ] as unknown[],
  useCases: [
    ["RFP", "fix", 11],
    ["Commissioning", "keep", 9.8],
    ["Support", "keep", 4.3],
    ["Coding", "decide", 2.4],
    ["Manufacturing", "fix", null],
    ["Website", "decide", null],
    ["Meeting", "drop", null],
  ] as unknown[],
};
