import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { contextFromToken } from "./auth";
import { asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { seedDemo } from "./seed";
import { issueOwnToken, listTokens, revokeToken } from "./tokens";

let driver: Driver;
let owner: TenantContext;
let viewer: TenantContext;
let workshop: TenantContext;

beforeAll(async () => {
  driver = await openMemoryDriver();
  const s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  owner = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  viewer = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
  workshop = { tenantId: s.workshopId, personId: s.workshopOwnerId, role: "owner" };
});

afterAll(() => driver.close());

describe("token management", () => {
  it("issues a working token that its holder can list but never read back", async () => {
    const token = await asTenant(driver, viewer, (sql) => issueOwnToken(sql, viewer, "viewer laptop"));
    expect(await contextFromToken(driver, token)).toEqual(viewer);
    const mine = await asTenant(driver, viewer, (sql) => listTokens(sql, viewer));
    expect(mine).toEqual([expect.objectContaining({ label: "viewer laptop", holderIsMe: true, revokedAt: null })]);
    await expect(
      asTenant(driver, viewer, (sql) => sql.query("select token_sha256 from logbog.api_tokens")),
    ).rejects.toThrow(/permission denied/);
  });

  it("lets an owner see and revoke everyone's tokens in the tenant, and nobody else's", async () => {
    await asTenant(driver, workshop, (sql) => issueOwnToken(sql, workshop, "workshop ci"));
    const all = await asTenant(driver, owner, (sql) => listTokens(sql, owner));
    expect(all.map((t) => t.label)).toEqual(["viewer laptop"]);
    expect(await asTenant(driver, owner, (sql) => revokeToken(sql, all[0].id))).toBe(true);
    expect(await asTenant(driver, owner, (sql) => revokeToken(sql, all[0].id))).toBe(false);
  });

  it("does not let a non-owner revoke someone else's token", async () => {
    const ownerToken = await asTenant(driver, owner, (sql) => issueOwnToken(sql, owner, "owner cli"));
    const [row] = (await asTenant(driver, owner, (sql) => listTokens(sql, owner))).filter((t) => t.label === "owner cli");
    expect(await asTenant(driver, viewer, (sql) => revokeToken(sql, row.id))).toBe(false);
    expect(await contextFromToken(driver, ownerToken)).toEqual(owner);
  });

  it("refuses an empty label and an issue on someone else's behalf", async () => {
    await expect(asTenant(driver, owner, (sql) => issueOwnToken(sql, owner, "  "))).rejects.toThrow(/label/);
    await expect(
      asTenant(driver, viewer, (sql) => issueOwnToken(sql, { ...viewer, personId: owner.personId }, "spoof")),
    ).rejects.toThrow(/row-level security/);
  });
});
