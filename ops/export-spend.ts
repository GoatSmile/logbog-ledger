/**
 * Writes one tenant's whole cost ledger as a spend file (any source: APIs,
 * spend files, CSV), e.g. to seed the demo with what the ledger shows.
 *
 *   npm run export-spend -- --tenant-name Valent > .data/valent-ledger.csv
 *   ... --runs .data/valent-runs.json      also write API imports' provenance
 *
 * Keep the output in .data/ (git-ignored). With PGlite, stop `npm run dev` first.
 */
import { asSystem, asTenant, openDriver, type TenantContext } from "../src/lib/db";
import { writeFileSync } from "node:fs";

import { exportImportRuns, exportSpendFile } from "../src/lib/spend-file";
import { loadEnvLocal } from "./lib/env";

async function main(): Promise<void> {
  loadEnvLocal();
  const i = process.argv.indexOf("--tenant-name");
  const name = i > 0 ? process.argv[i + 1] : undefined;
  if (!name) throw new Error("usage: npm run export-spend -- --tenant-name <name>");
  const driver = await openDriver();
  try {
    const [owner] = await asSystem(driver, (sql) =>
      sql.query<TenantContext>(
        `select m.tenant_id as "tenantId", m.person_id as "personId", m.role from logbog.members m
           join logbog.tenants t on t.id = m.tenant_id where t.name = $1 and m.role = 'owner' limit 1`,
        [name],
      ),
    );
    if (!owner) throw new Error(`no tenant named ${name} with an owner`);
    process.stdout.write(await asTenant(driver, owner, (sql) => exportSpendFile(sql)));
    const r = process.argv.indexOf("--runs");
    if (r > 0 && process.argv[r + 1]) {
      const runs = await asTenant(driver, owner, (sql) => exportImportRuns(sql));
      writeFileSync(process.argv[r + 1], JSON.stringify(runs, null, 2));
    }
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
