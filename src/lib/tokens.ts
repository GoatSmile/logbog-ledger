/**
 * MCP tokens as a member manages them, through RLS (migration 02): issue your
 * own, list and revoke your own; a tenant owner lists and revokes everyone's.
 * The plain token is returned once at issue and never stored.
 */
import { hashToken, newToken } from "./auth";
import type { Sql, TenantContext } from "./db";

export interface TokenRow {
  id: string;
  label: string;
  holder: string;
  holderIsMe: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export async function listTokens(sql: Sql, ctx: TenantContext): Promise<TokenRow[]> {
  const rows = await sql.query<Omit<TokenRow, "holderIsMe"> & { personId: string }>(
    `select t.id, t.label, p.display_name as holder, t.person_id as "personId",
            to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as "createdAt",
            to_char(t.revoked_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as "revokedAt"
       from logbog.api_tokens t join logbog.people p on p.id = t.person_id
      order by t.revoked_at is not null, t.created_at desc`,
  );
  return rows.map(({ personId, ...r }) => ({ ...r, holderIsMe: personId === ctx.personId }));
}

export async function issueOwnToken(sql: Sql, ctx: TenantContext, label: string): Promise<string> {
  const clean = label.trim().slice(0, 100);
  if (!clean) throw new Error("Give the token a label, e.g. the machine or tool it is for");
  const token = newToken();
  await sql.query("insert into logbog.api_tokens (tenant_id, person_id, token_sha256, label) values ($1, $2, $3, $4)", [
    ctx.tenantId,
    ctx.personId,
    hashToken(token),
    clean,
  ]);
  return token;
}

/** True if a live token was revoked; false if it was not visible or already revoked. */
export async function revokeToken(sql: Sql, id: string): Promise<boolean> {
  const rows = await sql.query(
    "update logbog.api_tokens set revoked_at = now() where id = $1 and revoked_at is null returning id",
    [id],
  );
  return rows.length === 1;
}
