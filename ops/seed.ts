/**
 * Seeds the laptop database with demo tenants and writes an MCP bearer token
 * for owner@valent.test into .env.local as LOGBOG_DEV_TOKEN.
 *
 *   npm run seed
 *
 * PGlite allows one process per data folder: stop `npm run dev` first.
 * Refuses LOGBOG_DB=postgres, so it never writes demo rows into Supabase.
 */
import { issueToken } from "../src/lib/auth";
import { openDriver } from "../src/lib/db";
import { seedDemo } from "../src/lib/seed";
import { loadEnvLocal, setEnvLocal } from "./lib/env";

async function main(): Promise<void> {
  loadEnvLocal();
  const kind = process.env.LOGBOG_DB || "pglite";
  if (kind !== "pglite") throw new Error(`seed writes demo data; refusing LOGBOG_DB=${kind}`);
  const driver = await openDriver(kind);
  try {
    const seeded = await seedDemo(driver);
    if (!seeded) {
      console.log(`${driver.name}: already has tenants, nothing seeded.`);
      return;
    }
    const token = await issueToken(driver, seeded.valentId, seeded.valentOwnerId, "dev seed");
    setEnvLocal("LOGBOG_DEV_TOKEN", token);
    console.log(`${driver.name}: seeded Valent (demo) and Bike Workshop (demo).`);
    console.log("MCP token for owner@valent.test written to .env.local as LOGBOG_DEV_TOKEN.");
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
