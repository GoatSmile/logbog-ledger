/**
 * The alerts for one tenant and moment, computed once per request: the
 * layout's nav badge and the Alerts page share the result instead of each
 * running the whole alert engine.
 */
import { cache } from "react";

import { alertsFor, type Alert } from "./alerts";
import { asTenant, getDriver, type TenantContext } from "./db";

const forKey = cache(
  async (tenantId: string, personId: string, role: TenantContext["role"], nowIso: string): Promise<Alert[]> =>
    asTenant(await getDriver(), { tenantId, personId, role }, (sql) => alertsFor(sql, new Date(nowIso))),
);

export function requestAlerts(ctx: TenantContext, now: Date): Promise<Alert[]> {
  return forKey(ctx.tenantId, ctx.personId, ctx.role, now.toISOString());
}
