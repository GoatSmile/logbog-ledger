"use client";

import { useActionState } from "react";

import { measure, type MeasureState } from "./actions";

const input =
  "mt-1 block w-full rounded border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-base focus:border-[var(--accent)] focus:outline-none";

export function MeasureForm({ useCaseId, defaultMonth }: { useCaseId: string; defaultMonth: string }) {
  const [state, action, pending] = useActionState<MeasureState, FormData>(measure, {});
  const v = state.values ?? {};
  return (
    <form action={action} className="grid gap-3 rounded border border-[var(--line)] bg-[var(--card)] p-4 sm:grid-cols-2">
      <input type="hidden" name="useCaseId" value={useCaseId} />
      <label className="block">
        <span className="text-sm font-medium">Month</span>
        <input name="month" type="month" required defaultValue={v.month ?? defaultMonth} className={input} />
      </label>
      <label className="block">
        <span className="text-sm font-medium">Hours saved</span>
        <input name="hoursSaved" type="number" min={0} step="0.5" inputMode="decimal" defaultValue={v.hoursSaved} className={input} />
      </label>
      <label className="block sm:col-span-2">
        <span className="text-sm font-medium">How it was measured</span>
        <input name="method" required maxLength={2000} defaultValue={v.method} placeholder="e.g. time sheets from 6 reps, before vs after" className={input} />
      </label>
      <label className="block sm:col-span-2">
        <span className="text-sm font-medium">Other benefit (optional)</span>
        <input name="otherBenefit" maxLength={2000} defaultValue={v.otherBenefit} placeholder="e.g. 12 fewer missed follow-ups" className={input} />
      </label>
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-60 dark:text-black"
        >
          {pending ? "Saving…" : "Record measurement"}
        </button>
        {state.saved && <span role="status" className="text-sm">Saved. A month recorded again replaces the earlier figure.</span>}
        {state.error && <span role="alert" className="text-sm text-red-600">{state.error}</span>}
      </div>
    </form>
  );
}
