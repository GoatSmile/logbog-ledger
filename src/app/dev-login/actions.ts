"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { contextFromDevCookie, DEV_COOKIE, devLoginEnabled } from "@/lib/auth";
import { getDriver } from "@/lib/db";

export async function signInAs(formData: FormData): Promise<void> {
  if (!devLoginEnabled()) redirect("/login");
  const value = String(formData.get("member") ?? "");
  const ctx = await contextFromDevCookie(await getDriver(), value);
  if (!ctx) redirect("/dev-login");
  (await cookies()).set(DEV_COOKIE, value, { httpOnly: true, sameSite: "lax", path: "/" });
  redirect("/inventory");
}
