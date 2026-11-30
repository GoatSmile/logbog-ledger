import { headers } from "next/headers";

import { asTenant, getDriver } from "@/lib/db";
import { requireContext } from "@/lib/session";
import { listTokens } from "@/lib/tokens";

import { revoke } from "./actions";
import { IssueForm } from "./IssueForm";

export const dynamic = "force-dynamic";

const th = "px-3 py-2 text-left font-medium text-[var(--muted)]";
const td = "px-3 py-2 align-top";

export default async function TokensPage() {
  const ctx = await requireContext();
  const tokens = await asTenant(await getDriver(), ctx, (sql) => listTokens(sql, ctx));
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("host")}`;
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">MCP tokens</h1>
        <p className="text-sm text-[var(--muted)]">
          A token lets Claude Code, Claude or Copilot read this ledger and register agents as you.
          {ctx.role === "owner" ? " As owner you see every member's tokens." : ""}
        </p>
      </div>
      <IssueForm origin={origin} />
      <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
        <table className="w-full text-sm">
          <thead className="border-b border-[var(--line)]">
            <tr>
              <th className={th}>Label</th>
              <th className={th}>Holder</th>
              <th className={th}>Issued (UTC)</th>
              <th className={th}>Status</th>
              <th className={th}></th>
            </tr>
          </thead>
          <tbody>
            {tokens.length === 0 && (
              <tr>
                <td className={td} colSpan={5}>
                  No tokens yet.
                </td>
              </tr>
            )}
            {tokens.map((t) => (
              <tr key={t.id} className="border-b border-[var(--line)] last:border-0">
                <td className={`${td} font-medium`}>{t.label}</td>
                <td className={td}>{t.holderIsMe ? "You" : t.holder}</td>
                <td className={`${td} tabular-nums`}>{t.createdAt}</td>
                <td className={td}>{t.revokedAt ? `Revoked ${t.revokedAt}` : "Active"}</td>
                <td className={`${td} text-right`}>
                  {!t.revokedAt && (
                    <form action={revoke}>
                      <button name="id" value={t.id} className="text-sm text-red-600 hover:underline">
                        Revoke
                      </button>
                    </form>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
