/**
 * An illustrative ledger for Northwind, for a demo: what the AI estate of an
 * invented manufacturing-software company could look like six months into
 * having an AI operations owner.
 *
 * Northwind is invented. Every tool, seat count, amount, score and person
 * below is made up, and the tenant carries a notice saying so on every page.
 * People are roles, not names. Seat prices are assumed list prices, not
 * checked against 2026 price lists.
 *
 * Re-running replaces the tenant (delete cascades), so the demo can be reset.
 * The generic demo profile seeds the same ledger under an invented company:
 * only the names change (src/lib/demo-profile.ts).
 */
import { asSystem, type Driver, type Sql } from "./db";
import { DEMO_PROFILES, type DemoProfile } from "./demo-profile";

export const NORTHWIND_TENANT = DEMO_PROFILES.northwind.tenant;

const MONTHS = ["2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01"];

type Six = [number, number, number, number, number, number];

interface CostSpec {
  tool: string;
  key: string;
  label: string;
  currency: string;
  amounts: Six;
  costCenter: string;
  /** Agent name or use-case key; unset leaves the key unmapped. */
  agent?: string;
  useCase?: string;
}

export async function seedNorthwind(driver: Driver, profile: DemoProfile = DEMO_PROFILES.northwind): Promise<string> {
  return asSystem(driver, async (sql) => {
    await sql.query("delete from logbog.tenants where name = $1", [profile.tenant]);
    const one = async (text: string, params: unknown[]) => (await sql.query<{ id: string }>(text, params))[0].id;
    const tenant = await one("insert into logbog.tenants (name, notice, reporting_currency) values ($1, $2, 'DKK') returning id", [
      profile.tenant,
      profile.notice,
    ]);

    // People: roles only. Emails on a reserved example domain.
    const people: Record<string, string> = {};
    const roles: [string, string, string][] = [
      ["aiops", "AI Operations Specialist", "owner"],
      ["coo", "Head of Operations", "owner"],
      ["support", "Customer Support Lead", "editor"],
      ["services", "Engineering Services Lead", "editor"],
      ["rnd", "Head of R&D", "editor"],
      ["sales", "Head of Sales", "editor"],
      ["marketing", "Marketing Lead", "editor"],
      ["cfo", "CFO", "viewer"],
    ];
    for (const [k, name, role] of roles) {
      people[k] = await one(
        `insert into logbog.people (email, display_name) values ($1, $2)
         on conflict (email) do update set display_name = excluded.display_name returning id`,
        [`${k}@${profile.emailDomain}`, name],
      );
      await sql.query("insert into logbog.members (tenant_id, person_id, role) values ($1, $2, $3)", [tenant, people[k], role]);
    }

    const tools: Record<string, string> = {};
    for (const [vendor, name, kind] of [
      ["OpenAI", "ChatGPT Business", "assistant"],
      ["Anthropic", "Claude Team", "assistant"],
      ["Microsoft", "Microsoft 365 Copilot", "assistant"],
      ["Otter.ai", "Otter.ai", "assistant"],
      ["OpenAI", "ChatGPT Plus (expensed)", "assistant"],
      ["GitHub", "GitHub Copilot Business", "coding"],
      ["Anthropic", "Anthropic API", "model_api"],
      ["Microsoft", "Azure OpenAI", "model_api"],
      ["Zendesk", "Zendesk AI agents", "agent_platform"],
      ["n8n", "n8n Cloud", "automation"],
      ["DeepL", "DeepL Pro", "other"],
    ] as const) {
      tools[name] = await one("insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, $2, $3, $4) returning id", [
        tenant,
        vendor,
        name,
        kind,
      ]);
    }

    const connectors: Record<string, string> = {};
    for (const [name, kind, scopes, classes] of [
      ["Zendesk", "mcp_server", ["tickets:read", "tickets:write-draft"], ["personal", "confidential"]],
      ["Jira", "mcp_server", ["issues:read"], ["internal"]],
      ["SharePoint", "mcp_server", ["sites:read"], ["internal", "confidential"]],
      [`${profile.platform} API`, "api", ["production-data:read"], ["confidential"]],
      ["HubSpot", "api", ["deals:read", "files:read"], ["personal", "internal"]],
      ["GitHub", "mcp_server", ["repo:read"], ["confidential"]],
    ] as const) {
      connectors[name] = await one(
        "insert into logbog.connectors (tenant_id, name, kind, scopes, data_classes) values ($1, $2, $3, $4, $5) returning id",
        [tenant, name, kind, scopes, classes],
      );
    }

    // Use cases, with how far they got. Each is added before its first gate. The AI Operations
    // Specialist starts in May 2026 (agents and the first imports date from then); what was added
    // before that was added by the Head of Operations.
    const ADDED: Record<string, string> = {
      meetings: "2026-01-20",
      assistant: "2026-02-23",
      coding: "2026-03-02",
      triage: "2026-05-11",
      rfp: "2026-07-27",
      translation: "2026-08-03",
      commissioning: "2026-08-17",
    };
    const AIOPS_FROM = "2026-05-01";
    const uc: Record<string, string> = {};
    const useCase = async (
      key: string,
      owner: string,
      title: string,
      process: string,
      systems: string[],
      classes: string[],
      claimedHours: number | null,
      note: string,
      stage: string,
    ) => {
      const added = ADDED[key];
      uc[key] = await one(
        `insert into logbog.use_cases (tenant_id, title, process, owner_person_id, systems_touched, data_classes,
           claimed_hours_per_month, claimed_benefit_note, stage, created_by, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
        [tenant, title, process, people[owner], systems, classes, claimedHours, note, stage,
          added < AIOPS_FROM ? people.coo : people.aiops, added],
      );
    };
    await useCase("triage", "support", "Support ticket triage and draft replies",
      `Classify incoming tickets, pull the line's recent stops from ${profile.platform}, draft a reply for the engineer to send`,
      ["Zendesk", "Jira", profile.platform], ["personal", "confidential"], 60, "Faster first response for 3 support engineers", "controlled_production");
    await useCase("commissioning", "services", "Commissioning report drafting",
      "After a line is connected, draft the commissioning report from install notes and the first week of data",
      ["SharePoint", profile.platform], ["confidential"], 40, "Report written in 1 hour instead of 4", "pilot");
    await useCase("assistant", "rnd", "Manufacturing AI Assistant (in the product)",
      "Customers ask about downtime, OEE and scrap in plain language; answers come from their own production data",
      [profile.platform], ["confidential"], null, "Product feature: adoption and answer quality, not internal hours", "scale");
    await useCase("rfp", "sales", "RFP and security questionnaire answers",
      "Draft answers to tenders and security questionnaires from approved past answers",
      ["HubSpot", "SharePoint"], ["internal", "confidential"], 25, "Sales engineer time per tender", "pilot");
    await useCase("coding", "rnd", "Coding assistants in R&D",
      "Claude Code and GitHub Copilot for firmware, cloud and app engineers",
      ["GitHub", "Jira"], ["confidential"], 80, "Engineering hours across 22 engineers", "scale");
    await useCase("translation", "marketing", "Website and datasheet translation (DE, PL)",
      "Translate marketing pages and datasheets from English to German and Polish",
      ["Webflow", "SharePoint"], ["public"], 15, "Agency translation replaced for routine pages", "intake");
    await useCase("meetings", "coo", "Meeting transcription",
      "Record and summarise customer and internal meetings", ["Teams"], ["personal", "internal"], 12,
      "Notes written for everyone", "retired");

    const agents: Record<string, string> = {};
    const agent = async (name: string, ucKey: string, tool: string, model: string, owner: string, conns: string[], description: string) => {
      const id = await one(
        `insert into logbog.agents (tenant_id, name, description, use_case_id, tool_id, model, owner_person_id, data_classes, status, created_at)
         select $1, $2, $3, $4, $5, $6, $7, u.data_classes, 'active', greatest('2026-05-04'::timestamptz, u.created_at + interval '7 days')
           from logbog.use_cases u where u.id = $4 returning id`,
        [tenant, name, description, uc[ucKey], tools[tool], model, people[owner]],
      );
      for (const c of conns) {
        await sql.query("insert into logbog.agent_connectors (tenant_id, agent_id, connector_id) values ($1, $2, $3)", [tenant, id, connectors[c]]);
      }
      await sql.query(
        "insert into logbog.agent_versions (tenant_id, agent_id, model, prompt_version, connector_ids, changed_by) values ($1, $2, $3, 'v1', $4, $5)",
        [tenant, id, model, conns.map((c) => connectors[c]), people[owner]],
      );
      agents[name] = id;
    };
    await agent("Support triage agent", "triage", "Anthropic API", "claude-sonnet-5-5", "support", ["Zendesk", "Jira", `${profile.platform} API`],
      "Labels tickets, attaches recent stops for the customer's line, drafts the reply");
    await agent("Commissioning report agent", "commissioning", "Anthropic API", "claude-sonnet-5-5", "services", ["SharePoint", `${profile.platform} API`],
      "Drafts the commissioning report from install notes and first-week OEE");
    await agent("AI Assistant (production)", "assistant", "Azure OpenAI", "assumed: GPT model on Azure OpenAI", "rnd", [`${profile.platform} API`],
      "Answers customers' questions about their own lines");
    await agent("RFP answer drafter", "rfp", "Anthropic API", "claude-haiku-5-5", "sales", ["HubSpot", "SharePoint"],
      "Finds approved past answers and drafts new ones");
    await agent("Claude Code (R&D)", "coding", "Anthropic API", "claude-opus-5-5", "rnd", ["GitHub", "Jira"], "Coding agent in the terminal");

    // Monthly cost, May–Oct 2026. Seat lines are seats × an assumed list price.
    const seats = (n: Six, price: number) => n.map((x) => x * price) as Six;
    const costs: CostSpec[] = [
      { tool: "ChatGPT Business", key: "workspace:company", label: "Company workspace", currency: "USD",
        amounts: seats([38, 40, 42, 45, 45, 46], 25), costCenter: "Company-wide" },
      { tool: "Claude Team", key: "org:rnd", label: "R&D organisation", currency: "USD",
        amounts: seats([10, 10, 12, 12, 12, 14], 30), costCenter: "R&D" },
      { tool: "Microsoft 365 Copilot", key: "seats:management", label: "Management and sales seats", currency: "USD",
        amounts: seats([0, 0, 8, 8, 8, 8], 30), costCenter: "Sales" },
      { tool: "GitHub Copilot Business", key: `org:${profile.githubOrg}`, label: "Engineering organisation", currency: "USD",
        amounts: seats([20, 20, 22, 22, 22, 24], 19), costCenter: "R&D", useCase: "coding" },
      { tool: "Otter.ai", key: "team:ops", label: "Business plan", currency: "USD",
        amounts: [100, 100, 100, 0, 0, 0], costCenter: "Operations", useCase: "meetings" },
      { tool: "ChatGPT Plus (expensed)", key: "expenses", label: "Personal plans on expense claims", currency: "USD",
        amounts: [60, 60, 40, 40, 20, 20], costCenter: "" },
      { tool: "Anthropic API", key: "key:support-triage", label: "API key support-triage", currency: "USD",
        amounts: [0, 90, 140, 310, 420, 465], costCenter: "Customer Support", agent: "Support triage agent" },
      { tool: "Anthropic API", key: "key:commissioning", label: "API key commissioning", currency: "USD",
        amounts: [0, 0, 0, 0, 60, 110], costCenter: "Engineering Services", agent: "Commissioning report agent" },
      { tool: "Anthropic API", key: "key:rfp", label: "API key rfp", currency: "USD",
        amounts: [0, 0, 0, 25, 40, 55], costCenter: "Sales", agent: "RFP answer drafter" },
      { tool: "Anthropic API", key: "key:claude-code", label: "API key claude-code", currency: "USD",
        // A deliberate spike for the Alerts page: in October the R&D team points Claude Code at a
        // firmware-wide refactor on the larger model, and API usage more than doubles (410 → 980).
        amounts: [220, 260, 310, 380, 410, 980], costCenter: "R&D", agent: "Claude Code (R&D)" },
      { tool: "Anthropic API", key: "key:contractor-2025", label: "API key contractor-2025 (owner left)", currency: "USD",
        amounts: [0, 0, 35, 35, 35, 35], costCenter: "" },
      { tool: "Azure OpenAI", key: "deployment:assistant-prod", label: "Deployment assistant-prod", currency: "EUR",
        amounts: [410, 520, 690, 880, 1040, 1210], costCenter: "Product (cost of sales)", agent: "AI Assistant (production)" },
      { tool: "Azure OpenAI", key: "deployment:assistant-staging", label: "Deployment assistant-staging", currency: "EUR",
        amounts: [140, 150, 160, 180, 170, 190], costCenter: "R&D", useCase: "assistant" },
      { tool: "Zendesk AI agents", key: "account:support", label: "Automated resolutions", currency: "USD",
        amounts: [0, 0, 0, 180, 260, 300], costCenter: "Customer Support", useCase: "triage" },
      { tool: "n8n Cloud", key: "workspace:ops", label: "Pro plan", currency: "EUR",
        amounts: [50, 50, 50, 50, 50, 50], costCenter: "Operations" },
      { tool: "DeepL Pro", key: "team:marketing", label: "Team plan", currency: "EUR",
        amounts: [0, 0, 0, 35, 35, 35], costCenter: "Marketing", useCase: "translation" },
    ];
    for (const c of costs) {
      const agentId = c.agent ? agents[c.agent] : null;
      const ucId = c.useCase ? uc[c.useCase] : null;
      const key = await one(
        `insert into logbog.billing_keys (tenant_id, tool_id, external_id, label, agent_id, use_case_id, cost_center)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [tenant, tools[c.tool], c.key, c.label, agentId, ucId, c.costCenter],
      );
      for (const [i, amount] of c.amounts.entries()) {
        if (amount === 0) continue;
        await sql.query(
          `insert into logbog.cost_lines (tenant_id, tool_id, billing_key_id, agent_id, use_case_id, month, amount, currency, source)
           values ($1, $2, $3, $4, $5, $6, $7, $8, 'sample')`,
          [tenant, tools[c.tool], key, agentId, ucId, MONTHS[i], amount, c.currency],
        );
      }
    }

    // Evaluations.
    for (const [a, name, score, dataset, at] of [
      ["Support triage agent", "Triage label accuracy", 0.91, "200 tickets, Sep 2026", "2026-09-20"],
      ["Support triage agent", "Draft sent without edits", 0.62, "Oct 2026 live sample, 150 tickets", "2026-10-15"],
      ["Commissioning report agent", "Required report sections complete", 0.85, "12 past reports", "2026-10-10"],
      // Run before the scale gate (15 Sep, 56 days later) and not since: by 31 Oct it is past
      // the 90 days a use case in production should go between evaluations.
      ["AI Assistant (production)", "Answers grounded in the plant's data", 0.94, "Golden set v3, 300 questions", "2026-07-21"],
      ["Claude Code (R&D)", "PRs merged without rework", 0.78, "Sep 2026 PRs", "2026-09-28"],
    ] as const) {
      await sql.query("insert into logbog.evaluations (tenant_id, agent_id, name, score, dataset, run_at) values ($1, $2, $3, $4, $5, $6)", [
        tenant, agents[a], name, score, dataset, at,
      ]);
    }

    // Measured value.
    const measure = (k: string, month: string, hours: number | null, other: string, method: string, by: string) =>
      sql.query(
        `insert into logbog.value_measurements (tenant_id, use_case_id, month, hours_saved, other_benefit, method, recorded_by)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [tenant, uc[k], month, hours, other, method, people[by]],
      );
    const handle = "Zendesk handle time before and after, 3 support engineers";
    await measure("triage", "2026-08-01", 38, "", handle, "support");
    await measure("triage", "2026-09-01", 45, "", handle, "support");
    await measure("triage", "2026-10-01", 49, "", handle, "support");
    await measure("commissioning", "2026-10-01", 16, "", "Time sheets, 4 commissioning jobs", "services");
    await measure("rfp", "2026-10-01", 9, "", "Sales engineer time sheets, 2 tenders", "sales");
    for (const [m, h] of [["2026-07-01", 40], ["2026-08-01", 46], ["2026-09-01", 50], ["2026-10-01", 52]] as const) {
      await measure("coding", m, h, "", "Monthly survey of 18 engineers, self-reported", "rnd");
    }
    for (const [m, q, r] of [["2026-08-01", 1480, "4.1"], ["2026-09-01", 1790, "4.2"], ["2026-10-01", 2140, "4.3"]] as const) {
      await measure("assistant", m, null, `${q} questions answered at customer sites; rated ${r}/5`, "Product analytics", "rnd");
    }
    await measure("meetings", "2026-05-01", 12, "", "Estimate from meeting count", "coo");
    await measure("meetings", "2026-06-01", 10, "", "Estimate from meeting count", "coo");

    // Gate decisions: who approved what, on what evidence.
    const decide = (k: string, from: string, to: string, decision: string, by: string, at: string, attestations: Record<string, string>, note = "") =>
      sql.query(
        `insert into logbog.gate_decisions (tenant_id, use_case_id, from_stage, to_stage, decision, approver_person_id, evidence, note, decided_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [tenant, uc[k], from, to, decision, people[by], JSON.stringify({ checks: [], attestations, selfApproved: false }), note, at],
      );
    await decide("assistant", "intake", "pilot", "approved", "coo", "2026-03-10", { success: "80% of answers grounded at 5 pilot customers" });
    await decide("assistant", "pilot", "controlled_production", "approved", "coo", "2026-05-20", {
      hitl: "Answers cite the data they used; no actions on the line", dpia: "Not personal data; customer DPA clause 7", rollback: "Feature flag per customer, R&D on call",
    });
    await decide("assistant", "controlled_production", "scale", "approved", "aiops", "2026-09-15", { capacity: "R&D owns it; cost of sales budget per customer" });
    await decide("coding", "intake", "pilot", "approved", "coo", "2026-04-02", { success: "Half the engineers use it weekly" });
    await decide("coding", "pilot", "controlled_production", "approved", "coo", "2026-06-10", {
      hitl: "Every change goes through code review", rollback: "Revoke seats and API key",
    });
    await decide("coding", "controlled_production", "scale", "approved", "coo", "2026-09-30", { capacity: "Seats budgeted per engineer in R&D" });
    await decide("triage", "intake", "pilot", "approved", "coo", "2026-06-03", { success: "First response under 2 hours for 80% of tickets" });
    await decide("triage", "pilot", "controlled_production", "approved", "coo", "2026-08-12", {
      hitl: "Agent drafts; a support engineer reviews and sends", dpia: "DPIA-2026-07 (customer contact names)", rollback: "Support lead disables the Zendesk trigger",
    });
    await decide("commissioning", "intake", "pilot", "approved", "coo", "2026-09-02", { success: "Engineers accept the draft with light edits on 3 of 4 jobs" });
    await decide("rfp", "intake", "pilot", "approved", "coo", "2026-08-20", { success: "Draft covers 70% of questions from approved answers" });
    await decide("rfp", "pilot", "controlled_production", "rejected", "coo", "2026-10-14", {}, "No evaluation yet, and answers need sources cited before they go to customers");
    await decide("meetings", "intake", "pilot", "approved", "coo", "2026-02-05", { success: "Notes shared within an hour" });
    await decide("meetings", "pilot", "controlled_production", "approved", "coo", "2026-03-04", {
      hitl: "Organiser checks the summary", dpia: "DPIA-2026-02 (meeting participants)", rollback: "Cancel subscription",
    });
    await decide("meetings", "controlled_production", "retired", "approved", "aiops", "2026-08-05", { reason: "Replaced by Teams transcription in Microsoft 365" });

    // Monthly budgets, set in the spring and not revised since. At October's rates (ECB) they give
    // the Alerts page a believable mix:
    //   Product (cost of sales)  over: the in-product AI Assistant grew 16% m/m (EUR 1,040 → 1,210)
    //   Customer Support         about 90% (triage agent plus Zendesk automated resolutions)
    //   Company total            about 94%, near the limit
    //   R&D                      about 77%, within budget despite the Claude Code spike
    //   Azure OpenAI (EUR)       87.5%, below its 90% warning mark
    const budget = (scope: string, ref: string | null, amount: number, currency: string, owner: string, warnAt = 80) =>
      sql.query(
        `insert into logbog.budgets (tenant_id, scope, scope_ref, monthly_amount, currency, warn_at_pct, owner_person_id, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, '2026-04-15')`,
        [tenant, scope, ref, amount, currency, warnAt, people[owner]],
      );
    await budget("tenant", null, 42000, "DKK", "cfo");
    await budget("cost_center", "Product (cost of sales)", 8500, "DKK", "rnd");
    await budget("cost_center", "R&D", 18000, "DKK", "rnd");
    await budget("cost_center", "Customer Support", 5700, "DKK", "support");
    await budget("cost_center", "Sales", 3000, "DKK", "sales");
    await budget("cost_center", "Marketing", 500, "DKK", "marketing");
    await budget("tool", tools["Azure OpenAI"], 1600, "EUR", "rnd", 90);

    return tenant;
  });
}

export async function northwindTenantId(sql: Sql): Promise<string | null> {
  const [t] = await sql.query<{ id: string }>("select id from logbog.tenants where name = $1", [NORTHWIND_TENANT]);
  return t?.id ?? null;
}
