"use server";

import { revalidatePath } from "next/cache";

import { asTenant, getDriver } from "@/lib/db";
import { addInvoiceLine, invoiceSchema, setCostCenter } from "@/lib/editing";
import { ForbiddenError, mapBillingKey, parseMappingTarget } from "@/lib/ledger";
import { requireContext } from "@/lib/session";

function refresh(): void {
  for (const p of ["/billing", "/inventory", "/spend", "/alerts", "/sources", "/map"]) revalidatePath(p);
}

export async function mapKey(formData: FormData): Promise<void> {
  const ctx = await requireContext();
  const keyId = String(formData.get("keyId") ?? "");
  const target = parseMappingTarget(String(formData.get("target") ?? ""));
  await asTenant(await getDriver(), ctx, (sql) => mapBillingKey(sql, ctx, keyId, target));
  refresh();
}

export async function saveCostCenter(formData: FormData): Promise<void> {
  const ctx = await requireContext();
  const keyId = String(formData.get("keyId") ?? "");
  await asTenant(await getDriver(), ctx, (sql) => setCostCenter(sql, ctx, keyId, String(formData.get("costCenter") ?? "")));
  refresh();
}

export interface InvoiceState {
  errors?: Record<string, string>;
  formError?: string;
  saved?: string;
  /** What was submitted, so an error does not wipe the form. */
  values?: Record<string, string>;
}

export async function addInvoice(_prev: InvoiceState, formData: FormData): Promise<InvoiceState> {
  const ctx = await requireContext();
  const values = Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)]));
  const parsed = invoiceSchema.safeParse(values);
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    return { errors, values };
  }
  try {
    await asTenant(await getDriver(), ctx, (sql) => addInvoiceLine(sql, ctx, parsed.data));
  } catch (e) {
    if (e instanceof ForbiddenError) return { formError: e.message, values };
    throw e;
  }
  refresh();
  const d = parsed.data;
  return { saved: `Added ${d.currency} ${d.amount.toFixed(2)} for ${d.service}, ${d.month.slice(0, 7)}.` };
}
