import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { fetchEcbRates, saveRates } from "./fx";
import type { FetchLike } from "./importers/types";
import { seedDemo, type SeedResult } from "./seed";
import { monthsBack, spendOverview } from "./spend";

let driver: Driver;
let s: SeedResult;
let owner: TenantContext;

// Shaped like the ECB Data Portal's csvdata answer (columns trimmed).
const ECB_CSV = `KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE
EXR.M.DKK.EUR.SP00.A,M,DKK,EUR,SP00,A,2026-09,7.46
EXR.M.DKK.EUR.SP00.A,M,DKK,EUR,SP00,A,2026-10,7.46
EXR.M.USD.EUR.SP00.A,M,USD,EUR,SP00,A,2026-10,1.12
`;

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  owner = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  const fetch: FetchLike = async () => ({ ok: true, status: 200, json: async () => null, text: async () => ECB_CSV });
  // No USD rate for September, on purpose.
  const rates = await fetchEcbRates(["USD", "DKK", "EUR"], "2026-09", "2026-10", fetch);
  await asSystem(driver, async (sql) => {
    await saveRates(sql, rates);
    await sql.query("update logbog.tenants set reporting_currency = 'DKK' where id = $1", [s.valentId]);
  });
});
afterAll(() => driver.close());

describe("ECB rates", () => {
  it("asks for every currency but EUR in one request and parses the CSV", async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => null, text: async () => ECB_CSV };
    };
    const rates = await fetchEcbRates(["usd", "DKK", "EUR"], "2026-09", "2026-10", fetch);
    expect(urls).toEqual([
      "https://data-api.ecb.europa.eu/service/data/EXR/M.USD+DKK.EUR.SP00.A?startPeriod=2026-09&endPeriod=2026-10&format=csvdata",
    ]);
    expect(rates).toContainEqual({ month: "2026-10-01", currency: "USD", perEur: 1.12 });
    expect(rates).toHaveLength(3);
  });

  it("is reference data the app role can read but not write", async () => {
    await asTenant(driver, owner, async (sql) => {
      const rows = await sql.query("select * from logbog.fx_rates");
      expect(rows).toHaveLength(3);
    });
    await expect(
      asTenant(driver, owner, (sql) => saveRates(sql, [{ month: "2026-10-01", currency: "USD", perEur: 9 }])),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("spend overview", () => {
  it("lists months oldest first", () => {
    expect(monthsBack("2026-10-01", 3)).toEqual(["2026-08-01", "2026-09-01", "2026-10-01"]);
    expect(monthsBack("2026-02-01", 3)).toEqual(["2025-12-01", "2026-01-01", "2026-02-01"]);
  });

  it("converts each line at its month's rate and groups by category, tool and use case", async () => {
    const o = await asTenant(driver, owner, (sql) => spendOverview(sql, "2026-10-01", 2));
    expect(o.currency).toBe("DKK");
    expect(o.months).toEqual(["2026-09-01", "2026-10-01"]);
    // October: 217.50 USD × 7.46/1.12 + 20 EUR × 7.46. Workshop's lines never show.
    expect(o.byMonth).toEqual([0, 1597.91]);
    expect(o.categories.map((c) => [c.kind, c.total])).toEqual([
      ["model_api", 1448.71],
      ["automation", 149.2],
    ]);
    expect(o.tools.map((t) => [t.label, t.total, t.original])).toEqual([
      ["Anthropic API", 1368.78, [{ currency: "USD", amount: 369.6 }]],
      ["OpenAI API", 79.93, [{ currency: "USD", amount: 12 }]],
      ["n8n", 149.2, [{ currency: "EUR", amount: 20 }]],
    ]);
    expect(o.useCases.map((u) => [u.label, u.total])).toEqual([
      ["Field-team call follow-up (MUNR)", 1294.84],
      ["Not attributed", 303.06],
    ]);
  });

  it("leaves a line without a rate out of the totals and says so", async () => {
    const o = await asTenant(driver, owner, (sql) => spendOverview(sql, "2026-10-01", 2));
    expect(o.unconverted).toEqual([{ month: "2026-09-01", currency: "USD", amount: 164.1 }]);
  });
});

describe("spend file", () => {
  const FILE = `month,vendor,service,kind,billing_id,label,amount,currency,use_case,cost_center
2026-10,OpenAI,ChatGPT Plus,assistant,plan:plus,ChatGPT Plus plan,20.00,USD,,Household
2026-10,ElevenLabs,ElevenLabs,voice,plan:creator,Creator plan,22.00,USD,Phone agent,Client A
2026-09,ElevenLabs,ElevenLabs,voice,plan:creator,Creator plan,22.00,USD,Phone agent,Client A
`;

  it("creates services with their category, maps use cases, and replaces on reload", async () => {
    const { loadSpendFile } = await import("./spend-file");
    await asTenant(driver, owner, (sql) => loadSpendFile(sql, owner, FILE));
    await asTenant(driver, owner, (sql) => loadSpendFile(sql, owner, FILE));
    const o = await asTenant(driver, owner, (sql) => spendOverview(sql, "2026-10-01", 2));
    const eleven = o.tools.find((t) => t.label === "ElevenLabs")!;
    expect(eleven.kind).toBe("voice");
    expect(eleven.original).toEqual([{ currency: "USD", amount: 44 }]);
    expect(o.categories.map((c) => c.kind)).toEqual(["assistant", "model_api", "voice", "automation"]);
    expect(o.useCases.find((u) => u.label === "Phone agent")?.byMonth).toEqual([0, 146.54]);
    // ChatGPT 20 USD × 7.46/1.12 = 133.21; lines without a cost center are "Not recorded", last.
    expect(o.costCenters.map((c) => [c.label, c.total])).toEqual([
      ["Client A", 146.54],
      ["Household", 133.21],
      ["Not recorded", 1597.91],
    ]);
  });

  it("rejects an unknown category with the row number", async () => {
    const { parseSpendFile } = await import("./spend-file");
    expect(() => parseSpendFile("month,vendor,service,kind,billing_id,label,amount,currency\n2026-10,X,X,robots,a,a,1,USD\n")).toThrow(
      /row 2: kind is one of/,
    );
  });

  it("refuses a viewer", async () => {
    const { loadSpendFile } = await import("./spend-file");
    const viewer: TenantContext = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
    await expect(asTenant(driver, viewer, (sql) => loadSpendFile(sql, viewer, FILE))).rejects.toThrow();
  });
});

describe("use cases without cost", () => {
  it("are listed at zero, before Not attributed", async () => {
    const { ensureUseCase } = await import("./spend-file");
    await asTenant(driver, owner, (sql) => ensureUseCase(sql, owner, "Rate sheets"));
    const o = await asTenant(driver, owner, (sql) => spendOverview(sql, "2026-10-01", 2));
    expect(o.useCases.find((u) => u.label === "Rate sheets")).toMatchObject({ byMonth: [0, 0], total: 0 });
    expect(o.useCases.at(-1)?.label).toBe("Not attributed");
  });
});

describe("spend file export", () => {
  it("round-trips: exporting a tenant and loading it elsewhere gives the same spend", async () => {
    const { exportSpendFile, loadSpendFile, ensureTenantOwner } = await import("./spend-file");
    const before = await asTenant(driver, owner, (sql) => spendOverview(sql, "2026-10-01", 2));
    const csv = await asTenant(driver, owner, (sql) => exportSpendFile(sql));
    const copy = await asSystem(driver, (sql) =>
      ensureTenantOwner(sql, { tenant: "Copy", ownerEmail: "copy@example.test", ownerName: "Copy", currency: "DKK" }),
    );
    await asTenant(driver, copy, (sql) => loadSpendFile(sql, copy, csv));
    const after = await asTenant(driver, copy, (sql) => spendOverview(sql, "2026-10-01", 2));
    expect(after.total).toBe(before.total);
    expect(after.categories.map((c) => [c.kind, c.total])).toEqual(before.categories.map((c) => [c.kind, c.total]));
    expect(after.costCenters).toEqual(before.costCenters);
  });
});
