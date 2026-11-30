import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, type Driver, type TenantContext } from "./db";
import { openDemoDriver } from "./demo";
import type { FetchLike } from "./importers/types";
import northwindFile from "./insights-northwind.json";
import {
  analyzeWithClaude,
  checkNumbers,
  CLAUDE_MODEL,
  deterministicFindings,
  digestHash,
  evidenceTargets,
  latestInsights,
  ledgerDigest,
  numbersIn,
  resolveEvidence,
  rulesOnlyAnalysis,
  storeInsights,
  useCaseRefs,
  type Analysis,
  type LedgerDigest,
} from "./insights";
import { NORTHWIND_TENANT } from "./seed-northwind";

// The demo database: the illustrative Northwind tenant with the demo's fixed
// ECB rates, exactly what a demo instance serves.
let driver: Driver;
let northwind: TenantContext;
let other: TenantContext;
const NOW = new Date("2026-10-31T14:10:00Z");

const ownerOf = async (tenant: string): Promise<TenantContext> => {
  const [row] = await asSystem(driver, (sql) =>
    sql.query<{ tenantId: string; personId: string }>(
      `select m.tenant_id as "tenantId", m.person_id as "personId" from logbog.members m
         join logbog.tenants t on t.id = m.tenant_id
        where t.name = $1 and m.role = 'owner' order by m.created_at, m.person_id limit 1`,
      [tenant],
    ),
  );
  return { ...row, role: "owner" };
};

let digest: LedgerDigest;

beforeAll(async () => {
  driver = await openDemoDriver({} as NodeJS.ProcessEnv);
  northwind = await ownerOf(NORTHWIND_TENANT);
  await asSystem(driver, async (sql) => {
    const [t] = await sql.query<{ id: string }>("insert into logbog.tenants (name) values ('Other tenant') returning id");
    const [p] = await sql.query<{ id: string }>(
      "insert into logbog.people (email, display_name) values ('owner@other.example', 'Other owner') returning id",
    );
    await sql.query("insert into logbog.members (tenant_id, person_id, role) values ($1, $2, 'owner')", [t.id, p.id]);
  });
  other = await ownerOf("Other tenant");
  digest = await asTenant(driver, northwind, (sql) => ledgerDigest(sql, NOW));
});
afterAll(() => driver.close());

describe("ledgerDigest", () => {
  it("is deterministic: same ledger and day, same digest and hash", async () => {
    const again = await asTenant(driver, northwind, (sql) => ledgerDigest(sql, new Date("2026-10-31T23:00:00Z")));
    expect(again).toEqual(digest);
    expect(digestHash(again)).toBe(digestHash(digest));
  });

  it("covers six months in the reporting currency, with nothing left unconverted", () => {
    expect(digest.currency).toBe("DKK");
    expect(digest.months).toEqual(["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
    expect(digest.unconverted).toEqual([]);
    expect(digest.spend.byMonth).toHaveLength(6);
    // Whole units: the sum of rounded months is within a unit per month of the total.
    expect(Math.abs(digest.spend.byMonth.reduce((a, b) => a + b, 0) - digest.spend.total)).toBeLessThanOrEqual(6);
  });

  it("is metadata only: no ids, emails or people", () => {
    const text = JSON.stringify(digest);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    expect(text).not.toMatch(/@/);
    for (const role of ["Head of Operations", "Customer Support Lead", "CFO"]) expect(text).not.toContain(role);
  });

  it("splits unattributed spend by billing key, summing to the unattributed total", () => {
    const keys = digest.unattributed.billingKeys;
    expect(keys.map((k) => k.service)).toContain("ChatGPT Business");
    expect(keys.find((k) => k.label.includes("owner left"))?.service).toBe("Anthropic API");
    expect(Math.abs(keys.reduce((a, k) => a + k.total, 0) - digest.unattributed.total)).toBeLessThanOrEqual(keys.length);
  });

  it("keeps claimed, measured and cost per hour saved per use case", () => {
    const triage = digest.useCases.find((u) => u.title.startsWith("Support ticket"))!;
    expect(triage.claimedHoursPerMonth).toBe(60);
    expect(triage.measured.map((m) => m.hours)).toEqual([38, 45, 49]);
    expect(triage.costPerHourSaved.map((c) => c.month)).toEqual(["2026-08", "2026-09", "2026-10"]);
    expect(triage.evaluations.map((e) => e.ageDays)).toEqual([41, 16]);
  });
});

describe("deterministicFindings", () => {
  it("finds growth, unattributed share, claims not met, the missing evaluation and the rejected gate", () => {
    const f = deterministicFindings(digest);
    const ids = f.map((x) => x.id);
    expect(ids).toContain("spend-total");
    expect(f.find((x) => x.id === "growth-largest")?.title).toBe("Largest increase: Anthropic API");
    expect(f.find((x) => x.id === "unattributed")).toMatchObject({ kind: "risk", severity: "high" });
    expect(f.find((x) => x.id === "hours-total")?.text).toContain("saved 126 hours, against 205 hours");
    expect(ids).toContain("below-claim:commissioning-report-drafting");
    expect(ids).toContain("cost-per-hour:support-ticket-triage-and-draft-replies");
    expect(ids).toContain("stale-evaluation:manufacturing-ai-assistant-in-the-product");
    expect(ids).toContain("no-evaluation:rfp-and-security-questionnaire-answers");
    expect(ids).toContain("gate-rejected:rfp-and-security-questionnaire-answers");
    expect(ids.some((i) => i.startsWith("retired-billed"))).toBe(false); // Otter stopped before retirement
    expect(new Set(ids).size).toBe(ids.length);
    for (const x of f) expect(evidenceTargets(digest)).toContain(x.evidenceLink);
  });
});

describe("numbersIn and checkNumbers", () => {
  it("reads figures, skips dates and digits inside names", () => {
    expect(numbersIn("DKK 35,796 in Oct 2026, +13% on 14 October; 2.5× since 2026-05-01", [])).toEqual([35796, 13, 2.5]);
    expect(numbersIn("Microsoft 365 Copilot (DKK 1,601)", ["Microsoft 365 Copilot"])).toEqual([1601]);
    expect(numbersIn("Marketing 2 seats")).toEqual([2]);
  });

  it("flags a number that is in neither the findings nor the digest", () => {
    const findings = deterministicFindings(digest);
    const a: Analysis = {
      headline: "Spend was DKK 39,332 in October.",
      insights: [
        { title: "Made up", body: "Spend will reach DKK 99,999 next year.", kind: "trend", severity: "low", evidenceLink: "/spend" },
        { title: "Digest only", body: "The triage label accuracy was 91%.", kind: "trend", severity: "low", evidenceLink: "/spend" },
        { title: "x", body: "y", kind: "risk", severity: "low", evidenceLink: "/spend" },
      ],
      actions: [],
    };
    expect(checkNumbers(a, findings, digest)).toEqual({ total: 3, inFindings: 1, inDigestOnly: 1, unmatched: ["99999"] });
  });
});

describe("the checked-in Northwind analysis", () => {
  it("was written from the demo's digest, and every number in it is in the findings", () => {
    expect(northwindFile.digestHash).toBe(digestHash(digest));
    expect(northwindFile.generatedAt.slice(0, 10)).toBe(digest.asOf);
    const a = { headline: northwindFile.headline, insights: northwindFile.insights, actions: northwindFile.actions } as Analysis;
    const check = checkNumbers(a, deterministicFindings(digest), digest);
    expect(check.unmatched).toEqual([]);
    expect(check.inDigestOnly).toBe(0);
    expect(check.inFindings).toBe(check.total);
    expect(check.total).toBeGreaterThan(20);
  });

  it("keeps the shape: one-sentence headline, 3–6 insights of at most 60 words, 3 actions, known links", () => {
    expect(northwindFile.headline.split(/[.!?](\s|$)/).filter((s) => s.trim()).length).toBe(1);
    expect(northwindFile.insights.length).toBeGreaterThanOrEqual(3);
    expect(northwindFile.insights.length).toBeLessThanOrEqual(6);
    for (const i of northwindFile.insights) expect(i.body.trim().split(/\s+/).length).toBeLessThanOrEqual(60);
    expect(northwindFile.actions).toHaveLength(3);
    const targets = evidenceTargets(digest);
    for (const x of [...northwindFile.insights, ...northwindFile.actions]) expect(targets).toContain(x.evidenceLink);
    expect(northwindFile.model).toMatch(/not an API call/);
  });

  it("is seeded by demo mode, reads back through RLS, and stays invisible to another tenant", async () => {
    // openDemoDriver already called seedInsights with the checked-in file.
    const mine = await asTenant(driver, { ...northwind, role: "viewer" }, (sql) => latestInsights(sql));
    expect(mine).toMatchObject({ source: "claude", headline: northwindFile.headline, digestHash: northwindFile.digestHash });
    expect(mine!.generatedAt).toBe("2026-10-31T20:25:00Z");
    expect(mine!.insights).toHaveLength(northwindFile.insights.length);
    expect(mine!.actions).toHaveLength(3);
    expect(await asTenant(driver, other, (sql) => latestInsights(sql))).toBeNull();
  });

  it("refuses an insert for another tenant from the app role", async () => {
    const r = rulesOnlyAnalysis(digest, deterministicFindings(digest));
    await expect(asTenant(driver, other, (sql) => storeInsights(sql, northwind.tenantId, r, NOW))).rejects.toThrow();
  });

  it("resolves use-case links to the live ids", async () => {
    const refs = await asTenant(driver, northwind, (sql) => useCaseRefs(sql));
    const id = refs.get("rfp-and-security-questionnaire-answers");
    expect(resolveEvidence("use-case:rfp-and-security-questionnaire-answers", refs)).toBe(`/use-cases/${id}`);
    expect(resolveEvidence("use-case:gone", refs)).toBe("/inventory");
    expect(resolveEvidence("/spend", refs)).toBe("/spend");
    expect(resolveEvidence("https://example.com", refs)).toBe("/inventory");
  });
});

describe("rulesOnlyAnalysis", () => {
  it("leads with the most severe finding and suggests up to three actions", () => {
    const r = rulesOnlyAnalysis(digest, deterministicFindings(digest));
    expect(r.source).toBe("rules");
    expect(r.analysis.insights[0].severity).toBe("high");
    expect(r.analysis.insights.length).toBeLessThanOrEqual(6);
    expect(r.analysis.actions).toHaveLength(3);
    expect(checkNumbers(r.analysis, deterministicFindings(digest), digest).unmatched).toEqual([]);
  });
});

describe("analyzeWithClaude (no network: a recorded response shape)", () => {
  const answer = {
    headline: "AI spend reached DKK 35,796 in October.",
    insights: [
      { title: "Unattributed", body: "DKK 12,818 (36%) has no use case.", kind: "risk", severity: "high", evidenceLink: "/billing" },
      { title: "Growth", body: "Azure OpenAI reached DKK 10,464.", kind: "trend", severity: "medium", evidenceLink: "/spend" },
      { title: "RFP", body: "Rejected at the gate.", kind: "action", severity: "medium", evidenceLink: "use-case:rfp-and-security-questionnaire-answers" },
    ],
    actions: [
      { text: "Map the seats.", evidenceLink: "/billing" },
      { text: "Evaluate RFP answers.", evidenceLink: "use-case:rfp-and-security-questionnaire-answers" },
      { text: "Check triage drafts.", evidenceLink: "/nowhere" },
    ],
  };
  const message = (over: Record<string, unknown> = {}) => ({
    id: "msg_01",
    type: "message",
    role: "assistant",
    model: CLAUDE_MODEL,
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: JSON.stringify(answer) },
    ],
    stop_reason: "end_turn",
    stop_details: null,
    usage: { input_tokens: 9000, output_tokens: 900 },
    ...over,
  });
  const fakeFetch = (body: unknown, status = 200) => {
    const calls: { url: string; init?: Parameters<FetchLike>[1] }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, init });
      return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
    };
    return { fetch, calls };
  };

  it("posts the digest and findings with a JSON schema, and parses the answer", async () => {
    const { fetch, calls } = fakeFetch(message());
    const findings = deterministicFindings(digest);
    const r = await analyzeWithClaude(digest, findings, { apiKey: "test-key", fetch });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.headers?.["x-api-key"]).toBe("test-key");
    const req = JSON.parse(calls[0].init!.body!);
    expect(req.model).toBe("claude-opus-5-5");
    expect(req.output_config.format.type).toBe("json_schema");
    expect(req.output_config.format.schema.properties.insights.items.properties.evidenceLink.enum).toEqual(evidenceTargets(digest));
    expect(req).not.toHaveProperty("temperature");
    expect(req).not.toHaveProperty("thinking");
    expect(req.system).toMatch(/Do not compute new numbers/);
    expect(req.system).toMatch(/Never invent/);
    expect(req.messages[0].content).toContain(JSON.stringify(digest));
    expect(req.messages[0].content).toContain(findings[0].text);

    expect(r.source).toBe("claude");
    expect(r.model).toBe(CLAUDE_MODEL);
    expect(r.digestHash).toBe(digestHash(digest));
    expect(r.analysis.insights).toHaveLength(3);
    expect(r.analysis.actions[2].evidenceLink).toBe("/inventory");
    expect(r.warnings).toEqual(["evidence link /nowhere is not a known page; replaced by /inventory"]);
  });

  it("stops on a refusal, a cut-off answer, an HTTP error or a wrong shape", async () => {
    const run = (body: unknown, status = 200) => analyzeWithClaude(digest, [], { apiKey: "k", fetch: fakeFetch(body, status).fetch });
    await expect(run(message({ stop_reason: "refusal", stop_details: { type: "refusal", category: "cyber" }, content: [] }))).rejects.toThrow(/declined.*cyber/);
    await expect(run(message({ stop_reason: "max_tokens" }))).rejects.toThrow(/cut off/);
    await expect(run({ type: "error", error: { type: "overloaded_error" } }, 529)).rejects.toThrow(/529/);
    await expect(run(message({ content: [{ type: "text", text: JSON.stringify({ headline: "x", insights: [], actions: [] }) }] }))).rejects.toThrow(/schema/);
  });
});
