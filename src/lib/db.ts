/**
 * Database access. Two drivers behind one interface, chosen by LOGBOG_DB:
 *
 *   pglite    embedded Postgres (WebAssembly). The laptop default and the test
 *             database. Applies supabase/migrations on open, recording each in
 *             the same ledger table `supabase db push` uses.
 *   postgres  any Postgres, Supabase in deployment (DATABASE_URL). Migrations
 *             are applied with the Supabase CLI, never by the app.
 *
 * Every request runs in asTenant: one transaction as role logbog_app with
 * logbog.tenant_id and logbog.person_id set, so the schema's RLS policies do the isolation.
 * asSystem skips the role switch and is for sign-in lookups and seeding only.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

export interface Driver {
  readonly name: string;
  transaction<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface TenantContext {
  tenantId: string;
  personId: string;
  role: "owner" | "editor" | "viewer";
}

export async function asTenant<T>(driver: Driver, ctx: TenantContext, fn: (sql: Sql) => Promise<T>): Promise<T> {
  return driver.transaction(async (sql) => {
    await sql.query("set local role logbog_app");
    await sql.query("select set_config('logbog.tenant_id', $1, true), set_config('logbog.person_id', $2, true)", [
      ctx.tenantId,
      ctx.personId,
    ]);
    return fn(sql);
  });
}

export async function asSystem<T>(driver: Driver, fn: (sql: Sql) => Promise<T>): Promise<T> {
  return driver.transaction(fn);
}

// Drivers ---------------------------------------------------------------

const MIGRATIONS_DIR = path.join(process.cwd(), "supabase", "migrations");

async function openPglite(dataDir: string): Promise<Driver> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (!dataDir.includes("://")) mkdirSync(dataDir, { recursive: true });
  const db = await PGlite.create(dataDir);
  await applyMigrations(db);
  return {
    name: `pglite(${dataDir})`,
    transaction: (fn) =>
      db.transaction((tx) => fn({ query: async (text, params) => (await tx.query(text, params)).rows as never })),
    close: () => db.close(),
  };
}

/** Applies supabase/migrations/*.sql not yet in the ledger, in version order. */
async function applyMigrations(db: {
  exec(sql: string): Promise<unknown>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}): Promise<void> {
  await db.exec(`
    create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, name text);
  `);
  const done = new Set(
    (await db.query<{ version: string }>("select version from supabase_migrations.schema_migrations")).rows.map(
      (r) => r.version,
    ),
  );
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  for (const file of files) {
    const [, version, name] = file.match(/^(\d+)_(.+)\.sql$/)!;
    if (done.has(version)) continue;
    const body = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    await db.exec(`begin; ${body}; commit;`);
    await db.query("insert into supabase_migrations.schema_migrations (version, name) values ($1, $2)", [version, name]);
  }
}

async function openPostgres(url: string): Promise<Driver> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString: url, max: 5 });
  return {
    name: "postgres",
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await fn({ query: async (text, params) => (await client.query(text, params)).rows });
        await client.query("commit");
        return result;
      } catch (e) {
        await client.query("rollback");
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

const DRIVERS: Record<string, () => Promise<Driver>> = {
  pglite: () => openPglite(process.env.LOGBOG_PGLITE_DIR || ".data/pglite"),
  postgres: () => {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("LOGBOG_DB=postgres needs DATABASE_URL");
    return openPostgres(url);
  },
  // In memory, seeded for a shared demo link (src/lib/demo.ts).
  demo: async () => (await import("./demo")).openDemoDriver(),
};

export function openDriver(kind: string = process.env.LOGBOG_DB || "pglite"): Promise<Driver> {
  const open = DRIVERS[kind];
  if (!open) throw new Error(`unknown LOGBOG_DB "${kind}"; known: ${Object.keys(DRIVERS).join(", ")}`);
  return open();
}

/** In-memory PGlite with migrations applied: for tests. */
export function openMemoryDriver(): Promise<Driver> {
  return openPglite("memory://");
}

// One driver per server process; survives Next.js dev reloads.
const holder = globalThis as unknown as { __logbogDriver?: Promise<Driver> };

export function getDriver(): Promise<Driver> {
  holder.__logbogDriver ??= openDriver();
  return holder.__logbogDriver;
}
