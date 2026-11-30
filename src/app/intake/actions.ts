"use server";

import { redirect } from "next/navigation";

import { asTenant, getDriver } from "@/lib/db";
import { createUseCase, ForbiddenError } from "@/lib/ledger";
import { intakeSchema } from "@/lib/schemas";
import { requireContext } from "@/lib/session";

export interface IntakeState {
  errors?: Record<string, string>;
  formError?: string;
  /** What was submitted, so an error does not wipe the form. */
  values?: { fields: Record<string, string>; dataClasses: string[] };
}

export async function submitIntake(_prev: IntakeState, formData: FormData): Promise<IntakeState> {
  const ctx = await requireContext();
  const values = {
    fields: Object.fromEntries([...formData.entries()].filter(([k]) => k !== "dataClasses").map(([k, v]) => [k, String(v)])),
    dataClasses: formData.getAll("dataClasses").map(String),
  };
  const parsed = intakeSchema.safeParse({
    title: formData.get("title"),
    process: formData.get("process") ?? "",
    ownerPersonId: formData.get("ownerPersonId"),
    systemsTouched: formData.get("systemsTouched") ?? "",
    dataClasses: formData.getAll("dataClasses"),
    claimedHoursPerMonth: formData.get("claimedHoursPerMonth") || undefined,
    claimedBenefitNote: formData.get("claimedBenefitNote") ?? "",
  });
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    return { errors, values };
  }
  let id: string;
  try {
    id = await asTenant(await getDriver(), ctx, (sql) => createUseCase(sql, ctx, parsed.data));
  } catch (e) {
    if (e instanceof ForbiddenError) return { formError: e.message, values };
    throw e;
  }
  redirect(`/inventory?created=${id}`);
}
