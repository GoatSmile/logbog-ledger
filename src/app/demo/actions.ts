"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { getDriver } from "@/lib/db";
import { contextFromDemoCookie, DEMO_COOKIE, demoEnabled } from "@/lib/demo";
import { demoProfile } from "@/lib/demo-profile";

export async function openTenant(formData: FormData): Promise<void> {
  if (!demoEnabled()) redirect("/login");
  const tenant = String(formData.get("tenant") ?? "");
  if (!(await contextFromDemoCookie(await getDriver(), tenant))) redirect("/demo");
  (await cookies()).set(DEMO_COOKIE, tenant, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  // The illustrative company opens on its overview; a real tenant on where its figures come from.
  redirect(tenant === demoProfile().tenant ? "/overview" : "/sources");
}
