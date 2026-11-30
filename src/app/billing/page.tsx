import { Cost } from "@/components/Cost";
import { PageIntro } from "@/components/PageIntro";
import { appMonth } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMoney, formatMonth } from "@/lib/format";
import { costCenterNames } from "@/lib/editing";
import { listAgents, listBillingKeys, listUseCases, unattributedSpend } from "@/lib/ledger";
import { reportingCurrency } from "@/lib/spend";
import { requireContext } from "@/lib/session";

import { mapKey, saveCostCenter } from "./actions";
import { InvoiceForm } from "./InvoiceForm";

export const dynamic = "force-dynamic";

const th = "px-3 py-2 text-left font-medium text-[var(--muted)]";
const td = "px-3 py-2 align-top";

export default async function BillingPage() {
  const ctx = await requireContext();
  const month = appMonth();
  const { keys, agents, useCases, unattributed, costCenters, services, currency } = await asTenant(await getDriver(), ctx, async (sql) => ({
    keys: await listBillingKeys(sql, month),
    agents: await listAgents(sql, month),
    useCases: await listUseCases(sql, month),
    unattributed: await unattributedSpend(sql, month),
    costCenters: await costCenterNames(sql),
    services: (await sql.query<{ name: string }>("select name from logbog.tools order by name")).map((t) => t.name),
    currency: await reportingCurrency(sql),
  }));
  const canWrite = ctx.role !== "viewer";

  return (
    <div className="space-y-6">
      <PageIntro>
        <p>Which project each AI bill pays for, and who pays; “Not attributed” means no project claims it yet.</p>
      </PageIntro>
      <div>
        <h1 className="text-2xl font-semibold">Billing keys</h1>
        <p className="max-w-3xl text-sm text-[var(--muted)]">
          Link each key to the project it pays for. Past and future costs follow the link.
        </p>
      </div>
      <p className="text-sm">
        Not attributed in {formatMonth(month)}: <span className="font-medium tabular-nums">{formatMoney(unattributed)}</span>
      </p>
      <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
        <table className="w-full text-sm">
          <thead className="border-b border-[var(--line)]">
            <tr>
              <th className={th}>Tool</th>
              <th className={th}>Billing key</th>
              <th className={th}>Cost, {formatMonth(month)}</th>
              <th className={th}>Pays for</th>
              <th className={th}>Who pays</th>
            </tr>
          </thead>
          <tbody>
            {keys.length === 0 && (
              <tr>
                <td className={td} colSpan={5}>
                  No billing keys yet. They appear with the first cost import.
                </td>
              </tr>
            )}
            {keys.map((k) => {
              const current = k.agentId ? `agent:${k.agentId}` : k.useCaseId ? `use_case:${k.useCaseId}` : "";
              return (
                <tr key={k.id} className="border-b border-[var(--line)] last:border-0">
                  <td className={td}>{k.tool}</td>
                  <td className={td}>
                    <span className="font-mono text-xs">{k.externalId}</span>
                    {k.label && <span className="block text-xs text-[var(--muted)]">{k.label}</span>}
                  </td>
                  <td className={`${td} tabular-nums`}>
                    <Cost costs={k.costs} billed={k.billed} />
                  </td>
                  <td className={td}>
                    {canWrite ? (
                      <form action={mapKey} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="keyId" value={k.id} />
                        <select
                          name="target"
                          defaultValue={current}
                          aria-label={`Pays for, ${k.externalId}`}
                          className="max-w-64 rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1"
                        >
                          <option value="">Not mapped</option>
                          <optgroup label="Agents">
                            {agents.map((a) => (
                              <option key={a.id} value={`agent:${a.id}`}>
                                {a.name}
                              </option>
                            ))}
                          </optgroup>
                          <optgroup label="Use cases">
                            {useCases.map((u) => (
                              <option key={u.id} value={`use_case:${u.id}`}>
                                {u.title}
                              </option>
                            ))}
                          </optgroup>
                        </select>
                        <button className="rounded border border-[var(--line)] px-2 py-1 hover:border-[var(--accent)]">Save</button>
                      </form>
                    ) : (
                      (k.agent ?? k.useCase ?? "Not mapped")
                    )}
                  </td>
                  <td className={td}>
                    {canWrite ? (
                      <form action={saveCostCenter} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="keyId" value={k.id} />
                        <input
                          name="costCenter"
                          list="cost-centers"
                          defaultValue={k.costCenter}
                          placeholder="Not recorded"
                          aria-label={`Who pays, ${k.externalId}`}
                          className="w-40 rounded border border-[var(--line)] bg-[var(--card)] px-2 py-1"
                        />
                        <button className="rounded border border-[var(--line)] px-2 py-1 hover:border-[var(--accent)]">Save</button>
                      </form>
                    ) : (
                      k.costCenter || <span className="text-[var(--muted)]">Not recorded</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <datalist id="cost-centers">
        {costCenters.map((c) => (
          <option key={c} value={c} />
        ))}
      </datalist>
      {canWrite && (
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Add an invoice amount</h2>
          <p className="max-w-3xl text-sm text-[var(--muted)]">
            For services with no billing API (a ChatGPT or Claude plan, a seat licence): type the amount from the invoice.
            It is marked “Invoice (entered)” on Sources. A second invoice for the same service and month adds to the first.
          </p>
          <InvoiceForm services={services} costCenters={costCenters} useCases={useCases} month={month} currency={currency} />
        </section>
      )}
    </div>
  );
}
