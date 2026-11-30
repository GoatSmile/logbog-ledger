/**
 * Revokes the laptop's "dev seed" MCP token for owner@valent.test, issues a
 * fresh one, and writes it to .env.local as LOGBOG_DEV_TOKEN.
 *
 *   npm run dev-token
 *
 * PGlite allows one process per data folder: stop `npm run dev` first.
 */
import { issueToken } from "../src/lib/auth";
import { asSystem, openDriver } from "../src/lib/db";
import { loadEnvLocal, setEnvLocal } from "./lib/env";

async function main(): Promise<void> {
  loadEnvLocal();
  if ((process.env.LOGBOG_DB || "pglite") !== "pglite") throw new Error("dev-token is for the laptop database only");
  const driver = await openDriver();
  try {
    const [owner] = await asSystem(driver, (sql) =>
      sql.query<{ tenantId: string; personId: string }>(
        `select m.tenant_id as "tenantId", m.person_id as "personId"
           from logbog.members m join logbog.people p on p.id = m.person_id
          where p.email = 'owner@valent.test'`,
      ),
    );
    if (!owner) throw new Error("no owner@valent.test: run npm run seed first");
    await asSystem(driver, (sql) =>
      sql.query(
        "update logbog.api_tokens set revoked_at = now() where person_id = $1 and label = 'dev seed' and revoked_at is null",
        [owner.personId],
      ),
    );
    setEnvLocal("LOGBOG_DEV_TOKEN", await issueToken(driver, owner.tenantId, owner.personId, "dev seed"));
    console.log(`${driver.name}: new dev token for owner@valent.test written to .env.local.`);
  } finally {
    await driver.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
