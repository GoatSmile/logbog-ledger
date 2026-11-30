"use client";

import { useActionState } from "react";

import type { GateView } from "@/lib/gates";
import { STAGE_LABELS } from "@/lib/schemas";

import { decide, type GateState } from "./actions";

const input =
  "mt-1 block w-full rounded border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-base focus:border-[var(--accent)] focus:outline-none";

export function GateForm({ useCaseId, gate, canDecide }: { useCaseId: string; gate: GateView; canDecide: boolean }) {
  const [state, action, pending] = useActionState<GateState, FormData>(decide, {});
  const blocked = gate.checks.some((c) => !c.ok);
  return (
    <form action={action} className="space-y-4 rounded border border-[var(--line)] bg-[var(--card)] p-4">
      <input type="hidden" name="useCaseId" value={useCaseId} />
      <input type="hidden" name="to" value={gate.to} />
      <h3 className="font-medium">
        {STAGE_LABELS[gate.from]} → {STAGE_LABELS[gate.to]}
      </h3>
      {gate.checks.length > 0 && (
        <ul className="space-y-1 text-sm">
          {gate.checks.map((c) => (
            <li key={c.id} className="flex gap-2">
              <span aria-hidden className={c.ok ? "text-green-600" : "text-red-600"}>
                {c.ok ? "✓" : "✗"}
              </span>
              <span>
                <span className="sr-only">{c.ok ? "Met: " : "Not met: "}</span>
                {c.label} <span className="text-[var(--muted)]">({c.detail})</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {!canDecide && gate.attestations.length > 0 && (
        <div className="text-sm">
          <p className="text-[var(--muted)]">To decide, an owner records:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {gate.attestations.map((a) => (
              <li key={a.id}>
                {a.label}
                {a.required ? "" : " (optional)"} <span className="text-[var(--muted)]">({a.hint})</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {canDecide && (
        <>
          {gate.attestations.map((a) => (
            <label key={a.id} className="block">
              <span className="text-sm font-medium">
                {a.label}
                {a.required ? "" : " (optional)"}
              </span>
              <input
                name={`att_${a.id}`}
                defaultValue={state.values?.[`att_${a.id}`] ?? ""}
                placeholder={a.hint}
                maxLength={2000}
                className={input}
              />
            </label>
          ))}
          <label className="block">
            <span className="text-sm font-medium">Note</span>
            <span className="block text-xs text-[var(--muted)]">Required to reject</span>
            <input name="note" defaultValue={state.values?.note ?? ""} maxLength={2000} className={input} />
          </label>
          {state.error && (
            <p role="alert" className="text-sm text-red-600">
              {state.error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              name="decision"
              value="approved"
              disabled={pending || blocked}
              title={blocked ? "Every check must be met first" : undefined}
              className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:text-black"
            >
              Approve
            </button>
            <button
              name="decision"
              value="rejected"
              disabled={pending}
              className="rounded border border-[var(--line)] px-4 py-2 text-sm hover:border-red-600"
            >
              Reject
            </button>
          </div>
        </>
      )}
    </form>
  );
}
