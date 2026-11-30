"use client";

import { useActionState } from "react";

import { KIND_LABELS, KINDS } from "@/lib/spend";

import { addInvoice, type InvoiceState } from "./actions";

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

/** One invoice amount for a service with no billing API (a subscription, a seat plan). */
export function InvoiceForm({
  services,
  costCenters,
  useCases,
  month,
  currency,
}: {
  services: string[];
  costCenters: string[];
  useCases: { id: string; title: string }[];
  month: string;
  currency: string;
}) {
  const [state, action, pending] = useActionState<InvoiceState, FormData>(addInvoice, {});
  const e = state.errors ?? {};
  const v = state.values ?? {};
  return (
    <form action={action} className="grid max-w-3xl gap-4 sm:grid-cols-2">
      {state.formError && <p className="text-sm text-red-600 sm:col-span-2">{state.formError}</p>}
      {state.saved && <p className="text-sm sm:col-span-2" role="status">{state.saved}</p>}
      <Field label="Service" hint="Pick one already billed, or type a new name" error={e.service}>
        <input name="service" list="invoice-services" required defaultValue={v.service} className={input} />
        <datalist id="invoice-services">
          {services.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </Field>
      <Field label="Category" hint="Used only when the service is new" error={e.kind}>
        <select name="kind" defaultValue={v.kind ?? "assistant"} className={input}>
          {KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Month billed" error={e.month}>
        <input name="month" type="month" required defaultValue={v.month ?? month.slice(0, 7)} className={input} />
      </Field>
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <Field label="Amount" hint="As on the invoice; a credit is negative" error={e.amount}>
          <input name="amount" inputMode="decimal" required defaultValue={v.amount} className={input} />
        </Field>
        <Field label="Currency" error={e.currency}>
          <input name="currency" required maxLength={3} defaultValue={v.currency ?? currency} className={`${input} uppercase`} />
        </Field>
      </div>
      <Field label="What it is" hint="e.g. Team plan, 5 seats" error={e.label}>
        <input name="label" defaultValue={v.label} className={input} />
      </Field>
      <Field label="Who pays" hint="A department, a client, a household" error={e.costCenter}>
        <input name="costCenter" list="invoice-cost-centers" defaultValue={v.costCenter} className={input} />
        <datalist id="invoice-cost-centers">
          {costCenters.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </Field>
      <Field label="Pays for (optional)" error={e.useCaseId}>
        <select name="useCaseId" defaultValue={v.useCaseId ?? ""} className={input}>
          <option value="">No use case yet</option>
          {useCases.map((u) => (
            <option key={u.id} value={u.id}>
              {u.title}
            </option>
          ))}
        </select>
      </Field>
      <div className="flex items-end sm:col-span-2">
        <button disabled={pending} className="rounded border border-[var(--accent)] px-4 py-2 text-[var(--accent)] disabled:opacity-50">
          {pending ? "Adding…" : "Add invoice amount"}
        </button>
      </div>
    </form>
  );
}
