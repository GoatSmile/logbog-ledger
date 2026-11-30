import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asTenant, type Driver } from "./db";
import { contextFromDemoCookie, openDemoDriver } from "./demo";
import { NORTHWIND_TENANT } from "./seed-northwind";
import { dataSources } from "./sources";
import { spendOverview } from "./spend";

const OWN = Buffer.from(
  JSON.stringify({
    tenant: "Example Consulting",
    ownerName: "Owner",
    currency: "DKK",
    csv:
      "month,vendor,service,kind,billing_id,label,amount,currency,use_case,cost_center,source\n" +
      "2026-10,OpenAI,ChatGPT Plus,assistant,plan:plus,Plus,25.00,USD,,Household,csv\n" +
      "2026-10,Twilio,Twilio,infrastructure,account:AC1,Twilio account,48.19,USD,,Work,twilio\n",
  }),
).toString("base64");

let driver: Driver;
beforeAll(async () => {
  process.env.LOGBOG_DEMO = "1";
  driver = await openDemoDriver({ LOGBOG_DEMO_OWN: OWN } as unknown as NodeJS.ProcessEnv);
});
afterAll(async () => {
  delete process.env.LOGBOG_DEMO;
  await driver.close();
});

describe("data sources by money", () => {
  it("splits the bill by kind of source in the reporting currency, at Spend's rates", async () => {
    const ctx = (await contextFromDemoCookie(driver, "Example Consulting"))!;
    const s = await asTenant(driver, ctx, (sql) => dataSources(sql));
    expect(s.currency).toBe("DKK");
    expect(s.unconvertedLines).toBe(0);
    // USD × 7.4745864 / 1.1201591 (ECB October averages in the demo seed)
    expect(s.amounts).toEqual({ api: 321.56, invoice: 166.82, sample: 0 });
    expect(s.services.find((x) => x.service === "Twilio")?.amount).toBe(321.56);
  });

  it("agrees with Spend for the illustrative company, which is all sample figures", async () => {
    const ctx = (await contextFromDemoCookie(driver, NORTHWIND_TENANT))!;
    const { s, o } = await asTenant(driver, ctx, async (sql) => ({
      s: await dataSources(sql),
      o: await spendOverview(sql, "2026-10-01", 12),
    }));
    expect(s.amounts.api + s.amounts.invoice).toBe(0);
    expect(s.amounts.sample).toBeCloseTo(o.total, 0);
  });
});
