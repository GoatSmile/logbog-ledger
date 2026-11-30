"use server";

import { revalidatePath } from "next/cache";

import { asTenant, getDriver } from "@/lib/db";
import { requireContext } from "@/lib/session";
import { issueOwnToken, revokeToken } from "@/lib/tokens";

export interface IssueState {
  token?: string;
  label?: string;
  error?: string;
}

export async function issue(_prev: IssueState, formData: FormData): Promise<IssueState> {
  const ctx = await requireContext();
  const label = String(formData.get("label") ?? "");
  try {
    const token = await asTenant(await getDriver(), ctx, (sql) => issueOwnToken(sql, ctx, label));
    revalidatePath("/tokens");
    return { token, label: label.trim() };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export async function revoke(formData: FormData): Promise<void> {
  const ctx = await requireContext();
  await asTenant(await getDriver(), ctx, (sql) => revokeToken(sql, String(formData.get("id") ?? "")));
  revalidatePath("/tokens");
}
