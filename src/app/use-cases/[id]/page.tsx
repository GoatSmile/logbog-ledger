import Link from "next/link";
import { notFound } from "next/navigation";

import { Cost } from "@/components/Cost";
import { PageIntro } from "@/components/PageIntro";
import { appMonth, appNow } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMoney, formatMonth } from "@/lib/format";
import { gatesFor, listDecisions } from "@/lib/gates";
import { getUseCase, listAgents, listEvaluations, perAnswerNote, valueSummary } from "@/lib/ledger";
import { DATA_CLASS_LABELS, STAGE_LABELS } from "@/lib/schemas";
import { requireContext } from "@/lib/session";

import { GateForm } from "./GateForm";
import { MeasureForm } from "./MeasureForm";

export const dynamic = "force-dynamic";

const th = "px-3 py-2 text-left font-medium text-[var(--muted)]";
const td = "px-3 py-2 align-top";

/** Plain words for the attestation keys stored with each gate decision (src/lib/gates.ts). */
const ATTESTATION_LABELS: Record<string, string> = {
  dpia: "Privacy check",
  hitl: "Human review",
  rollback: "How to switch it off",
  success: "What success looks like",
  capacity: "Who runs it at scale",
  reason: "Why it was retired",
  art9: "Special-category data basis",
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-[var(--muted)]">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}

export default async function UseCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireContext();
  const month = appMonth();
  const data = await asTenant(await getDriver(), ctx, async (sql) => {
    const useCase = await getUseCase(sql, id);
    if (!useCase) return null;
    return {
      useCase,
      agents: (await listAgents(sql, month)).filter((a) => a.useCaseId === id),
      value: await valueSummary(sql, id, month, 6),
      gates: await gatesFor(sql, id, appNow()),
      decisions: await listDecisions(sql, id),
      evaluations: await listEvaluations(sql, id),
    };
  });
  if (!data) notFound();
  const { useCase: u, agents, value, gates, decisions, evaluations } = data;
  const perAnswer = value.months.some((m) => m.costPerAnswer.length > 0) && !value.months.some((m) => m.costPerHour.length > 0);
  const answerNote = value.latest && value.latest.answers ? perAnswerNote(value.latest.parts) : null;

  return (
    <div className="space-y-10">
      <PageIntro tryHint="compare claimed with measured benefit under “Value and cost”, then read who approved each gate.">
        <p>One AI use case from promise to proof: what it cost each month, what it saved, and who approved each step.</p>
      </PageIntro>
      <div className="space-y-2">
        <Link href="/inventory" className="text-sm text-[var(--muted)] hover:underline">
          ← Use cases
        </Link>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="text-2xl font-semibold">{u.title}</h1>
          <span className="rounded border border-[var(--line)] px-2 py-0.5 text-sm">{STAGE_LABELS[u.stage]}</span>
        </div>
        {u.process && <p className="max-w-3xl text-[var(--muted)]">{u.process}</p>}
      </div>

      <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
        <Fact label="Owner">{u.owner}</Fact>
        <Fact label="Claimed benefit">
          {u.claimedHoursPerMonth !== null ? `${u.claimedHoursPerMonth} h/month` : "–"}
          {u.claimedBenefitNote && <span className="block text-sm text-[var(--muted)]">{u.claimedBenefitNote}</span>}
        </Fact>
        <Fact label="Systems touched">{u.systemsTouched.join(", ") || "–"}</Fact>
        <Fact label="Data classes">
          {u.dataClasses.map((c) => DATA_CLASS_LABELS[c as keyof typeof DATA_CLASS_LABELS] ?? c).join(", ") || "–"}
        </Fact>
        <Fact label="Added">
          {u.createdAt} by {u.createdBy}
        </Fact>
      </dl>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Value and cost, last six months</h2>
        <p className="text-sm">
          {value.measuredHoursPerMonth !== null && value.measuredMonth ? (
            <>
              Claimed {value.claimedHoursPerMonth !== null ? `${value.claimedHoursPerMonth} h/month` : "no hours"} · measured{" "}
              {value.measuredHoursPerMonth} h in {formatMonth(value.measuredMonth)}, the latest measured month
              {value.realisation !== null && <> ({Math.round(value.realisation * 100)}% of the claim)</>}
            </>
          ) : value.latest?.otherBenefit ? (
            <>
              Measured in {formatMonth(value.latest.month)}: {value.latest.otherBenefit}
              {value.latest.costPerAnswer.length > 0 && (
                <> · {formatMoney(value.latest.costPerAnswer)} per answer</>
              )}
            </>
          ) : (
            <>
              Claimed {value.claimedHoursPerMonth !== null ? `${value.claimedHoursPerMonth} h/month` : "no hours"} · nothing
              measured yet
            </>
          )}
        </p>
        {answerNote && <p className="text-xs text-[var(--muted)]">{answerNote}</p>}
        <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
          <table className="w-full text-sm">
            <thead className="border-b border-[var(--line)]">
              <tr>
                <th className={th}>Month</th>
                <th className={th}>Cost</th>
                <th className={th}>Hours saved</th>
                <th className={th}>{perAnswer ? "Cost per answer" : "Cost per hour saved"}</th>
                <th className={th}>Measured how</th>
              </tr>
            </thead>
            <tbody>
              {value.months.map((m) => (
                <tr key={m.month} className="border-b border-[var(--line)] last:border-0">
                  <td className={td}>{formatMonth(m.month)}</td>
                  <td className={`${td} tabular-nums`}>
                    <Cost costs={m.costs} billed={m.billed} />
                  </td>
                  <td className={`${td} tabular-nums`}>{m.hoursSaved ?? "–"}</td>
                  <td className={`${td} tabular-nums`}>
                    {m.costPerHour.length > 0
                      ? formatMoney(m.costPerHour)
                      : m.costPerAnswer.length > 0
                        ? `${formatMoney(m.costPerAnswer)} per answer`
                        : "–"}
                  </td>
                  <td className={td}>
                    {m.method || "–"}
                    {m.otherBenefit && <span className="block text-xs text-[var(--muted)]">{m.otherBenefit}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {ctx.role !== "viewer" && <MeasureForm useCaseId={u.id} defaultMonth={month.slice(0, 7)} />}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Gates</h2>
        {gates.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">Retired: no further gates.</p>
        ) : (
          <>
            {ctx.role !== "owner" && (
              <p className="text-sm text-[var(--muted)]">Only a tenant owner can decide a gate.</p>
            )}
            <div className="grid gap-4 lg:grid-cols-2">
              {gates.map((g) => (
                <GateForm key={g.to} useCaseId={u.id} gate={g} canDecide={ctx.role === "owner"} />
              ))}
            </div>
          </>
        )}
        {decisions.length > 0 && (
          <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--line)]">
                <tr>
                  <th className={th}>Decided</th>
                  <th className={th}>Gate</th>
                  <th className={th}>Decision</th>
                  <th className={th}>By</th>
                  <th className={th}>Evidence and note</th>
                </tr>
              </thead>
              <tbody>
                {decisions.map((d) => (
                  <tr key={d.id} className="border-b border-[var(--line)] last:border-0">
                    <td className={`${td} whitespace-nowrap tabular-nums`}>{d.decidedAt.slice(0, 10)}</td>
                    <td className={td}>
                      {STAGE_LABELS[d.from]} → {STAGE_LABELS[d.to]}
                    </td>
                    <td className={td}>{d.decision}</td>
                    <td className={td}>
                      {d.approver}
                      {d.selfApproved && <span className="block text-xs text-[var(--muted)]">self-approved, sole owner</span>}
                    </td>
                    <td className={td}>
                      {Object.entries(d.attestations)
                        .filter(([, v]) => v)
                        .map(([k, v]) => (
                          <span key={k} className="block">
                            <span className="text-[var(--muted)]">{ATTESTATION_LABELS[k] ?? k}:</span> {v}
                          </span>
                        ))}
                      {d.note && <span className="block italic">{d.note}</span>}
                      {!d.note && !Object.values(d.attestations).some(Boolean) && <span className="text-[var(--muted)]">No evidence recorded</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Evaluations</h2>
        {evaluations.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">
            None yet. Record results from an eval harness or CI with the <code>record_evaluation</code> MCP tool.
          </p>
        ) : (
          <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--line)]">
                <tr>
                  <th className={th}>Run</th>
                  <th className={th}>Agent</th>
                  <th className={th}>Evaluation</th>
                  <th className={th}>Score</th>
                  <th className={th}>Dataset</th>
                </tr>
              </thead>
              <tbody>
                {evaluations.map((e) => (
                  <tr key={e.id} className="border-b border-[var(--line)] last:border-0">
                    <td className={`${td} tabular-nums`}>{e.runAt}</td>
                    <td className={td}>{e.agent}</td>
                    <td className={td}>
                      {e.evidenceUrl ? (
                        <a href={e.evidenceUrl} className="text-[var(--accent)] hover:underline" rel="noreferrer" target="_blank">
                          {e.name}
                        </a>
                      ) : (
                        e.name
                      )}
                    </td>
                    <td className={`${td} tabular-nums`}>{e.score ?? "–"}</td>
                    <td className={td}>{e.dataset || "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Agents</h2>
        {agents.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No agents linked to this use case yet.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--line)]">
                <tr>
                  <th className={th}>Agent</th>
                  <th className={th}>Runs on</th>
                  <th className={th}>Model</th>
                  <th className={th}>Connectors</th>
                  <th className={th}>Status</th>
                  <th className={th}>Cost, {formatMonth(month)}</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.id} className="border-b border-[var(--line)] last:border-0">
                    <td className={`${td} font-medium`}>{a.name}</td>
                    <td className={td}>{a.tool ?? "–"}</td>
                    <td className={`${td} font-mono text-xs`}>{a.model || "–"}</td>
                    <td className={td}>{a.connectors.join(", ") || "–"}</td>
                    <td className={td}>{a.status}</td>
                    <td className={`${td} tabular-nums`}>
                      <Cost costs={a.costs} billed={a.billed} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
