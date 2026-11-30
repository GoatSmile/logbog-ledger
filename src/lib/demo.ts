/**
 * Demo mode: a read-only Logbog for a shared link. LOGBOG_DB=demo opens an
 * in-memory database and seeds it on start; LOGBOG_DEMO=1 replaces the dev
 * sign-in with a page that opens one tenant as a viewer. Nothing a visitor
 * does is kept: each server instance starts from the same seed.
 *
 * Seeded: the illustrative tenant (Northwind, or an invented company under
 * LOGBOG_DEMO_PROFILE=generic; src/lib/demo-profile.ts), and optionally one real tenant
 * from LOGBOG_DEMO_OWN, a base64 JSON {tenant, ownerName, currency,
 * useCases, csv} with a spend file (src/lib/spend-file.ts), usually made with
 * `npm run export-spend` so it matches the ledger. It lives in the host's
 * environment, never in the repository.
 *
 * Sessions name the tenant and person, not their ids: ids differ per server
 * instance because each one seeds its own database.
 */
import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { saveRates } from "./fx";
import { digestHash, ledgerDigest, seedInsights } from "./insights";
import northwindInsights from "./insights-northwind.json";
import { setHourlyValue } from "./overview";
import { demoProfile } from "./demo-profile";
import { seedNorthwind } from "./seed-northwind";
import { ensureTenantOwner, ensureUseCase, loadSpendFile, type RunRecord } from "./spend-file";

export const DEMO_COOKIE = "logbog_demo";

export function demoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LOGBOG_DEMO === "1";
}

/**
 * Northwind's loaded cost of one staff hour, in DKK: an explicit assumption
 * (salary, pension, overhead), not a Northwind figure. It puts a money value on
 * measured hours saved on the Overview page. The real tenant gets none.
 */
export const NORTHWIND_HOURLY_VALUE_DKK = 450;

// ECB monthly average reference rates, units per EUR, fetched 2026-10-31 from
// data-api.ecb.europa.eu (series EXR.M.<CUR>.EUR.SP00.A). October covers the
// days published by then. Fixed here so a demo start needs no network.
const RATES: Record<string, Record<string, number>> = {
  USD: { "05": 1.16732, "06": 1.1518, "07": 1.1417478, "08": 1.1593095, "09": 1.1513227, "10": 1.1201591 },
  DKK: { "05": 7.472815, "06": 7.4744318, "07": 7.4751783, "08": 7.475519, "09": 7.4751727, "10": 7.4745864 },
};

interface OwnSpend {
  tenant: string;
  ownerName: string;
  currency: string;
  useCases?: string[];
  csv: string;
  runs?: RunRecord[];
}

export async function openDemoDriver(env: NodeJS.ProcessEnv = process.env): Promise<Driver> {
  const driver = await openMemoryDriver();
  const profile = demoProfile(env);
  const northwindId = await seedNorthwind(driver, profile);
  await asSystem(driver, (sql) => setHourlyValue(sql, northwindId, NORTHWIND_HOURLY_VALUE_DKK));
  await asSystem(driver, (sql) =>
    saveRates(
      sql,
      Object.entries(RATES).flatMap(([currency, byMonth]) =>
        Object.entries(byMonth).map(([m, perEur]) => ({ month: `2026-${m}-01`, currency, perEur })),
      ),
    ),
  );
  // The checked-in analysis, written from this exact seed and these rates (src/lib/insights.test.ts checks its hash).
  // The generic profile's ledger differs only in names (src/lib/demo.test.ts), so the same analysis applies;
  // it is stored against that ledger's own digest so the Insights page does not report it as out of date.
  const insights =
    profile.key === "northwind"
      ? northwindInsights
      : { ...northwindInsights, tenant: profile.tenant, digestHash: await illustrativeDigestHash(driver, northwindId) };
  await asSystem(driver, (sql) => seedInsights(sql, northwindId, insights));
  if (env.LOGBOG_DEMO_OWN) {
    const own = JSON.parse(Buffer.from(env.LOGBOG_DEMO_OWN, "base64").toString("utf8")) as OwnSpend;
    const owner = await asSystem(driver, (sql) =>
      ensureTenantOwner(sql, {
        tenant: own.tenant,
        ownerEmail: `owner@${own.tenant.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-demo.example`,
        ownerName: own.ownerName,
        currency: own.currency,
      }),
    );
    await asTenant(driver, owner, async (sql) => {
      for (const t of own.useCases ?? []) await ensureUseCase(sql, owner, t);
      await loadSpendFile(sql, owner, own.csv, own.runs ?? []);
    });
  }
  return driver;
}

export interface DemoChoice {
  tenant: string;
  notice: string;
}

/** One entry per tenant; the illustrative ones (with a notice) first. */
export async function demoChoices(driver: Driver): Promise<DemoChoice[]> {
  return asSystem(driver, (sql) =>
    sql.query<DemoChoice>("select name as tenant, notice from logbog.tenants order by notice = '', name"),
  );
}

/** The tenant's first owner, opened as a viewer: the demo never writes. */
export async function contextFromDemoCookie(driver: Driver, value: string | undefined): Promise<TenantContext | null> {
  if (!value || !demoEnabled()) return null;
  const [row] = await asSystem(driver, (sql) =>
    sql.query<{ tenantId: string; personId: string }>(
      `select m.tenant_id as "tenantId", m.person_id as "personId"
         from logbog.members m join logbog.tenants t on t.id = m.tenant_id
        where t.name = $1 and m.role = 'owner'
        order by m.created_at, m.person_id limit 1`,
      [value],
    ),
  );
  return row ? { ...row, role: "viewer" } : null;
}

/**
 * The demo's MCP token (LOGBOG_DEMO_MCP_TOKEN) opens the illustrative tenant
 * read-only, so a visitor can point Claude at it. Never the real tenant.
 */
export async function contextFromDemoToken(driver: Driver, token: string): Promise<TenantContext | null> {
  const expected = process.env.LOGBOG_DEMO_MCP_TOKEN;
  if (!demoEnabled() || !expected || expected.length < 24) return null;
  const { timingSafeEqual } = await import("node:crypto");
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return contextFromDemoCookie(driver, demoProfile().tenant);
}

/**
 * The demo token taken from an MCP link (`/api/mcp?key=…`), for connectors
 * that cannot send an Authorization header, such as Claude.ai and ChatGPT.
 * Only the demo token is read from a URL; a member's token never is, since
 * URLs end up in logs and browser histories.
 */
export async function contextFromDemoUrl(driver: Driver, url: string): Promise<TenantContext | null> {
  const key = new URL(url).searchParams.get("key");
  return key ? contextFromDemoToken(driver, key) : null;
}

/** The digest hash of the illustrative tenant on the day the checked-in analysis was written. */
async function illustrativeDigestHash(driver: Driver, tenantId: string): Promise<string> {
  const [owner] = await asSystem(driver, (sql) =>
    sql.query<{ personId: string }>(
      `select person_id as "personId" from logbog.members where tenant_id = $1 and role = 'owner' order by created_at, person_id limit 1`,
      [tenantId],
    ),
  );
  const ctx: TenantContext = { tenantId, personId: owner.personId, role: "owner" };
  return digestHash(await asTenant(driver, ctx, (sql) => ledgerDigest(sql, new Date(northwindInsights.generatedAt))));
}
