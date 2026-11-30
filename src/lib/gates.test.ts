import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { asSystem, asTenant, openMemoryDriver, type Driver, type TenantContext } from "./db";
import { decideGate, gatesFor, listDecisions } from "./gates";
import { ForbiddenError, getUseCase, recordEvaluation } from "./ledger";
import { seedDemo, type SeedResult } from "./seed";

let driver: Driver;
let s: SeedResult;
let owner: TenantContext;
let viewer: TenantContext;
let owner2: TenantContext;

const CP = { hitl: "Rep confirms every drafted message", dpia: "DPIA-2026-014", rollback: "Owner disables the API key" };

beforeAll(async () => {
  driver = await openMemoryDriver();
  s = (await seedDemo(driver, new Date("2026-10-30T12:00:00Z")))!;
  owner = { tenantId: s.valentId, personId: s.valentOwnerId, role: "owner" };
  viewer = { tenantId: s.valentId, personId: s.valentViewerId, role: "viewer" };
});
afterAll(() => driver.close());

const stage = async () => (await asTenant(driver, owner, (sql) => getUseCase(sql, s.munrUseCaseId)))!.stage;

describe("gates", () => {
  it("offers the next stage and retirement, with failing checks shown", async () => {
    const gates = await asTenant(driver, owner, (sql) => gatesFor(sql, s.munrUseCaseId));
    expect(gates.map((g) => g.to)).toEqual(["controlled_production", "retired"]);
    const cp = gates[0];
    expect(cp.checks.map((c) => [c.id, c.ok])).toEqual([
      ["agent", true],
      ["evaluation", false],
      ["cost", true],
    ]);
    // Personal data is declared, so the DPIA reference is required.
    expect(cp.attestations.find((a) => a.id === "dpia")?.required).toBe(true);
  });

  it("refuses approval while a check fails or an attestation is missing", async () => {
    const decide = (attestations: Record<string, string>) =>
      asTenant(driver, owner, (sql) =>
        decideGate(sql, owner, { useCaseId: s.munrUseCaseId, to: "controlled_production", decision: "approved", attestations, note: "" }),
      );
    await expect(decide(CP)).rejects.toThrow(/An evaluation recorded/);
    await asTenant(driver, owner, (sql) =>
      recordEvaluation(sql, owner, { agentName: "MUNR secretary", name: "promise extraction F1", score: 0.91, dataset: "calls-v3" }),
    );
    await expect(decide({ hitl: CP.hitl, rollback: CP.rollback })).rejects.toThrow(/DPIA reference/);
    expect(await stage()).toBe("pilot");
  });

  it("lets a sole owner approve their own use case, recording it as self-approved", async () => {
    await asTenant(driver, owner, (sql) =>
      decideGate(sql, owner, { useCaseId: s.munrUseCaseId, to: "controlled_production", decision: "approved", attestations: CP, note: "" }),
    );
    expect(await stage()).toBe("controlled_production");
    const [d] = await asTenant(driver, owner, (sql) => listDecisions(sql, s.munrUseCaseId));
    expect(d).toMatchObject({ from: "pilot", to: "controlled_production", decision: "approved", selfApproved: true });
    expect(d.attestations).toMatchObject({ dpia: "DPIA-2026-014" });
  });

  it("refuses viewers and transitions that skip a stage", async () => {
    await expect(
      asTenant(driver, viewer, (sql) =>
        decideGate(sql, viewer, { useCaseId: s.munrUseCaseId, to: "scale", decision: "approved", attestations: {}, note: "" }),
      ),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      asTenant(driver, owner, (sql) =>
        decideGate(sql, owner, { useCaseId: s.munrUseCaseId, to: "pilot", decision: "approved", attestations: {}, note: "" }),
      ),
    ).rejects.toThrow(/cannot go to pilot/);
  });

  it("needs another owner once there is one, and a note to reject", async () => {
    const [p] = await asSystem(driver, (sql) =>
      sql.query<{ id: string }>("insert into logbog.people (email, display_name) values ('owner2@valent.test', 'Second Owner') returning id"),
    );
    await asSystem(driver, (sql) =>
      sql.query("insert into logbog.members (tenant_id, person_id, role) values ($1, $2, 'owner')", [s.valentId, p.id]),
    );
    owner2 = { tenantId: s.valentId, personId: p.id, role: "owner" };
    await expect(
      asTenant(driver, owner, (sql) =>
        decideGate(sql, owner, { useCaseId: s.munrUseCaseId, to: "scale", decision: "rejected", attestations: {}, note: "x" }),
      ),
    ).rejects.toThrow(/Another owner/);
    await expect(
      asTenant(driver, owner2, (sql) =>
        decideGate(sql, owner2, { useCaseId: s.munrUseCaseId, to: "scale", decision: "rejected", attestations: {}, note: " " }),
      ),
    ).rejects.toThrow(/why/);
    await asTenant(driver, owner2, (sql) =>
      decideGate(sql, owner2, { useCaseId: s.munrUseCaseId, to: "scale", decision: "rejected", attestations: {}, note: "Not measured yet" }),
    );
    expect(await stage()).toBe("controlled_production");
  });

  it("opens scale after a month in controlled production with a measured benefit", async () => {
    const later = new Date("2026-12-15T12:00:00Z");
    const scale = (now: Date) =>
      asTenant(driver, owner2, (sql) =>
        decideGate(sql, owner2, {
          useCaseId: s.munrUseCaseId,
          to: "scale",
          decision: "approved",
          attestations: { capacity: "Field ops team" },
          note: "",
        }, now),
      );
    await expect(scale(later)).rejects.toThrow(/Benefit measured/);
    await asTenant(driver, owner, (sql) =>
      sql.query(
        `insert into logbog.value_measurements (tenant_id, use_case_id, month, hours_saved, method, recorded_by)
         values ($1, $2, '2026-11-01', 31, 'Time sheets, 6 reps', $3)`,
        [s.valentId, s.munrUseCaseId, s.valentOwnerId],
      ),
    );
    await expect(scale(new Date())).rejects.toThrow(/one month in controlled production/);
    await scale(later);
    expect(await stage()).toBe("scale");
  });

  it("retires from any stage with a reason", async () => {
    const gates = await asTenant(driver, owner2, (sql) => gatesFor(sql, s.munrUseCaseId));
    expect(gates.map((g) => g.to)).toEqual(["retired"]);
    await asTenant(driver, owner2, (sql) =>
      decideGate(sql, owner2, { useCaseId: s.munrUseCaseId, to: "retired", decision: "approved", attestations: { reason: "Replaced" }, note: "" }),
    );
    expect(await stage()).toBe("retired");
    expect(await asTenant(driver, owner2, (sql) => gatesFor(sql, s.munrUseCaseId))).toEqual([]);
  });
});
