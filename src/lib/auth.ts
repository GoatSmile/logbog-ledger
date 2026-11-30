/**
 * Who is calling, as a TenantContext. Two ways in for the MVP:
 *
 *   bearer token  the MCP endpoint. Tokens are random, shown once, stored as
 *                 SHA-256 in logbog.api_tokens.
 *   dev sign-in   the web app on a laptop: a cookie naming a seeded member,
 *                 only while LOGBOG_DEV_LOGIN=1 and never on Vercel production.
 *
 * Microsoft Entra sign-in replaces the dev cookie once an Entra app
 * registration exists (docs/BACKLOG.md).
 */
import { createHash, randomBytes } from "node:crypto";

import { asSystem, type Driver, type TenantContext } from "./db";

export const DEV_COOKIE = "logbog_dev_member";

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return `lb_${randomBytes(24).toString("base64url")}`;
}

export async function issueToken(driver: Driver, tenantId: string, personId: string, label: string): Promise<string> {
  const token = newToken();
  await asSystem(driver, (sql) =>
    sql.query("insert into logbog.api_tokens (tenant_id, person_id, token_sha256, label) values ($1, $2, $3, $4)", [
      tenantId,
      personId,
      hashToken(token),
      label,
    ]),
  );
  return token;
}

export async function contextFromToken(driver: Driver, token: string): Promise<TenantContext | null> {
  const [row] = await asSystem(driver, (sql) =>
    sql.query<TenantContext>(
      `select t.tenant_id as "tenantId", t.person_id as "personId", m.role
         from logbog.api_tokens t
         join logbog.members m on m.tenant_id = t.tenant_id and m.person_id = t.person_id
        where t.token_sha256 = $1 and t.revoked_at is null`,
      [hashToken(token)],
    ),
  );
  return row ?? null;
}

export function bearerToken(header: string | null): string | null {
  const m = header?.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

export function devLoginEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LOGBOG_DEV_LOGIN === "1" && env.VERCEL_ENV !== "production";
}

/** Cookie value is "<tenantId>:<personId>"; it counts only if that membership exists. */
export async function contextFromDevCookie(driver: Driver, value: string | undefined): Promise<TenantContext | null> {
  if (!value || !devLoginEnabled()) return null;
  const [tenantId, personId] = value.split(":");
  if (!tenantId || !personId) return null;
  const [row] = await asSystem(driver, (sql) =>
    sql.query<TenantContext>(
      `select tenant_id as "tenantId", person_id as "personId", role
         from logbog.members where tenant_id::text = $1 and person_id::text = $2`,
      [tenantId, personId],
    ),
  );
  return row ?? null;
}

export interface DevLoginChoice {
  tenantId: string;
  tenantName: string;
  personId: string;
  displayName: string;
  email: string;
  role: string;
}

export async function devLoginChoices(driver: Driver): Promise<DevLoginChoice[]> {
  if (!devLoginEnabled()) return [];
  return asSystem(driver, (sql) =>
    sql.query<DevLoginChoice>(
      `select t.id as "tenantId", t.name as "tenantName", p.id as "personId",
              p.display_name as "displayName", p.email, m.role
         from logbog.members m
         join logbog.tenants t on t.id = m.tenant_id
         join logbog.people p on p.id = m.person_id
        order by t.name, p.display_name`,
    ),
  );
}
