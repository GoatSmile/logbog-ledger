/**
 * Seeds (or resets) the illustrative Northwind tenant for demos.
 *
 *   npm run seed:northwind
 *
 * Refuses LOGBOG_DB=postgres unless --yes is given, so it never lands in a
 * customer database by accident. With PGlite, stop `npm run dev` first.
 */
import { openDriver } from "../src/lib/db";
import { NORTHWIND_TENANT, seedNorthwind } from "../src/lib/seed-northwind";
import { loadEnvLocal } from "./lib/env";

async function main(): Promise<void> {
  loadEnvLocal();
  const kind = process.env.LOGBOG_DB || "pglite";
  if (kind !== "pglite" && !process.argv.includes("--yes")) throw new Error(`refusing LOGBOG_DB=${kind} without --yes`);
  const driver = await openDriver(kind);
  try {
    const id = await seedNorthwind(driver);
    console.log(`${driver.name}: seeded ${NORTHWIND_TENANT} (${id}).`);
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
