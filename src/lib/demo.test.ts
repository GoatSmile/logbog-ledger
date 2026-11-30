import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, type Driver } from "./db";
import { contextFromDemoCookie, contextFromDemoToken, contextFromDemoUrl, demoChoices, openDemoDriver } from "./demo";
import { DEMO_PROFILES, demoProfile } from "./demo-profile";
import { digestHash, latestInsights, ledgerDigest } from "./insights";
import northwindFile from "./insights-northwind.json";
import { dataSources } from "./sources";
import { NORTHWIND_TENANT } from "./seed-northwind";
import { spendOverview } from "./spend";

const OWN = Buffer.from(
  JSON.stringify({
    tenant: "Example Consulting",
    ownerName: "Owner",
    currency: "DKK",
    useCases: ["Project A"],
    csv:
      "month,vendor,service,kind,billing_id,label,amount,currency,use_case,cost_center,source\n" +
      "2026-10,OpenAI,ChatGPT Plus,assistant,plan:plus,Plus,25.00,USD,,Household,csv\n" +
      "2026-10,Twilio,Twilio,infrastructure,account:AC1,Twilio account,48.19,USD,,Work,twilio\n",
    runs: [
      {
        service: "Twilio", month: "2026-10", source: "twilio", endpoint: "GET api.twilio.com/…/Monthly.json",
        records: 1, sha256: "a".repeat(64), fetchedAt: "2026-10-31T13:52:00Z", notes: ["Month to date"],
      },
    ],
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

describe("demo mode", () => {
  it("offers the illustrative tenant first, then the real one", async () => {
    expect((await demoChoices(driver)).map((c) => c.tenant)).toEqual([NORTHWIND_TENANT, "Example Consulting"]);
  });

  it("opens a tenant by name as a viewer, so nothing can be written", async () => {
    const ctx = await contextFromDemoCookie(driver, "Example Consulting");
    expect(ctx?.role).toBe("viewer");
    expect(await contextFromDemoCookie(driver, "No such tenant")).toBeNull();
  });

  it("converts the real spend with the built-in rates, no network", async () => {
    const ctx = (await contextFromDemoCookie(driver, "Example Consulting"))!;
    const o = await asTenant(driver, ctx, (sql) => spendOverview(sql, "2026-10-01", 1));
    expect(o.unconverted).toEqual([]);
    expect(o.total).toBe(488.38); // (25 + 48.19) USD × 7.4745864 / 1.1201591
    expect(o.useCases.map((u) => u.label)).toContain("Project A");
  });

  it("keeps where each line came from, with the API fetch's receipt", async () => {
    const ctx = (await contextFromDemoCookie(driver, "Example Consulting"))!;
    const s = await asTenant(driver, ctx, (sql) => dataSources(sql));
    expect(s.lineCounts).toEqual({ api: 1, invoice: 1, sample: 0 });
    const twilio = s.services.find((x) => x.service === "Twilio")!;
    expect(twilio.kinds).toEqual(["api"]);
    expect(twilio.fetches[0]).toMatchObject({ month: "2026-10", records: 1, sha256: "a".repeat(64), fetchedAt: "2026-10-31 13:52" });
  });

  it("lets the demo MCP token open only the illustrative tenant, read-only", async () => {
    process.env.LOGBOG_DEMO_MCP_TOKEN = "demo-token-0123456789abcdef";
    try {
      const ctx = await contextFromDemoToken(driver, "demo-token-0123456789abcdef");
      expect(ctx?.role).toBe("viewer");
      expect(ctx?.tenantId).toBe((await contextFromDemoCookie(driver, NORTHWIND_TENANT))?.tenantId);
      expect(await contextFromDemoToken(driver, "demo-token-0123456789abcdeX")).toBeNull();
    } finally {
      delete process.env.LOGBOG_DEMO_MCP_TOKEN;
    }
  });

  it("takes the demo MCP token from the link, for connectors without headers", async () => {
    process.env.LOGBOG_DEMO_MCP_TOKEN = "demo-token-0123456789abcdef";
    try {
      const base = "https://example.vercel.app/api/mcp?x-vercel-protection-bypass=s";
      const ctx = await contextFromDemoUrl(driver, `${base}&key=demo-token-0123456789abcdef`);
      expect(ctx?.role).toBe("viewer");
      expect(ctx?.tenantId).toBe((await contextFromDemoCookie(driver, NORTHWIND_TENANT))?.tenantId);
      expect(await contextFromDemoUrl(driver, `${base}&key=demo-token-0123456789abcdeX`)).toBeNull();
      expect(await contextFromDemoUrl(driver, base)).toBeNull();
    } finally {
      delete process.env.LOGBOG_DEMO_MCP_TOKEN;
    }
  });
});

describe("the generic demo profile", () => {
  let generic: Driver;
  beforeAll(async () => {
    generic = await openDemoDriver({ LOGBOG_DEMO_PROFILE: "generic" } as unknown as NodeJS.ProcessEnv);
  });
  afterAll(async () => {
    await generic.close();
  });

  const digestOf = async (d: Driver, tenant: string) => {
    const ctx = (await contextFromDemoCookie(d, tenant))!;
    return asTenant(d, ctx, (sql) => ledgerDigest(sql, new Date(northwindFile.generatedAt)));
  };

  it("seeds the same ledger as the Northwind one, under an invented name", async () => {
    expect((await demoChoices(generic)).map((c) => c.tenant)).toEqual([DEMO_PROFILES.generic.tenant]);
    const a = await digestOf(driver, NORTHWIND_TENANT);
    const b = await digestOf(generic, DEMO_PROFILES.generic.tenant);
    expect({ ...b, tenant: "" }).toEqual({ ...a, tenant: "" });
  });

  it("stores the checked-in analysis against its own digest, so it is current", async () => {
    const ctx = (await contextFromDemoCookie(generic, DEMO_PROFILES.generic.tenant))!;
    const stored = await asTenant(generic, ctx, (sql) => latestInsights(sql));
    expect(stored?.headline).toBe(northwindFile.headline);
    expect(stored?.digestHash).toBe(digestHash(await digestOf(generic, DEMO_PROFILES.generic.tenant)));
  });

  it("names Northwind nowhere in its data", async () => {
    const dump = await asSystem(generic, async (sql) =>
      JSON.stringify(
        await Promise.all(
          ["tenants", "people", "use_cases", "agents", "connectors", "billing_keys", "insights"].map((t) =>
            sql.query(`select * from logbog.${t}`),
          ),
        ),
      ),
    );
    expect(dump).not.toMatch(/northwind/i);
  });

  it("is chosen only by LOGBOG_DEMO_PROFILE=generic", () => {
    expect(demoProfile({} as NodeJS.ProcessEnv).key).toBe("northwind");
    expect(demoProfile({ LOGBOG_DEMO_PROFILE: "generic" } as unknown as NodeJS.ProcessEnv).key).toBe("generic");
  });
});
