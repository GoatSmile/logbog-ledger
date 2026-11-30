import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asTenant, openMemoryDriver, type Driver, type TenantContext } from "../db";
import { costFor } from "../ledger";
import { costForSchema } from "../schemas";
import { seedDemo, type SeedResult } from "../seed";
import { centsToUnits, format4, toFixed } from "./decimal";
import { fetchImport, recordImport } from "./run";
import type { FetchLike } from "./types";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** Answers each request with the first route whose pattern matches the URL. */
function fakeFetch(routes: [RegExp, (call: Call) => { status?: number; json?: unknown; text?: string }][]) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body };
    calls.push(call);
    const route = routes.find(([re]) => re.test(url));
    if (!route) throw new Error(`unexpected request ${url}`);
    const r = route[1](call);
    const status = r.status ?? 200;
    return {
      ok: status < 300,
      status,
      json: async () => r.json,
      text: async () => r.text ?? JSON.stringify(r.json),
    };
  };
  return { fetch, calls };
}

const NOV_10 = new Date("2026-11-10T12:00:00Z");

describe("decimal", () => {
  it("parses strings and numbers exactly and rounds to four decimals", () => {
    expect(format4(toFixed("123.45"))).toBe("123.4500");
    expect(format4(toFixed("0.00005"))).toBe("0.0001");
    expect(format4(toFixed("-2.00004"))).toBe("-2.0000");
    expect(format4(toFixed(1e-7))).toBe("0.0000");
    expect(format4(toFixed(0.1) + toFixed(0.2))).toBe("0.3000");
    expect(format4(centsToUnits(toFixed("41280.000000")))).toBe("412.8000");
    expect(() => toFixed("12,5")).toThrow(/decimal/);
  });
});

describe("anthropic importer", () => {
  it("pages through whole-month cost by API key and workspace, converting cents", async () => {
    const page = (data: unknown[], next: string | null) => ({
      data,
      has_more: next !== null,
      next_page: next,
      data_refreshed_at: "2026-11-02T04:00:00Z",
    });
    const row = (key: string | null, ws: string | null, amount: string) => ({
      starting_at: "2026-10-01T00:00:00Z",
      ending_at: "2026-11-01T00:00:00Z",
      group: { api_key_id: key, workspace_id: ws, model: null },
      cost: { currency: "USD", amount, list_amount: amount, requests: 10 },
    });
    const { fetch, calls } = fakeFetch([
      [
        /analytics\/cost/,
        (c) =>
          new URL(c.url).searchParams.get("page")
            ? { json: page([row("apikey_A", "wrkspc_1", "100.500000"), row(null, null, "50.000000")], null) }
            : { json: page([row("apikey_A", "wrkspc_1", "41280.000000"), row(null, "wrkspc_2", "99.000000")], "page_2") },
      ],
    ]);
    // 5 Nov: inside the ~7 days after month end when Anthropic may still revise October.
    const r = await fetchImport("anthropic", { adminKey: "sk-ant-admin-test" }, "2026-10-01", fetch, new Date("2026-11-05T12:00:00Z"));

    const q = new URL(calls[0].url).searchParams;
    expect(q.getAll("group_by[]")).toEqual(["api_key_id", "workspace_id"]);
    expect(q.get("starting_at")).toBe("2026-10-01T00:00:00.000Z");
    expect(q.get("ending_at")).toBe("2026-11-01T00:00:00.000Z");
    expect(calls[0].headers).toMatchObject({ "x-api-key": "sk-ant-admin-test", "anthropic-beta": "analytics-usage-cost-2026-08-24" });
    expect(new URL(calls[1].url).searchParams.get("page")).toBe("page_2");

    expect(r.lines.map((l) => [l.externalId, format4(l.amount), l.currency])).toEqual([
      ["key:apikey_A", "413.8050", "USD"],
      ["workspace:default", "0.5000", "USD"],
      ["workspace:wrkspc_2", "0.9900", "USD"],
    ]);
    expect(r.notes.join(" ")).toMatch(/Provisional/);
    // Receipt: both pages read and hashed; the admin key never in the endpoint.
    expect(r.provenance).toMatchObject({ records: 4, endpoint: expect.stringMatching(/^GET api\.anthropic\.com\/v1\/organizations\/analytics\/cost\?starting_at=/) });
    expect(r.provenance?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.provenance?.endpoint).not.toContain("sk-ant");
  });

  it("drops the provisional note once the month has settled, and needs a key", async () => {
    const { fetch } = fakeFetch([[/analytics\/cost/, () => ({ json: { data: [], has_more: false, next_page: null, data_refreshed_at: "2026-12-01T00:00:00Z" } })]]);
    const r = await fetchImport("anthropic", { adminKey: "k" }, "2026-10-01", fetch, new Date("2026-12-01T00:00:00Z"));
    expect(r.notes.join(" ")).not.toMatch(/Provisional/);
    await expect(fetchImport("anthropic", {}, "2026-10-01", fetch)).rejects.toThrow();
  });

  it("surfaces a vendor error with its status", async () => {
    const { fetch } = fakeFetch([[/analytics\/cost/, () => ({ status: 401, text: '{"error":"invalid x-api-key"}' })]]);
    await expect(fetchImport("anthropic", { adminKey: "bad" }, "2026-10-01", fetch, NOV_10)).rejects.toThrow(/401/);
  });
});

describe("openai importer", () => {
  it("sums daily buckets per API key, upper-cases currency, groups by key and project", async () => {
    const result = (value: number, key: string | null, project: string | null) => ({
      object: "organization.costs.result",
      amount: { value, currency: "usd" },
      line_item: null,
      project_id: project,
      user_id: null,
      api_key_id: key,
    });
    const bucket = (day: number, results: unknown[]) => ({
      object: "bucket",
      start_time: 1790812800 + day * 86400,
      end_time: 1790812800 + (day + 1) * 86400,
      results,
    });
    const { fetch, calls } = fakeFetch([
      [
        /organization\/costs/,
        (c) =>
          new URL(c.url).searchParams.get("page")
            ? { json: { object: "page", data: [bucket(1, [result(0.2, "key_1", "proj_1")])], has_more: false, next_page: null } }
            : {
                json: {
                  object: "page",
                  data: [bucket(0, [result(0.1, "key_1", "proj_1"), result(3, null, "proj_2")])],
                  has_more: true,
                  next_page: "p2",
                },
              },
      ],
    ]);
    const r = await fetchImport("openai", { adminKey: "sk-admin-test" }, "2026-10-01", fetch, NOV_10);
    const q = new URL(calls[0].url).searchParams;
    expect(q.getAll("group_by")).toEqual(["api_key_id", "project_id"]);
    expect(q.get("start_time")).toBe("1790812800");
    expect(q.get("end_time")).toBe("1793491200");
    expect(calls[0].headers.authorization).toBe("Bearer sk-admin-test");
    expect(r.lines.map((l) => [l.externalId, format4(l.amount), l.currency])).toEqual([
      ["key:key_1", "0.3000", "USD"],
      ["project:proj_2", "3.0000", "USD"],
    ]);
  });
});

describe("twilio importer", () => {
  const SID = "AC" + "0".repeat(32);
  const KEY = "SK" + "1".repeat(32);
  const record = (start: string, price: string | number, category = "totalprice") => ({
    account_sid: SID,
    api_version: "2010-04-01",
    category,
    count: "",
    description: "Total Price",
    start_date: start,
    end_date: start.slice(0, 8) + "28",
    price,
    price_unit: "usd",
    usage: String(price),
    usage_unit: "usd",
  });

  it("asks for the month's totalprice with an API key and keeps only that month", async () => {
    const { fetch, calls } = fakeFetch([
      [
        /Monthly\.json\?Category/,
        () => ({
          json: {
            usage_records: [record("2026-10-01", "48.19"), record("2026-09-01", 47), record("2026-10-01", "9.99", "calls")],
            next_page_uri: `/2010-04-01/Accounts/${SID}/Usage/Records/Monthly.json?Page=1`,
          },
        }),
      ],
      [/Page=1/, () => ({ json: { usage_records: [], next_page_uri: null } })],
    ]);
    const r = await fetchImport("twilio", { accountSid: SID, apiKeySid: KEY, apiKeySecret: "s3cret" }, "2026-10-01", fetch, NOV_10);
    const q = new URL(calls[0].url).searchParams;
    expect(new URL(calls[0].url).pathname).toBe(`/2010-04-01/Accounts/${SID}/Usage/Records/Monthly.json`);
    expect([q.get("Category"), q.get("StartDate"), q.get("EndDate")]).toEqual(["totalprice", "2026-10-01", "2026-10-31"]);
    expect(calls[0].headers.authorization).toBe(`Basic ${btoa(`${KEY}:s3cret`)}`);
    expect(calls).toHaveLength(2);
    expect(r.lines.map((l) => [l.externalId, format4(l.amount), l.currency])).toEqual([[`account:${SID}`, "48.1900", "USD"]]);
    expect(r.notes).toEqual([]);
    // Provenance: both pages read, hashed, no secret or full account id in the endpoint.
    expect(r.provenance?.records).toBe(3);
    expect(r.provenance?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.provenance?.endpoint).toMatch(/^GET api\.twilio\.com\/2010-04-01\/Accounts\/AC…0000\/Usage\/Records\/Monthly\.json\?Category=totalprice/);
    expect(r.provenance?.endpoint).not.toContain("s3cret");
  });

  it("says the current month is not final", async () => {
    const { fetch } = fakeFetch([[/Monthly/, () => ({ json: { usage_records: [record("2026-10-01", "12.00")], next_page_uri: null } })]]);
    const r = await fetchImport("twilio", { accountSid: SID, apiKeySid: KEY, apiKeySecret: "s" }, "2026-10-01", fetch, new Date("2026-10-31T12:00:00Z"));
    expect(r.notes[0]).toMatch(/Month to date/);
  });

  it("rejects an auth token in place of an API key", async () => {
    const { fetch } = fakeFetch([]);
    await expect(
      fetchImport("twilio", { accountSid: SID, apiKeySid: "not-a-key", apiKeySecret: "s" }, "2026-10-01", fetch, NOV_10),
    ).rejects.toThrow(/API key SID/);
  });
});

describe("vercel importer", () => {
  const charge = (cost: number | string, category: string, tags: unknown) =>
    JSON.stringify({
      BilledCost: cost,
      BillingCurrency: "USD",
      ChargeCategory: category,
      ChargePeriodStart: "2026-10-10T00:00:00Z",
      ChargePeriodEnd: "2026-10-11T00:00:00Z",
      ConsumedQuantity: 1,
      ConsumedUnit: "units",
      EffectiveCost: cost,
      PricingCategory: "Standard",
      PricingCurrency: "USD",
      PricingQuantity: 1,
      PricingUnit: "units",
      ServiceName: "Example",
      ServiceProviderName: "Vercel",
      SkuId: "sku",
      Tags: tags,
    });

  it("reads JSONL, sums per project from Tags, puts project-less charges on the team", async () => {
    const jsonl = [
      charge(20, "Purchase", {}),
      charge("1.25", "Usage", { ProjectId: "prj_munr", ProjectName: "munr" }),
      charge(0.75, "Usage", JSON.stringify({ projectId: "prj_munr", projectName: "munr" })),
      charge(-0.5, "Credit", { ProjectId: "prj_munr", ProjectName: "munr" }),
      charge(2.8568013839963546e-12, "Usage", { ProjectId: "prj_munr", ProjectName: "munr" }),
      "",
    ].join("\n");
    const { fetch, calls } = fakeFetch([[/billing\/charges/, () => ({ text: jsonl })]]);
    const r = await fetchImport("vercel", { token: "vc_test", teamId: "team_1" }, "2026-10-01", fetch, NOV_10);
    const q = new URL(calls[0].url).searchParams;
    expect([q.get("teamId"), q.get("from"), q.get("to")]).toEqual(["team_1", "2026-10-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"]);
    expect(calls[0].headers.authorization).toBe("Bearer vc_test");
    expect(r.lines.map((l) => [l.externalId, l.label, format4(l.amount)])).toEqual([
      ["project:prj_munr", "Project munr", "1.5000"],
      ["team:team_1", "Team charges (plan, no project)", "20.0000"],
    ]);
    expect(r.provenance).toMatchObject({ records: 5, endpoint: expect.stringMatching(/^GET api\.vercel\.com\/v1\/billing\/charges\?from=/) });
    expect(r.provenance?.endpoint).not.toContain("team_1");
  });

  it("passes on a 403 with the body", async () => {
    const { fetch } = fakeFetch([[/billing/, () => ({ status: 403, text: "forbidden: billing role needed" })]]);
    await expect(fetchImport("vercel", { token: "t", teamId: "team_1" }, "2026-10-01", fetch, NOV_10)).rejects.toThrow(
      /403: forbidden/,
    );
  });
});

describe("m365 copilot importer", () => {
  const config = { tenantId: "t", clientId: "c", clientSecret: "s", seatPrice: "30.00", currency: "usd" };
  const csv =
    "﻿Report Refresh Date,User Principal Name,Display Name,Last Activity Date,Copilot Chat Last Activity Date,Report Period\r\n" +
    "2026-11-09,E58E,6A46,2026-11-08,,28\r\n" +
    '2026-11-09,"A1,B2",C3,,,28\r\n' +
    "2026-11-09,F00D,BEEF,2026-10-30,2026-10-30,28\r\n";

  it("gets a client-credentials token, counts licensed seats and prices them", async () => {
    const { fetch, calls } = fakeFetch([
      [/oauth2\/v2.0\/token/, () => ({ json: { access_token: "graph-token" } })],
      [/getMicrosoft365CopilotUsageUserDetail/, () => ({ text: csv })],
    ]);
    const r = await fetchImport("m365-copilot", config, "2026-10-01", fetch, NOV_10);
    expect(calls[0].body).toContain("grant_type=client_credentials");
    expect(calls[1].url).toContain("/v1.0/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D28')");
    expect(calls[1].headers.authorization).toBe("Bearer graph-token");
    expect(r.lines.map((l) => [l.externalId, format4(l.amount), l.currency])).toEqual([["seats", "90.0000", "USD"]]);
    expect(r.notes.join(" ")).toMatch(/2 of 3 seats/);
  });

  it("refuses a month the 28-day snapshot cannot describe, and a changed report format", async () => {
    const { fetch } = fakeFetch([
      [/oauth2/, () => ({ json: { access_token: "x" } })],
      [/getMicrosoft365CopilotUsageUserDetail/, () => ({ text: "User Principal Name\r\nX\r\n" })],
    ]);
    await expect(fetchImport("m365-copilot", config, "2026-08-01", fetch, NOV_10)).rejects.toThrow(/snapshot/);
    await expect(fetchImport("m365-copilot", config, "2026-11-01", fetch, NOV_10)).rejects.toThrow(/Last Activity Date/);
  });
});

describe("csv importer", () => {
  it("reads external_id, label, amount, currency in any column order", async () => {
    const r = await fetchImport(
      "csv",
      { csv: "currency,amount,external_id,label\nEUR,50.00,n8n-cloud,n8n Cloud Pro\neur,2.5,n8n-cloud,\n" },
      "2026-10-01",
      fakeFetch([]).fetch,
    );
    expect(r.lines.map((l) => [l.externalId, l.label, format4(l.amount), l.currency])).toEqual([
      ["n8n-cloud", "n8n Cloud Pro", "52.5000", "EUR"],
    ]);
  });

  it("names the missing column and the bad row", async () => {
    const f = fakeFetch([]).fetch;
    await expect(fetchImport("csv", { csv: "id,amount\nx,1\n" }, "2026-10-01", f)).rejects.toThrow(/external_id/);
    await expect(
      fetchImport("csv", { csv: "external_id,label,amount,currency\nx,,1,euro\n" }, "2026-10-01", f),
    ).rejects.toThrow(/row 2/);
  });
});

describe("recordImport", () => {
  let driver: Driver;
  let s: SeedResult;
  let ctx: TenantContext;
  let toolId: string;

  beforeAll(async () => {
    driver = await openMemoryDriver();
    s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
    ctx = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
    [{ id: toolId }] = await asTenant(driver, ctx, (sql) =>
      sql.query<{ id: string }>("select id from logbog.tools where name = 'Anthropic API'"),
    );
  });
  afterAll(() => driver.close());

  const lines = (a: string, b: string) => ({
    lines: [
      { externalId: "key:apikey_A", label: "API key apikey_A", amount: toFixed(a), currency: "USD" },
      { externalId: "key:apikey_B", label: "API key apikey_B", amount: toFixed(b), currency: "USD" },
    ],
    notes: ["Provisional"],
  });

  it("creates unmapped billing keys on first import and records the run", async () => {
    const sum = await asTenant(driver, ctx, (sql) => recordImport(sql, ctx, toolId, "anthropic", "2026-10-01", lines("10", "5")));
    expect(sum).toMatchObject({ lineCount: 2, attributed: 0, totals: [{ currency: "USD", amount: "15.0000" }] });
    expect(sum.unmapped.map((u) => u.externalId)).toEqual(["key:apikey_A", "key:apikey_B"]);
    const [run] = await asTenant(driver, ctx, (sql) =>
      sql.query<{ line_count: number; notes: string[] }>("select line_count, notes from logbog.import_runs"),
    );
    expect(run).toEqual({ line_count: 2, notes: ["Provisional"] });
  });

  it("replaces the month on re-import and attributes mapped keys", async () => {
    await asTenant(driver, ctx, (sql) =>
      sql.query("update logbog.billing_keys set agent_id = $1 where external_id = 'key:apikey_A'", [s.munrAgentId]),
    );
    const sum = await asTenant(driver, ctx, (sql) => recordImport(sql, ctx, toolId, "anthropic", "2026-10-01", lines("12", "6")));
    expect(sum.attributed).toBe(1);
    const lineCount = await asTenant(driver, ctx, (sql) =>
      sql.query("select 1 from logbog.cost_lines where source = 'anthropic'"),
    );
    expect(lineCount).toHaveLength(2);
    const r = await asTenant(driver, ctx, (sql) =>
      costFor(sql, costForSchema.parse({ agentId: s.munrAgentId, month: "2026-10" })),
    );
    // 182.40 sample line plus the imported 12.
    expect(r.totals).toEqual([{ currency: "USD", amount: 194.4 }]);
  });

  it("refuses a viewer", async () => {
    const viewer: TenantContext = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
    await expect(
      asTenant(driver, viewer, (sql) => recordImport(sql, viewer, toolId, "anthropic", "2026-10-01", lines("1", "1"))),
    ).rejects.toThrow(/Viewers/);
  });
});
