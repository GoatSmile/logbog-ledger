import Link from "next/link";

import { Cost } from "@/components/Cost";
import { PageIntro } from "@/components/PageIntro";
import { appMonth } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMoney, formatMonth } from "@/lib/format";
import { listAgents, listUseCases, unattributedSpend, type UseCaseRow } from "@/lib/ledger";
import { STAGE_LABELS } from "@/lib/schemas";
import { requireContext } from "@/lib/session";

export const dynamic = "force-dynamic";

const th = "px-3 py-2 text-left font-medium text-[var(--muted)]";
const td = "px-3 py-2 align-top";

/** Hours saved in the latest measured month, labelled with that month; or the latest other benefit. */
function Saved({ u }: { u: UseCaseRow }) {
  if (u.measuredHoursPerMonth !== null && u.measuredMonth) {
    return (
      <>
        {u.measuredHoursPerMonth} h
        <span className="block text-xs text-[var(--muted)]">{formatMonth(u.measuredMonth)}</span>
      </>
    );
  }
  if (u.latestMeasurement?.otherBenefit) {
    return (
      <span className="text-xs">
        {u.latestMeasurement.otherBenefit}
        <span className="block text-[var(--muted)]">{formatMonth(u.latestMeasurement.month)}</span>
      </span>
    );
  }
  return <>–</>;
}

export default async function InventoryPage({ searchParams }: { searchParams: Promise<{ created?: string }> }) {
  const ctx = await requireContext();
  const { created } = await searchParams;
  const month = appMonth();
  const { useCases, agents, unattributed } = await asTenant(await getDriver(), ctx, async (sql) => ({
    useCases: await listUseCases(sql, month),
    agents: await listAgents(sql, month),
    unattributed: await unattributedSpend(sql, month),
  }));

  return (
    <div className="space-y-10">
      <PageIntro tryHint="open a use case to see its gates and the evidence behind each.">
        <p>Every job AI does for the company: its stage, the hours it promised against the hours it saved, and what it cost this month.</p>
      </PageIntro>
      {created && (
        <p role="status" className="rounded border border-[var(--accent)] px-4 py-2 text-sm">
          Use case added at stage Intake.
        </p>
      )}

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <h1 className="text-2xl font-semibold">Use cases</h1>
          {ctx.role !== "viewer" && (
            <Link href="/intake" className="text-sm text-[var(--accent)] hover:underline">
              + New use case
            </Link>
          )}
        </div>
        <p className="text-sm text-[var(--muted)]">
          Saved is the latest measured month. Cost is {formatMonth(month)}, in one currency.
        </p>

        {useCases.length === 0 && <p className="text-sm text-[var(--muted)]">No use cases yet.</p>}

        {/* Phone: one card per use case. */}
        <ul className="space-y-3 md:hidden">
          {useCases.map((u) => (
            <li key={u.id} className={`rounded border border-[var(--line)] bg-[var(--card)] p-4 ${u.id === created ? "border-[var(--accent)]" : ""}`}>
              <Link href={`/use-cases/${u.id}`} className="font-medium hover:underline">
                {u.title}
              </Link>
              <div className="mt-1 text-xs text-[var(--muted)]">
                {STAGE_LABELS[u.stage]} · {u.owner}
              </div>
              <dl className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] gap-3 text-sm">
                <div>
                  <dt className="text-xs text-[var(--muted)]">Promised</dt>
                  <dd className="tabular-nums">{u.claimedHoursPerMonth !== null ? `${u.claimedHoursPerMonth} h` : "–"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--muted)]">Saved</dt>
                  <dd className="tabular-nums">
                    <Saved u={u} />
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-[var(--muted)]">Cost</dt>
                  <dd className="whitespace-nowrap tabular-nums">{formatMoney(u.costs)}</dd>
                </div>
              </dl>
            </li>
          ))}
        </ul>

        {/* Wider screens: the table. */}
        {useCases.length > 0 && (
          <div className="hidden overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)] md:block">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--line)]">
                <tr>
                  <th className={th}>Use case</th>
                  <th className={th}>Stage</th>
                  <th className={th}>Owner</th>
                  <th className={th}>Agents</th>
                  <th className={th}>Promised h/month</th>
                  <th className={th}>Saved h, latest month</th>
                  <th className={th}>Cost, {formatMonth(month)}</th>
                </tr>
              </thead>
              <tbody>
                {useCases.map((u) => (
                  <tr key={u.id} className={`border-b border-[var(--line)] last:border-0 ${u.id === created ? "bg-[var(--bg)]" : ""}`}>
                    <td className={`${td} font-medium`}>
                      <Link href={`/use-cases/${u.id}`} className="hover:underline">
                        {u.title}
                      </Link>
                    </td>
                    <td className={td}>{STAGE_LABELS[u.stage]}</td>
                    <td className={td}>{u.owner}</td>
                    <td className={td}>{u.agentCount}</td>
                    <td className={`${td} tabular-nums`}>{u.claimedHoursPerMonth ?? "–"}</td>
                    <td className={`${td} max-w-56 tabular-nums`}>
                      <Saved u={u} />
                    </td>
                    <td className={`${td} tabular-nums`}>
                      <Cost costs={u.costs} billed={u.billed} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Agents</h2>
        <p className="text-sm text-[var(--muted)]">The AI tools that do the work for these use cases, and what each cost in {formatMonth(month)}.</p>
        {agents.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No agents yet. Register one from Claude Code through the MCP endpoint.</p>
        ) : (
          <>
            <ul className="space-y-3 md:hidden">
              {agents.map((a) => (
                <li key={a.id} className="rounded border border-[var(--line)] bg-[var(--card)] p-4 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{a.name}</span>
                    <span className="tabular-nums">{formatMoney(a.costs)}</span>
                  </div>
                  <div className="mt-1 text-xs text-[var(--muted)]">
                    {[a.tool, a.useCase, a.status].filter(Boolean).join(" · ")}
                  </div>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)] md:block">
              <table className="w-full text-sm">
                <thead className="border-b border-[var(--line)]">
                  <tr>
                    <th className={th}>Agent</th>
                    <th className={th}>Use case</th>
                    <th className={th}>Runs on</th>
                    <th className={th}>Model</th>
                    <th className={th}>Connectors</th>
                    <th className={th}>Owner</th>
                    <th className={th}>Status</th>
                    <th className={th}>Cost, {formatMonth(month)}</th>
                  </tr>
                </thead>
                <tbody>
                  {agents.map((a) => (
                    <tr key={a.id} className="border-b border-[var(--line)] last:border-0">
                      <td className={td}>
                        <span className="font-medium">{a.name}</span>
                        {a.source !== "manual" && <span className="ml-2 text-xs text-[var(--muted)]">via {a.source}</span>}
                      </td>
                      <td className={td}>
                        {a.useCaseId ? (
                          <Link href={`/use-cases/${a.useCaseId}`} className="hover:underline">
                            {a.useCase}
                          </Link>
                        ) : (
                          "–"
                        )}
                      </td>
                      <td className={td}>{a.tool ?? "–"}</td>
                      <td className={`${td} font-mono text-xs`}>{a.model || "–"}</td>
                      <td className={td}>{a.connectors.join(", ") || "–"}</td>
                      <td className={td}>{a.owner}</td>
                      <td className={td}>{a.status}</td>
                      <td className={`${td} tabular-nums`}>
                        <Cost costs={a.costs} billed={a.billed} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className="text-xs text-[var(--muted)]">
          A use case&apos;s cost is its own lines plus its agents&apos;.{" "}
          {unattributed.length > 0 ? (
            <>
              Paying for no use case in {formatMonth(month)}: {formatMoney(unattributed)}.{" "}
              <Link href="/billing" className="text-[var(--accent)] hover:underline">
                Map billing keys
              </Link>
            </>
          ) : (
            "All of this month's spend is attributed."
          )}
        </p>
      </section>
    </div>
  );
}
