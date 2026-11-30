/**
 * Writes the insights for one tenant: a metadata-only digest of its ledger,
 * the rule-based findings, and Claude's analysis of both, stored as the
 * tenant's latest insights (the /insights page).
 *
 *   npm run analyze -- --tenant-name "Northwind (illustrative)"
 *   npm run analyze -- --tenant <tenant id>
 *   npm run analyze -- ... --dry-run          analyse and print, store nothing
 *   npm run analyze -- ... --now 2026-10-31   the day the digest describes (default: today, UTC)
 *   npm run analyze -- ... --out file.json    also write the analysis as a checked-in file
 *                                             (the format of src/lib/insights-northwind.json)
 *
 * The key is ANTHROPIC_API_KEY from the environment or this folder's
 * .env.local, never from anywhere else. Without it the rule-based findings
 * are stored on their own, and the output says so.
 *
 * To refresh the demo file from the API, run against the demo database (in
 * memory, seeded exactly as a demo instance is):
 *   LOGBOG_DB=demo npm run analyze -- --tenant-name "Northwind (illustrative)" \
 *     --now 2026-10-31 --dry-run --out src/lib/insights-northwind.json
 *
 * With LOGBOG_DB=pglite, stop `npm run dev` first (one process per data folder).
 */
import { writeFileSync } from "node:fs";

import { asSystem, asTenant, openDriver, type TenantContext } from "../src/lib/db";
import type { FetchLike } from "../src/lib/importers/types";
import {
  analyzeWithClaude,
  checkNumbers,
  deterministicFindings,
  ledgerDigest,
  rulesOnlyAnalysis,
  storeInsights,
  toInsightsFile,
} from "../src/lib/insights";
import { loadEnvLocal } from "./lib/env";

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

async function main(): Promise<void> {
  loadEnvLocal();
  const a = args(process.argv.slice(2));
  if (typeof a["tenant-name"] !== "string" && typeof a.tenant !== "string") {
    throw new Error('usage: npm run analyze -- --tenant-name "<name>" | --tenant <id> [--dry-run] [--now YYYY-MM-DD] [--out file.json]');
  }
  let now = new Date();
  if (typeof a.now === "string") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(a.now)) throw new Error("--now takes YYYY-MM-DD");
    // Midday UTC of that day; the digest only uses the date.
    now = new Date(`${a.now}T12:00:00Z`);
  }

  const driver = await openDriver();
  try {
    const [owner] = await asSystem(driver, (sql) =>
      sql.query<TenantContext & { name: string }>(
        `select m.tenant_id as "tenantId", m.person_id as "personId", m.role, t.name
           from logbog.members m join logbog.tenants t on t.id = m.tenant_id
          where (t.name = $1 or t.id::text = $2) and m.role = 'owner'
          order by m.created_at, m.person_id limit 1`,
        [typeof a["tenant-name"] === "string" ? a["tenant-name"] : null, typeof a.tenant === "string" ? a.tenant : null],
      ),
    );
    if (!owner) throw new Error(`no tenant ${a["tenant-name"] ?? a.tenant} with an owner`);

    const digest = await asTenant(driver, owner, (sql) => ledgerDigest(sql, now));
    const findings = deterministicFindings(digest);
    console.log(`${owner.name}: digest of ${digest.months[0]} – ${digest.months.at(-1)} as of ${digest.asOf}, ${findings.length} findings`);

    const apiKey = process.env.ANTHROPIC_API_KEY;
    let result;
    if (apiKey) {
      console.log("Asking Claude…");
      result = await analyzeWithClaude(digest, findings, { apiKey, fetch: fetch as unknown as FetchLike });
    } else {
      console.log("No ANTHROPIC_API_KEY in the environment or .env.local: rule-based insights only, no AI text.");
      result = rulesOnlyAnalysis(digest, findings);
    }

    console.log(`\n${result.analysis.headline}\n`);
    for (const i of result.analysis.insights) console.log(`  [${i.kind}, ${i.severity}] ${i.title}\n    ${i.body}\n    → ${i.evidenceLink}`);
    console.log("\nActions:");
    for (const x of result.analysis.actions) console.log(`  - ${x.text} (→ ${x.evidenceLink})`);
    const check = checkNumbers(result.analysis, findings, digest);
    console.log(
      `\nNumbers: ${check.inFindings} of ${check.total} found in the findings` +
        (check.inDigestOnly ? `, ${check.inDigestOnly} more only in the digest` : "") +
        (check.unmatched.length ? `; NOT FOUND: ${check.unmatched.join(", ")}` : ""),
    );
    for (const w of result.warnings) console.log(`warning: ${w}`);
    console.log(`model: ${result.model}`);

    if (typeof a.out === "string") {
      writeFileSync(a.out, JSON.stringify(toInsightsFile(owner.name, result, now), null, 2) + "\n");
      console.log(`written to ${a.out}`);
    }
    if (a["dry-run"]) {
      console.log("dry run: nothing stored");
      return;
    }
    const id = await asTenant(driver, owner, (sql) => storeInsights(sql, owner.tenantId, result, now));
    console.log(`stored as insights ${id} (${result.source})`);
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
