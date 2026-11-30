"use client";

import { useActionState } from "react";

import { saveBudgetAction, type BudgetState } from "./actions";

const input =
  "mt-1 block w-full rounded border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-base focus:border-[var(--accent)] focus:outline-none";

/** Sets a monthly limit; saving the same scope again replaces its limit. */
export function BudgetForm({
  targets,
  currency,
}: {
  targets: { costCenters: string[]; useCases: { id: string; title: string }[]; tools: { id: string; name: string }[] };
  currency: string;
}) {
  const [state, action, pending] = useActionState<BudgetState, FormData>(saveBudgetAction, {});
  const e = state.errors ?? {};
  const v = state.values ?? {};
  return (
    <form action={action} className="grid max-w-3xl gap-4 sm:grid-cols-[2fr_1fr_6rem_6rem_auto] sm:items-end">
      {state.formError && <p className="text-sm text-red-600 sm:col-span-5">{state.formError}</p>}
      {state.saved && <p className="text-sm sm:col-span-5" role="status">{state.saved}</p>}
      <label className="block">
        <span className="text-sm font-medium">Covers</span>
        <select name="covers" defaultValue={v.covers ?? "tenant:"} className={input}>
          <option value="tenant:">The whole company</option>
          {targets.costCenters.length > 0 && (
            <optgroup label="Who pays">
              {targets.costCenters.map((c) => (
                <option key={c} value={`cost_center:${c}`}>
                  {c}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Use cases">
            {targets.useCases.map((u) => (
              <option key={u.id} value={`use_case:${u.id}`}>
                {u.title}
              </option>
            ))}
          </optgroup>
          <optgroup label="Services">
            {targets.tools.map((t) => (
              <option key={t.id} value={`tool:${t.id}`}>
                {t.name}
              </option>
            ))}
          </optgroup>
        </select>
        {e.covers && <span className="mt-1 block text-sm text-red-600">{e.covers}</span>}
      </label>
      <label className="block">
        <span className="text-sm font-medium">Monthly limit</span>
        <input name="amount" inputMode="decimal" required defaultValue={v.amount} className={input} />
        {e.amount && <span className="mt-1 block text-sm text-red-600">{e.amount}</span>}
      </label>
      <label className="block">
        <span className="text-sm font-medium">Currency</span>
        <input name="currency" required maxLength={3} defaultValue={v.currency ?? currency} className={`${input} uppercase`} />
        {e.currency && <span className="mt-1 block text-sm text-red-600">{e.currency}</span>}
      </label>
      <label className="block">
        <span className="text-sm font-medium">Warn at %</span>
        <input name="warnAtPct" inputMode="numeric" defaultValue={v.warnAtPct ?? "80"} className={input} />
        {e.warnAtPct && <span className="mt-1 block text-sm text-red-600">{e.warnAtPct}</span>}
      </label>
      <button disabled={pending} className="rounded border border-[var(--accent)] px-4 py-2 text-[var(--accent)] disabled:opacity-50">
        {pending ? "Saving…" : "Save budget"}
      </button>
    </form>
  );
}
