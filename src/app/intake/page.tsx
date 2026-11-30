import { asTenant, getDriver } from "@/lib/db";
import { listMembers } from "@/lib/ledger";
import { requireContext } from "@/lib/session";

import { IntakeForm } from "./IntakeForm";

export const dynamic = "force-dynamic";

export default async function IntakePage() {
  const ctx = await requireContext();
  const members = await asTenant(await getDriver(), ctx, listMembers);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">New use case</h1>
        <p className="text-sm text-[var(--muted)]">
          Metadata only: describe the work, never paste documents or customer data.
        </p>
      </div>
      {ctx.role === "viewer" ? (
        <p>Viewers cannot add use cases.</p>
      ) : (
        <IntakeForm members={members} defaultOwner={ctx.personId} />
      )}
    </div>
  );
}
