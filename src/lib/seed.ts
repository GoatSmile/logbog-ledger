/**
 * Demo data for a laptop database and for tests: two tenants, so isolation is
 * visible in the UI. Every cost line has source 'sample'; none of the amounts
 * are real bills.
 */
import { asSystem, type Driver } from "./db";
import { currentMonth } from "./ledger";

export interface SeedResult {
  valentId: string;
  workshopId: string;
  valentOwnerId: string;
  valentViewerId: string;
  workshopOwnerId: string;
  munrAgentId: string;
  munrUseCaseId: string;
}

function previousMonth(month: string): string {
  const d = new Date(`${month}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return currentMonth(d);
}

export async function seedDemo(driver: Driver, now: Date = new Date()): Promise<SeedResult | null> {
  return asSystem(driver, async (sql) => {
    const [{ n }] = await sql.query<{ n: number }>("select count(*)::int as n from logbog.tenants");
    if (n > 0) return null;

    const one = async (text: string, params: unknown[]) => (await sql.query<{ id: string }>(text, params))[0].id;
    const tenant = (name: string) => one("insert into logbog.tenants (name) values ($1) returning id", [name]);
    const person = (email: string, name: string) =>
      one("insert into logbog.people (email, display_name) values ($1, $2) returning id", [email, name]);
    const member = (t: string, p: string, role: string) =>
      sql.query("insert into logbog.members (tenant_id, person_id, role) values ($1, $2, $3)", [t, p, role]);
    const tool = (t: string, vendor: string, name: string, kind: string) =>
      one("insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, $2, $3, $4) returning id", [
        t,
        vendor,
        name,
        kind,
      ]);

    const valentId = await tenant("Valent (demo)");
    const workshopId = await tenant("Bike Workshop (demo)");
    const valentOwnerId = await person("owner@valent.test", "Valent Owner");
    const valentViewerId = await person("viewer@valent.test", "Valent Viewer");
    const workshopOwnerId = await person("owner@workshop.test", "Workshop Owner");
    await member(valentId, valentOwnerId, "owner");
    await member(valentId, valentViewerId, "viewer");
    await member(workshopId, workshopOwnerId, "owner");

    const anthropic = await tool(valentId, "Anthropic", "Anthropic API", "model_api");
    const openai = await tool(valentId, "OpenAI", "OpenAI API", "model_api");
    const n8n = await tool(valentId, "n8n", "n8n", "automation");
    const workshopAnthropic = await tool(workshopId, "Anthropic", "Anthropic API", "model_api");

    const munrUseCaseId = await one(
      `insert into logbog.use_cases (tenant_id, title, process, owner_person_id, systems_touched, data_classes,
         claimed_hours_per_month, claimed_benefit_note, stage, created_by)
       values ($1, 'Field-team call follow-up (MUNR)', 'Calls and meetings become promises, tasks and drafts',
         $2, '{Calendar,Telephony}', '{personal,internal}', 40, 'Sample: hours of admin saved per field rep', 'pilot', $2)
       returning id`,
      [valentId, valentOwnerId],
    );
    const munrAgentId = await one(
      `insert into logbog.agents (tenant_id, name, description, use_case_id, tool_id, model, owner_person_id,
         data_classes, status)
       values ($1, 'MUNR secretary', 'Sample: the first agent in Valent''s own ledger', $2, $3, 'claude-sonnet-5-5',
         $4, '{personal,internal}', 'active')
       returning id`,
      [valentId, munrUseCaseId, anthropic, valentOwnerId],
    );
    const workshopUseCase = await one(
      `insert into logbog.use_cases (tenant_id, title, owner_person_id, stage, created_by)
       values ($1, 'Order intake', $2, 'controlled_production', $2) returning id`,
      [workshopId, workshopOwnerId],
    );
    const workshopAgent = await one(
      `insert into logbog.agents (tenant_id, name, use_case_id, tool_id, model, owner_person_id, status)
       values ($1, 'Order intake assistant', $2, $3, 'claude-haiku-5-5', $4, 'active') returning id`,
      [workshopId, workshopUseCase, workshopAnthropic, workshopOwnerId],
    );

    const cost = (t: string, toolId: string, agent: string | null, useCase: string | null, month: string, amount: number, currency: string) =>
      sql.query(
        `insert into logbog.cost_lines (tenant_id, tool_id, agent_id, use_case_id, month, amount, currency, source)
         values ($1, $2, $3, $4, $5, $6, $7, 'sample')`,
        [t, toolId, agent, useCase, month, amount, currency],
      );
    const thisMonth = currentMonth(now);
    const lastMonth = previousMonth(thisMonth);
    const billingKey = (t: string, toolId: string, externalId: string, label: string, agent: string | null) =>
      one(
        `insert into logbog.billing_keys (tenant_id, tool_id, external_id, label, agent_id)
         values ($1, $2, $3, $4, $5) returning id`,
        [t, toolId, externalId, label, agent],
      );
    const munrKey = await billingKey(valentId, anthropic, "key:apikey_demo_munr", "API key apikey_demo_munr", munrAgentId);
    const strayKey = await billingKey(valentId, anthropic, "key:apikey_demo_stray", "API key apikey_demo_stray", null);
    const keyed = (keyId: string, agent: string | null, month: string, amount: number) =>
      sql.query(
        `insert into logbog.cost_lines (tenant_id, tool_id, billing_key_id, agent_id, month, amount, currency, source)
         values ($1, $2, $3, $4, $5, $6, 'USD', 'sample')`,
        [valentId, anthropic, keyId, agent, month, amount],
      );
    await keyed(munrKey, munrAgentId, thisMonth, 182.4);
    await keyed(munrKey, munrAgentId, lastMonth, 164.1);
    await keyed(strayKey, null, thisMonth, 23.1);
    await cost(valentId, openai, null, munrUseCaseId, thisMonth, 12, "USD");
    await cost(valentId, n8n, null, null, thisMonth, 20, "EUR");
    await cost(workshopId, workshopAnthropic, workshopAgent, null, thisMonth, 57.25, "USD");

    return { valentId, workshopId, valentOwnerId, valentViewerId, workshopOwnerId, munrAgentId, munrUseCaseId };
  });
}
