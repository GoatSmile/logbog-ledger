"use server";

import { revalidatePath } from "next/cache";

import { asTenant, getDriver } from "@/lib/db";
import { decideGate } from "@/lib/gates";
import { recordMeasurement } from "@/lib/ledger";
import { measurementSchema, STAGES, type Stage } from "@/lib/schemas";
import { requireContext } from "@/lib/session";

export interface GateState {
  error?: string;
  /** What was submitted, so a failed decision does not wipe the form. */
  values?: Record<string, string>;
}

export async function decide(_prev: GateState, formData: FormData): Promise<GateState> {
  const ctx = await requireContext();
  const useCaseId = String(formData.get("useCaseId") ?? "");
  const to = String(formData.get("to") ?? "") as Stage;
  const decision = formData.get("decision") === "rejected" ? "rejected" : "approved";
  if (!STAGES.includes(to)) return { error: "Unknown stage" };
  const attestations: Record<string, string> = {};
  for (const [k, v] of formData.entries()) if (k.startsWith("att_")) attestations[k.slice(4)] = String(v);
  try {
    await asTenant(await getDriver(), ctx, (sql) =>
      decideGate(sql, ctx, { useCaseId, to, decision, attestations, note: String(formData.get("note") ?? "") }),
    );
  } catch (e) {
    const values = Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)]));
    return { error: e instanceof Error ? e.message : String(e), values };
  }
  revalidatePath(`/use-cases/${useCaseId}`);
  return {};
}

export interface MeasureState {
  error?: string;
  saved?: boolean;
  values?: Record<string, string>;
}

export async function measure(_prev: MeasureState, formData: FormData): Promise<MeasureState> {
  const ctx = await requireContext();
  const values = Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)]));
  const parsed = measurementSchema.safeParse(values);
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join("; "), values };
  try {
    await asTenant(await getDriver(), ctx, (sql) => recordMeasurement(sql, ctx, parsed.data));
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), values };
  }
  revalidatePath(`/use-cases/${parsed.data.useCaseId}`);
  return { saved: true };
}
