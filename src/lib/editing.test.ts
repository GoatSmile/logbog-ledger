import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { budgetReport } from "./alerts";
import { asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { addInvoiceLine, budgetSchema, costCenterNames, deleteBudget, invoiceSchema, saveBudget, setCostCenter } from "./editing";
import { listBillingKeys } from "./ledger";
import { seedDemo, type SeedResult } from "./seed";
import { dataSources } from "./sources";

let driver: Driver;
let s: SeedResult;
let owner: TenantContext;
let viewer: TenantContext;
const OCT = "2026-10-01";

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  owner = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  viewer = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
});
afterAll(() => driver.close());

describe("who pays", () => {
  it("sets a billing key's cost center and offers it as a suggestion", async () => {
    const [key] = await asTenant(driver, owner, (sql) => listBillingKeys(sql, OCT));
    await asTenant(driver, owner, (sql) => setCostCenter(sql, owner, key.id, "  R&D  "));
    const after = await asTenant(driver, owner, (sql) => listBillingKeys(sql, OCT));
    expect(after.find((k) => k.id === key.id)?.costCenter).toBe("R&D");
    expect(await asTenant(driver, owner, (sql) => costCenterNames(sql))).toContain("R&D");
    await expect(asTenant(driver, viewer, (sql) => setCostCenter(sql, viewer, key.id, "x"))).rejects.toThrow(/Viewers/);
  });
});

describe("invoice entry", () => {
  const form = (o: Record<string, string>) =>
    invoiceSchema.parse({ service: "ChatGPT Plus", kind: "assistant", month: "2026-10", amount: "25", currency: "usd", ...o });

  it("adds up two invoices for the same service and month, marked as entered by hand", async () => {
    await asTenant(driver, owner, (sql) => addInvoiceLine(sql, owner, form({ costCenter: "Household" })));
    await asTenant(driver, owner, (sql) => addInvoiceLine(sql, owner, form({ amount: "5.50" })));
    const keys = await asTenant(driver, owner, (sql) => listBillingKeys(sql, OCT));
    const plus = keys.find((k) => k.externalId === "invoice:chatgpt-plus")!;
    expect(plus.costs).toEqual([{ currency: "USD", amount: 30.5 }]);
    expect(plus.costCenter).toBe("Household"); // an empty cost center on the second invoice keeps the first
    const sources = await asTenant(driver, owner, (sql) => dataSources(sql));
    expect(sources.services.find((x) => x.service === "ChatGPT Plus")?.kinds).toEqual(["invoice"]);
  });

  it("refuses a zero amount and a viewer", async () => {
    expect(invoiceSchema.safeParse({ service: "X", month: "2026-10", amount: "0", currency: "EUR" }).success).toBe(false);
    await expect(asTenant(driver, viewer, (sql) => addInvoiceLine(sql, viewer, form({})))).rejects.toThrow(/Viewers/);
  });
});

describe("budgets", () => {
  it("saves one budget per scope (a second save replaces it) and deletes it", async () => {
    const b = budgetSchema.parse({ scope: "tenant", amount: "1000", currency: "usd", warnAtPct: "80" });
    const id = await asTenant(driver, owner, (sql) => saveBudget(sql, owner, b));
    const again = await asTenant(driver, owner, (sql) => saveBudget(sql, owner, { ...b, amount: 2000 }));
    expect(again).toBe(id);
    const report = await asTenant(driver, owner, (sql) => budgetReport(sql, new Date("2026-10-30T12:00:00Z")));
    expect(report.budgets).toHaveLength(1);
    expect(report.budgets[0].limitOriginal).toEqual({ currency: "USD", amount: 2000 });
    await asTenant(driver, owner, (sql) => deleteBudget(sql, owner, id));
    expect((await asTenant(driver, owner, (sql) => budgetReport(sql, new Date("2026-10-30T12:00:00Z")))).budgets).toEqual([]);
  });

  it("needs a target for every scope but the company", () => {
    expect(budgetSchema.safeParse({ scope: "cost_center", amount: 10, currency: "DKK" }).success).toBe(false);
    expect(budgetSchema.safeParse({ scope: "cost_center", scopeRef: "R&D", amount: 10, currency: "DKK" }).success).toBe(true);
  });
});
