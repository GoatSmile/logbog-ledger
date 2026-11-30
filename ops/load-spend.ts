/**
 * Loads a spend file (src/lib/spend-file.ts) into a tenant, creating the
 * tenant and its owner first if no tenant has that name.
 *
 *   npm run load-spend -- --tenant-name Valent --owner-email you@example.com \
 *     --owner-name "Your Name" --currency DKK --file .data/valent-spend.csv \
 *     [--use-cases "Project A;Project B"]
 *
 * --use-cases creates those use cases even before any cost is mapped to them,
 * so the spend page lists them (at zero).
 * Keep real spend files under .data/ (git-ignored). Then `npm run fx` for the
 * months loaded. With LOGBOG_DB=pglite, stop `npm run dev` first.
 */
import { readFileSync } from "node:fs";

import { asSystem, asTenant, openDriver } from "../src/lib/db";
import { ensureTenantOwner, ensureUseCase, loadSpendFile } from "../src/lib/spend-file";
import { loadEnvLocal } from "./lib/env";

function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith("--") || argv[i + 1] === undefined) throw new Error(`expected --name value at ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

async function main(): Promise<void> {
  loadEnvLocal();
  const a = args(process.argv.slice(2));
  for (const k of ["tenant-name", "owner-email", "owner-name", "file"]) {
    if (!a[k]) throw new Error(`missing --${k}; see the header of ops/load-spend.ts`);
  }
  const currency = (a.currency ?? "EUR").toUpperCase();
  const text = readFileSync(a.file, "utf8");
  const driver = await openDriver();
  try {
    const owner = await asSystem(driver, (sql) =>
      ensureTenantOwner(sql, { tenant: a["tenant-name"], ownerEmail: a["owner-email"], ownerName: a["owner-name"], currency }),
    );
    const titles = (a["use-cases"] ?? "").split(";").map((t) => t.trim()).filter(Boolean);
    const { runs, lines } = await asTenant(driver, owner, async (sql) => {
      for (const t of titles) await ensureUseCase(sql, owner, t);
      return loadSpendFile(sql, owner, text);
    });
    console.log(`loaded ${lines} lines in ${runs} service-months; reporting currency ${currency}`);
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
