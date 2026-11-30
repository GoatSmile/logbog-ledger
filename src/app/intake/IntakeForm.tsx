"use client";

import { useActionState } from "react";

import type { Member } from "@/lib/ledger";
import { DATA_CLASS_LABELS, DATA_CLASSES } from "@/lib/schemas";

import { submitIntake, type IntakeState } from "./actions";

const input =
  "mt-1 block w-full rounded border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-base focus:border-[var(--accent)] focus:outline-none";

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-medium">{label}</span>
      {hint && <span className="block text-xs text-[var(--muted)]">{hint}</span>}
      {children}
      {error && <span className="mt-1 block text-sm text-red-600">{error}</span>}
    </label>
  );
}

export function IntakeForm({ members, defaultOwner }: { members: Member[]; defaultOwner: string }) {
  const [state, action, pending] = useActionState<IntakeState, FormData>(submitIntake, {});
  const e = state.errors ?? {};
  const v = state.values?.fields ?? {};
  return (
    <form action={action} className="max-w-2xl space-y-5">
      {state.formError && <p className="text-sm text-red-600">{state.formError}</p>}
      <Field label="Title" error={e.title}>
        <input
          name="title"
          defaultValue={v.title}
          required
          maxLength={200}
          className={input}
          placeholder="e.g. Invoice matching for AP"
        />
      </Field>
      <Field label="Process" hint="What happens today, in a sentence or two" error={e.process}>
        <textarea name="process" defaultValue={v.process} rows={3} maxLength={2000} className={input} />
      </Field>
      <Field label="Owner" error={e.ownerPersonId}>
        <select name="ownerPersonId" defaultValue={v.ownerPersonId ?? defaultOwner} className={input}>
          {members.map((m) => (
            <option key={m.personId} value={m.personId}>
              {m.displayName} ({m.email})
            </option>
          ))}
        </select>
      </Field>
      <Field label="Systems touched" hint="Comma-separated, e.g. Business Central, SharePoint" error={e.systemsTouched}>
        <input name="systemsTouched" defaultValue={v.systemsTouched} className={input} />
      </Field>
      <fieldset>
        <legend className="text-sm font-medium">Data classes</legend>
        <div className="mt-1 grid gap-1 sm:grid-cols-2">
          {DATA_CLASSES.map((c) => (
            <label key={c} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="dataClasses"
                value={c}
                defaultChecked={state.values?.dataClasses.includes(c)}
              />{" "}
              {DATA_CLASS_LABELS[c]}
            </label>
          ))}
        </div>
        {e.dataClasses && <span className="mt-1 block text-sm text-red-600">{e.dataClasses}</span>}
      </fieldset>
      <Field label="Hours saved per month (claimed)" hint="The number this use case will be measured against" error={e.claimedHoursPerMonth}>
        <input
          name="claimedHoursPerMonth"
          defaultValue={v.claimedHoursPerMonth}
          type="number"
          min={0}
          step="0.5"
          inputMode="decimal"
          className={input}
        />
      </Field>
      <Field label="Other benefit claimed" hint="Errors avoided, faster response, anything else" error={e.claimedBenefitNote}>
        <textarea name="claimedBenefitNote" defaultValue={v.claimedBenefitNote} rows={2} maxLength={2000} className={input} />
      </Field>
      <button
        type="submit"
        disabled={pending}
        className="rounded bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-60 dark:text-black"
      >
        {pending ? "Saving…" : "Add to intake"}
      </button>
    </form>
  );
}
