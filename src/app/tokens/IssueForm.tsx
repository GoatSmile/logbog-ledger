"use client";

import { useActionState } from "react";

import { issue, type IssueState } from "./actions";

export function IssueForm({ origin }: { origin: string }) {
  const [state, action, pending] = useActionState<IssueState, FormData>(issue, {});
  return (
    <div className="space-y-4">
      <form action={action} className="flex flex-wrap items-end gap-3">
        <label className="block grow">
          <span className="text-sm font-medium">Label</span>
          <input
            name="label"
            required
            maxLength={100}
            placeholder="e.g. MacBook Claude Code"
            className="mt-1 block w-full rounded border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-base focus:border-[var(--accent)] focus:outline-none"
          />
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-60 dark:text-black"
        >
          {pending ? "Issuing…" : "Issue token"}
        </button>
      </form>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.token && (
        <div role="status" className="space-y-2 rounded border border-[var(--accent)] p-4 text-sm">
          <p className="font-medium">Token for “{state.label}”. Copy it now: it is not shown again.</p>
          <code data-testid="new-token" className="block break-all rounded bg-[var(--bg)] p-2">
            {state.token}
          </code>
          <p className="text-[var(--muted)]">Add Logbog to Claude Code:</p>
          <code className="block break-all rounded bg-[var(--bg)] p-2">
            claude mcp add --transport http logbog {origin}/api/mcp --header &quot;Authorization: Bearer {state.token}&quot;
          </code>
        </div>
      )}
    </div>
  );
}
