/**
 * The signed-in member for a page or server action, or a redirect to sign-in.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { contextFromDevCookie, DEV_COOKIE, devLoginEnabled } from "./auth";
import { getDriver, type TenantContext } from "./db";
import { contextFromDemoCookie, DEMO_COOKIE, demoEnabled } from "./demo";

export async function currentContext(): Promise<TenantContext | null> {
  if (demoEnabled()) return contextFromDemoCookie(await getDriver(), (await cookies()).get(DEMO_COOKIE)?.value);
  const value = (await cookies()).get(DEV_COOKIE)?.value;
  if (!value) return null;
  return contextFromDevCookie(await getDriver(), value);
}

export async function requireContext(): Promise<TenantContext> {
  const ctx = await currentContext();
  if (!ctx) redirect(demoEnabled() ? "/demo" : devLoginEnabled() ? "/dev-login" : "/login");
  return ctx;
}
