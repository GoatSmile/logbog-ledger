"use server";

import { revalidatePath } from "next/cache";

import { asTenant, getDriver } from "@/lib/db";
import { budgetSchema, deleteBudget, saveBudget } from "@/lib/editing";
import { ForbiddenError } from "@/lib/ledger";
import { requireContext } from "@/lib/session";

export interface BudgetState {
  errors?: Record<string, string>;
  formError?: string;
  saved?: string;
  values?: Record<string, string>;
}

export async function saveBudgetAction(_prev: BudgetState, formData: FormData): Promise<BudgetState> {
  const ctx = await requireContext();
  const values = Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)]));
  // The form's one "covers" select carries scope and reference together: "cost_center:R&D".
  const [scope, ...ref] = (values.covers ?? "").split(":");
  const parsed = budgetSchema.safeParse({ ...values, scope, scopeRef: ref.join(":") });
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[issue.path[0] === "scope" || issue.path[0] === "scopeRef" ? "covers" : String(issue.path[0])] ??= issue.message;
    return { errors, values };
  }
  try {
    await asTenant(await getDriver(), ctx, (sql) => saveBudget(sql, ctx, parsed.data));
  } catch (e) {
    if (e instanceof ForbiddenError) return { formError: e.message, values };
    throw e;
  }
  revalidatePath("/alerts");
  return { saved: "Budget saved." };
}

export async function deleteBudgetAction(formData: FormData): Promise<void> {
  const ctx = await requireContext();
  await asTenant(await getDriver(), ctx, (sql) => deleteBudget(sql, ctx, String(formData.get("id") ?? "")));
  revalidatePath("/alerts");
}
