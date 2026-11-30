import { redirect } from "next/navigation";

import { devLoginChoices, devLoginEnabled } from "@/lib/auth";
import { getDriver } from "@/lib/db";

import { signInAs } from "./actions";

export const dynamic = "force-dynamic";

export default async function DevLoginPage() {
  if (!devLoginEnabled()) redirect("/login");
  const choices = await devLoginChoices(await getDriver());
  return (
    <div className="max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold">Dev sign-in</h1>
      <p className="text-sm text-[var(--muted)]">Laptop only. Pick a seeded member to act as.</p>
      {choices.length === 0 && (
        <p>
          No members yet. Stop the dev server, run <code>npm run seed</code>, start it again.
        </p>
      )}
      <form action={signInAs} className="space-y-2">
        {choices.map((c) => (
          <button
            key={`${c.tenantId}:${c.personId}`}
            name="member"
            value={`${c.tenantId}:${c.personId}`}
            className="block w-full rounded border border-[var(--line)] bg-[var(--card)] px-4 py-3 text-left hover:border-[var(--accent)]"
          >
            <span className="font-medium">{c.displayName}</span>{" "}
            <span className="text-sm text-[var(--muted)]">
              {c.email} · {c.role} · {c.tenantName}
            </span>
          </button>
        ))}
      </form>
    </div>
  );
}
