import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { alertCounts, alertsFor, budgetReport } from "./alerts";
import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { saveRates } from "./fx";
import { seedDemo, type SeedResult } from "./seed";
import { seedNorthwind } from "./seed-northwind";

const NOW = new Date("2026-10-31T12:00:00Z");
const USD = 7.46 / 1.15; // DKK per USD at the test rates

let driver: Driver;
let s: SeedResult;
let northwind: TenantContext;
let valent: TenantContext;

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  valent = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  const tenantId = await seedNorthwind(driver);
  const [p] = await asSystem(driver, (sql) =>
    sql.query<{ id: string }>("select id from logbog.people where email = 'aiops@northwind-demo.example'"),
  );
  northwind = { tenantId, personId: p.id, role: "viewer" };
  // Rates for Northwind's months only; Valent's October USD lines have a rate, its EUR line needs none.
  await asSystem(driver, (sql) =>
    saveRates(sql, ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"].flatMap((m) => [
      { month: `${m}-01`, currency: "USD", perEur: 1.15 },
      { month: `${m}-01`, currency: "DKK", perEur: 7.46 },
    ])),
  );
});
afterAll(() => driver.close());

describe("alerts for the illustrative Northwind tenant", () => {
  it("warns about the seeded scenarios, worst first", async () => {
    const alerts = await asTenant(driver, northwind, (sql) => alertsFor(sql, NOW));
    expect(alerts.map((a) => [a.severity, a.kind])).toEqual([
      ["critical", "budget_exceeded"],
      ["critical", "orphaned_key"],
      ["warning", "budget_approaching"],
      ["warning", "budget_approaching"],
      ["warning", "spend_spike"],
      ["warning", "paid_before_approval"],
      ["warning", "shadow_ai"],
      ["warning", "unattributed_spend"],
      ["warning", "value_below_claim"],
      ["warning", "evaluation_stale"],
      ["info", "gate_rejected"],
    ]);
    for (const a of alerts) {
      expect(a.title.length).toBeLessThanOrEqual(80);
      expect(a.link).toMatch(/^\/(use-cases\/[0-9a-f-]+|billing|spend)$/);
    }
    expect(new Set(alerts.map((a) => a.id)).size).toBe(alerts.length);
    const titles = alerts.map((a) => a.title);
    expect(titles).toContain("Product (cost of sales) is over budget in Oct 2026");
    expect(titles).toContain("Orphaned key: API key contractor-2025 (owner left) on Anthropic API");
    expect(titles).toContain("Customer Support at 87% of its monthly budget");
    expect(titles).toContain("Shadow AI: ChatGPT Plus (expensed) paid outside a company agreement");
    expect(titles).toContain("Paid before approval: Website and datasheet translation (DE, PL)");
    expect(titles).toContain("Evaluation overdue: Manufacturing AI Assistant (in the product)");
    expect(titles).toContain("Gate rejected: RFP and security questionnaire answers");
  });

  it("puts actual against limit on budget alerts, in DKK", async () => {
    const alerts = await asTenant(driver, northwind, (sql) => alertsFor(sql, NOW));
    const product = alerts.find((a) => a.kind === "budget_exceeded")!;
    expect(product.budget).toEqual({ actual: 9026.6, limit: 8500, warnAtPct: 80, currency: "DKK" }); // EUR 1,210 × 7.46
    expect(product.detail).toMatch(/DKK 9,027 spent so far in Oct 2026 against a DKK 8,500 monthly budget \(106%\)/);
  });

  it("names the spike by use case, with the tool behind it, and does not repeat it per tool", async () => {
    const spikes = (await asTenant(driver, northwind, (sql) => alertsFor(sql, NOW))).filter((a) => a.kind === "spend_spike");
    expect(spikes).toHaveLength(1);
    // Claude Code 410 → 980 USD plus GitHub Copilot 22 → 24 seats × 19 USD: 828 → 1,436 USD.
    expect(spikes[0].title).toBe("Coding assistants in R&D: spend up 73% on last month");
    expect(spikes[0].detail).toContain(`DKK ${Math.round(1436 * USD).toLocaleString("en-GB")} in Oct 2026`);
    expect(spikes[0].detail).toContain("Most of the increase is on Anthropic API");
  });

  it("reports value below claim only after two months in a row", async () => {
    const alerts = await asTenant(driver, northwind, (sql) => alertsFor(sql, NOW));
    const below = alerts.filter((a) => a.kind === "value_below_claim");
    // Coding: 52 and 50 h against 80 claimed. Commissioning's 16 of 40 is one month only.
    expect(below.map((a) => a.title)).toEqual(["Coding assistants in R&D delivers 65% of the hours claimed"]);
  });

  it("depends on now, not on the clock", async () => {
    const sept = await asTenant(driver, northwind, (sql) => alertsFor(sql, new Date("2026-09-30T12:00:00Z")));
    expect(sept.every((a) => a.month <= "2026-09-01")).toBe(true);
    expect(sept.find((a) => a.kind === "evaluation_stale")).toBeUndefined(); // 71 days then
    expect(sept.find((a) => a.kind === "gate_rejected")).toBeUndefined(); // rejected 14 Oct
    const again = await asTenant(driver, northwind, (sql) => alertsFor(sql, NOW));
    expect(again).toEqual(await asTenant(driver, northwind, (sql) => alertsFor(sql, NOW)));
  });

  it("lists every budget with this month's spend and status", async () => {
    const r = await asTenant(driver, northwind, (sql) => budgetReport(sql, NOW));
    expect(r.currency).toBe("DKK");
    expect(r.month).toBe("2026-10-01");
    expect(r.budgets.map((b) => [b.label, b.status])).toEqual([
      ["Company total", "warning"],
      ["R&D", "ok"],
      ["Product (cost of sales)", "over"],
      ["Customer Support", "warning"],
      ["Sales", "ok"],
      ["Marketing", "ok"],
      ["Azure OpenAI", "ok"],
    ]);
    const azure = r.budgets.find((b) => b.scope === "tool")!;
    expect(azure.limitOriginal).toEqual({ currency: "EUR", amount: 1600 });
    expect(azure.limit).toBe(11936); // EUR 1,600 × 7.46
    expect(azure.pct).toBe(88); // EUR 1,400 of 1,600
  });

  it("counts alerts per severity for a nav badge", async () => {
    expect(await asTenant(driver, northwind, (sql) => alertCounts(sql, NOW))).toEqual({
      critical: 2,
      warning: 8,
      info: 1,
      total: 11,
    });
  });
});

describe("alerts for a tenant without budgets", () => {
  it("has no budgets and cannot see another tenant's", async () => {
    const r = await asTenant(driver, valent, (sql) => budgetReport(sql, NOW));
    expect(r.budgets).toEqual([]);
    const rows = await asTenant(driver, valent, (sql) => sql.query("select * from logbog.budgets"));
    expect(rows).toEqual([]);
  });

  it("counts a key that is new this month as unattributed, not yet orphaned, and no plan as shadow AI by default", async () => {
    // The stray key is first billed this month: nobody has had a month to map it yet.
    const alerts = await asTenant(driver, valent, (sql) => alertsFor(sql, NOW));
    expect(alerts.find((a) => a.kind === "orphaned_key")).toBeUndefined();
    expect(alerts.find((a) => a.kind === "unattributed_spend")?.detail).toMatch(/apikey_demo_stray/);
    expect(alerts.some((a) => a.kind === "shadow_ai")).toBe(false);
    expect(alerts.some((a) => a.kind.startsWith("budget"))).toBe(false);
  });

  it("warns when a month's spend has no rate instead of guessing", async () => {
    await asSystem(driver, (sql) => sql.query("update logbog.tenants set reporting_currency = 'SEK' where id = $1", [s.valentId]));
    try {
      const alerts = await asTenant(driver, valent, (sql) => alertsFor(sql, NOW));
      const missing = alerts.find((a) => a.kind === "missing_rate")!;
      expect(missing.severity).toBe("warning");
      expect(missing.detail).toMatch(/^EUR 20\.00 and USD 217\.50 is left out/);
    } finally {
      await asSystem(driver, (sql) => sql.query("update logbog.tenants set reporting_currency = 'EUR' where id = $1", [s.valentId]));
    }
  });

  it("lets an owner set a budget in their own tenant only", async () => {
    await asTenant(driver, valent, (sql) =>
      sql.query(
        `insert into logbog.budgets (tenant_id, scope, scope_ref, monthly_amount, currency, warn_at_pct, owner_person_id)
         values ($1, 'use_case', $2, 200, 'USD', 90, $3)`,
        [s.valentId, s.munrUseCaseId, s.valentOwnerId],
      ),
    );
    await expect(
      asTenant(driver, valent, (sql) =>
        sql.query(
          `insert into logbog.budgets (tenant_id, scope, monthly_amount, currency, owner_person_id) values ($1, 'tenant', 100, 'EUR', $2)`,
          [northwind.tenantId, s.valentOwnerId],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    const alerts = await asTenant(driver, valent, (sql) => alertsFor(sql, NOW));
    // MUNR in October: 182.40 + 12 USD of a 200 USD budget, 97% ≥ 90%.
    const b = alerts.find((a) => a.kind === "budget_approaching")!;
    expect(b.title).toBe("Field-team call follow-up (MUNR) at 97% of its monthly budget");
    expect(b.link).toBe(`/use-cases/${s.munrUseCaseId}`);
    expect((await asTenant(driver, northwind, (sql) => budgetReport(sql, NOW))).budgets).toHaveLength(7);
    // The meter and the detail use the budget's own warning mark (90 here), never a fixed 80.
    expect(b.budget?.warnAtPct).toBe(90);
    expect(b.detail).toContain("warning from 90%");
  });
});

describe("materiality and grouping", () => {
  it("ignores a few cents, groups use cases paid before approval, and calls a small unattributed share info", async () => {
    const ids = await asSystem(driver, async (sql) => {
      const [tool] = await sql.query<{ id: string }>("select id from logbog.tools where tenant_id = $1 and name = 'n8n'", [s.valentId]);
      const out: string[] = [];
      for (const [title, amount] of [["Tiny side project", 0.3], ["Contract summaries", 25], ["Rate sheets", 40]] as const) {
        const [u] = await sql.query<{ id: string }>(
          `insert into logbog.use_cases (tenant_id, title, owner_person_id, stage, created_by) values ($1, $2, $3, 'intake', $3) returning id`,
          [s.valentId, title, s.valentOwnerId],
        );
        await sql.query(
          `insert into logbog.cost_lines (tenant_id, tool_id, use_case_id, month, amount, currency, source) values ($1, $2, $3, '2026-10-01', $4, 'EUR', 'test')`,
          [s.valentId, tool.id, u.id, amount],
        );
        out.push(u.id);
      }
      // A large attributed line, so the unattributed EUR 40 is under 10% of the month.
      await sql.query(
        `insert into logbog.cost_lines (tenant_id, tool_id, use_case_id, month, amount, currency, source) values ($1, $2, $3, '2026-10-01', 400, 'EUR', 'test')`,
        [s.valentId, tool.id, s.munrUseCaseId],
      );
      return out;
    });
    try {
      const alerts = await asTenant(driver, valent, (sql) => alertsFor(sql, NOW));
      const paid = alerts.filter((a) => a.kind === "paid_before_approval");
      expect(paid).toHaveLength(1);
      expect(paid[0].title).toBe("Paid before approval: 2 use cases still at intake");
      expect(paid[0].detail).toContain("Rate sheets (EUR 40), Contract summaries (EUR 25)");
      expect(paid[0].detail).not.toContain("Tiny side project");
      expect(paid[0].link).toBe("/inventory");
      const un = alerts.find((a) => a.kind === "unattributed_spend")!;
      expect(un.severity).toBe("info");
      // n8n's EUR line and the stray key: the keys with spend, as unattributedKeys counts them.
      expect(un.detail).toMatch(/on 2 billing keys with spend/);
    } finally {
      await asSystem(driver, async (sql) => {
        await sql.query("delete from logbog.cost_lines where source = 'test'");
        await sql.query("delete from logbog.use_cases where id = any($1)", [ids]);
      });
    }
  });

  it("stays quiet when a month's unattributed spend is below EUR 10", async () => {
    await asSystem(driver, async (sql) => {
      const [tool] = await sql.query<{ id: string }>("select id from logbog.tools where tenant_id = $1 and name = 'n8n'", [s.valentId]);
      await sql.query(
        `insert into logbog.cost_lines (tenant_id, tool_id, month, amount, currency, source) values ($1, $2, '2026-11-01', 3, 'EUR', 'test')`,
        [s.valentId, tool.id],
      );
    });
    try {
      const nov = await asTenant(driver, valent, (sql) => alertsFor(sql, new Date("2026-11-15T12:00:00Z")));
      expect(nov.find((a) => a.kind === "unattributed_spend")).toBeUndefined();
    } finally {
      await asSystem(driver, (sql) => sql.query("delete from logbog.cost_lines where source = 'test'"));
    }
  });
});
