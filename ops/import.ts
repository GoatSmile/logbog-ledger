/**
 * Imports one month of cost for one tenant from one vendor.
 *
 *   npm run import -- --tenant <tenant id> --importer anthropic --month 2026-10 [--tool "Anthropic API"]
 *   npm run import -- --tenant <id> --importer csv --month 2026-10 --tool n8n --file costs.csv
 *   npm run import -- ... --dry-run          fetch and print, write nothing
 *   npm run import -- ... --cost-center "Valent (work)"   who pays these billing handles
 *
 * Credentials come from the environment (or .env.local), never from the
 * database yet (docs/DECISIONS.md, 2026-10-30):
 *   anthropic     ANTHROPIC_ADMIN_KEY
 *   openai        OPENAI_ADMIN_KEY
 *   twilio        TWILIO_ACCOUNT_SID, TWILIO_API_KEY_SID, TWILIO_API_KEY_SECRET
 *                 (a restricted API key that can read usage is enough)
 *   vercel        VERCEL_BILLING_TOKEN, VERCEL_TEAM_ID
 *   m365-copilot  M365_TENANT_ID, M365_CLIENT_ID, M365_CLIENT_SECRET,
 *                 M365_COPILOT_SEAT_PRICE (e.g. 30.00), M365_COPILOT_CURRENCY (e.g. USD)
 *
 * With LOGBOG_DB=pglite, stop `npm run dev` first (one process per data folder).
 */
import { readFileSync } from "node:fs";

import { ZodError } from "zod";

import { asSystem, asTenant, openDriver, type TenantContext } from "../src/lib/db";
import { format4 } from "../src/lib/importers/decimal";
import { getImporter } from "../src/lib/importers/registry";
import { fetchImport, recordFailedImport, recordImport } from "../src/lib/importers/run";
import type { FetchLike } from "../src/lib/importers/types";
import { monthSchema } from "../src/lib/schemas";
import { loadEnvLocal } from "./lib/env";

const DEFAULT_TOOL: Record<string, { name: string; kind: string }> = {
  anthropic: { name: "Anthropic API", kind: "model_api" },
  openai: { name: "OpenAI API", kind: "model_api" },
  twilio: { name: "Twilio", kind: "infrastructure" },
  vercel: { name: "Vercel", kind: "infrastructure" },
  "m365-copilot": { name: "Microsoft 365 Copilot", kind: "assistant" },
};

function args(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[a.slice(2)] = true;
    else out[a.slice(2)] = argv[++i];
  }
  return out;
}

function configFor(importer: string, a: Record<string, string | true>): unknown {
  const env = process.env;
  switch (importer) {
    case "anthropic":
      return { adminKey: env.ANTHROPIC_ADMIN_KEY };
    case "openai":
      return { adminKey: env.OPENAI_ADMIN_KEY };
    case "twilio":
      return { accountSid: env.TWILIO_ACCOUNT_SID, apiKeySid: env.TWILIO_API_KEY_SID, apiKeySecret: env.TWILIO_API_KEY_SECRET };
    case "vercel":
      return { token: env.VERCEL_BILLING_TOKEN, teamId: env.VERCEL_TEAM_ID };
    case "m365-copilot":
      return {
        tenantId: env.M365_TENANT_ID,
        clientId: env.M365_CLIENT_ID,
        clientSecret: env.M365_CLIENT_SECRET,
        seatPrice: env.M365_COPILOT_SEAT_PRICE,
        currency: env.M365_COPILOT_CURRENCY,
      };
    case "csv":
      if (typeof a.file !== "string") throw new Error("--importer csv needs --file <path>");
      return { csv: readFileSync(a.file, "utf8") };
    default:
      return {};
  }
}

async function main(): Promise<void> {
  loadEnvLocal();
  const a = args(process.argv.slice(2));
  if (typeof a.tenant !== "string" || typeof a.importer !== "string" || typeof a.month !== "string") {
    throw new Error("usage: npm run import -- --tenant <id> --importer <id> --month YYYY-MM [--tool name] [--file path] [--dry-run]");
  }
  const importer = getImporter(a.importer);
  const month = monthSchema.parse(a.month);
  const toolName = typeof a.tool === "string" ? a.tool : DEFAULT_TOOL[importer.id]?.name;
  if (!toolName) throw new Error(`--importer ${importer.id} needs --tool <name>`);

  const fetchIt = () => fetchImport(importer.id, configFor(importer.id, a), month, fetch as unknown as FetchLike);
  if (a["dry-run"]) {
    print(await fetchIt());
    return;
  }

  const driver = await openDriver();
  try {
    const [owner] = await asSystem(driver, (sql) =>
      sql.query<TenantContext>(
        `select tenant_id as "tenantId", person_id as "personId", role from logbog.members
          where tenant_id::text = $1 and role = 'owner' order by created_at limit 1`,
        [a.tenant],
      ),
    );
    if (!owner) throw new Error(`no tenant ${a.tenant} with an owner`);
    const toolId = await asTenant(driver, owner, async (sql) => {
      const [tool] = await sql.query<{ id: string }>(
        `insert into logbog.tools (tenant_id, vendor, name, kind) values ($1, $2, $3, $4)
         on conflict (tenant_id, name) do update set name = excluded.name returning id`,
        [owner.tenantId, importer.vendor, toolName, DEFAULT_TOOL[importer.id]?.kind ?? "other"],
      );
      return tool.id;
    });
    let result;
    try {
      result = await fetchIt();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await asTenant(driver, owner, (sql) => recordFailedImport(sql, owner, toolId, importer.id, month, message));
      throw e;
    }
    print(result);
    const summary = await asTenant(driver, owner, (sql) => recordImport(sql, owner, toolId, importer.id, month, result));
    console.log(`written: ${summary.lineCount} lines, ${summary.attributed} attributed, ${summary.unmapped.length} waiting for a mapping`);
    if (typeof a["cost-center"] === "string") {
      const ids = result.lines.map((l) => l.externalId);
      await asTenant(driver, owner, (sql) =>
        sql.query("update logbog.billing_keys set cost_center = $1 where tool_id = $2 and external_id = any($3)", [
          a["cost-center"],
          toolId,
          ids,
        ]),
      );
      console.log(`cost center "${a["cost-center"]}" set on ${ids.length} billing handle(s)`);
    }
    if (importer.id !== "csv") {
      const [{ n }] = await asTenant(driver, owner, (sql) =>
        sql.query<{ n: number }>(
          "select count(*)::int as n from logbog.cost_lines where tool_id = $1 and month = $2 and source = 'csv'",
          [toolId, month],
        ),
      );
      if (n > 0) console.log(`warning: ${toolName} also has ${n} CSV line(s) for this month; unless that is a credit or adjustment, drop that month from the spend file and reload, or it counts twice`);
    }
  } finally {
    await driver.close();
  }

  function print(result: Awaited<ReturnType<typeof fetchIt>>): void {
    console.log(`${importer.label}, ${month.slice(0, 7)}: ${result.lines.length} lines`);
    for (const l of result.lines) console.log(`  ${l.externalId}  ${format4(l.amount)} ${l.currency}${l.label ? `  (${l.label})` : ""}`);
    for (const n of result.notes) console.log(`  note: ${n}`);
  }
}

main().catch((e) => {
  if (e instanceof ZodError) {
    const fields = e.issues.map((i) => i.path.join(".") || "config").join(", ");
    console.error(`missing or invalid credentials: ${fields}. Set the env vars listed at the top of ops/import.ts in .env.local.`);
    process.exit(1);
  }
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
