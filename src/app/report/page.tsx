import Link from "next/link";

import { Cost } from "@/components/Cost";
import { PageIntro } from "@/components/PageIntro";
import { appMonth, appNow } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMoney, formatMonth } from "@/lib/format";
import type { Money } from "@/lib/ledger";
import { tenantName } from "@/lib/ledger";
import { steeringReport, type ReportSource } from "@/lib/report";
import { monthSchema, STAGE_LABELS } from "@/lib/schemas";
import { requireContext } from "@/lib/session";

import { PrintButton } from "./PrintButton";

export const dynamic = "force-dynamic";

const th = "px-3 py-2 text-left font-medium text-[var(--muted)]";
const td = "px-3 py-2 align-top";

function shift(month: string, by: number): string {
  const d = new Date(`${month}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
}

const SOURCE_WORDS: Record<ReportSource["kind"], string> = {
  api: "Read from the vendor's API",
  invoice: "Entered from invoices",
  sample: "Illustrative figures",
};

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
      <div className="text-xs uppercase tracking-wide text-[var(--muted)]">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {note && <div className="text-xs text-[var(--muted)]">{note}</div>}
    </div>
  );
}

/** One amount in the reporting currency; anything without a rate goes in the note, never added in. */
function oneTotal(costs: Money[], currency: string): { value: string; note?: string } {
  const main = costs.find((c) => c.currency === currency);
  const rest = costs.filter((c) => c.currency !== currency);
  return {
    value: formatMoney(main ? [main] : [{ currency, amount: 0 }]),
    note: rest.length ? `Plus ${formatMoney(rest)} with no exchange rate yet` : undefined,
  };
}

export default async function ReportPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const ctx = await requireContext();
  const parsed = monthSchema.safeParse((await searchParams).month ?? "");
  const latest = appMonth();
  const month = parsed.success && parsed.data <= latest ? parsed.data : latest;
  const { tenant, r } = await asTenant(await getDriver(), ctx, async (sql) => ({
    tenant: await tenantName(sql),
    r: await steeringReport(sql, month),
  }));
  const ym = month.slice(0, 7);
  const next = `${shift(month, 1)}-01`;
  const total = oneTotal(r.totals.all, r.currency);
  const unattributed = oneTotal(r.totals.unattributed, r.currency);
  const notes = r.useCases.filter((u) => u.perAnswerNote);

  return (
    <div className="space-y-8">
      <PageIntro tryHint="step back a month with the arrows, or print it as a PDF to send.">
        <p>One page for management each month: what AI cost, what it saved, and what was approved.</p>
      </PageIntro>
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">Monthly AI report · {formatMonth(month)}</h1>
          <p className="text-sm text-[var(--muted)]">
            {tenant} · in {r.currency} · made {appNow().toISOString().slice(0, 10)}
            {month === latest ? ` · ${formatMonth(month)} so far` : ""}
          </p>
        </div>
        <nav className="flex flex-wrap gap-3 text-sm print:hidden">
          <Link href={`/report?month=${shift(month, -1)}`} className="hover:underline">
            ← {formatMonth(`${shift(month, -1)}-01`)}
          </Link>
          {next <= latest && (
            <Link href={`/report?month=${shift(month, 1)}`} className="hover:underline">
              {formatMonth(next)} →
            </Link>
          )}
          <a href={`/report/export?month=${ym}&kind=use-cases`} className="text-[var(--accent)] hover:underline">
            Use cases CSV
          </a>
          <a href={`/report/export?month=${ym}&kind=cost-lines`} className="text-[var(--accent)] hover:underline">
            Cost lines CSV
          </a>
          <PrintButton />
        </nav>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="AI spend" value={total.value} note={total.note} />
        <Stat label="Paying for no use case" value={unattributed.value} note={unattributed.note ?? "Map these bills on Billing keys"} />
        <Stat label="Hours saved" value={`${r.hoursSaved} h`} note={`Measured in ${formatMonth(month)}`} />
        <Stat
          label="Agents"
          value={`${r.agents.active} active of ${r.agents.total}`}
          note={r.agents.newThisMonth.length ? `New: ${r.agents.newThisMonth.join(", ")}` : undefined}
        />
      </div>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">What each use case cost and saved</h2>
        <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
          <table className="w-full text-sm">
            <thead className="border-b border-[var(--line)]">
              <tr>
                <th className={th}>Use case</th>
                <th className={th}>Stage</th>
                <th className={th}>Owner</th>
                <th className={th}>Cost</th>
                <th className={th}>Promised h/month</th>
                <th className={th}>Saved, {formatMonth(month)}</th>
                <th className={th}>Cost per hour saved</th>
              </tr>
            </thead>
            <tbody>
              {r.useCases.length === 0 && (
                <tr>
                  <td className={td} colSpan={7}>
                    No use cases.
                  </td>
                </tr>
              )}
              {r.useCases.map((u) => (
                <tr key={u.id} className="border-b border-[var(--line)] last:border-0">
                  <td className={`${td} font-medium`}>
                    <Link href={`/use-cases/${u.id}`} className="hover:underline">
                      {u.title}
                    </Link>
                  </td>
                  <td className={td}>{STAGE_LABELS[u.stage]}</td>
                  <td className={td}>{u.owner}</td>
                  <td className={`${td} tabular-nums`}>
                    <Cost costs={u.costs} billed={u.billed} />
                  </td>
                  <td className={`${td} tabular-nums`}>{u.claimedHours ?? "–"}</td>
                  <td className={`${td} tabular-nums`}>
                    {u.measuredHours !== null ? `${u.measuredHours} h` : u.otherBenefit || "–"}
                    {u.method && <span className="block text-xs text-[var(--muted)]">{u.method}</span>}
                  </td>
                  <td className={`${td} tabular-nums`}>
                    {u.costPerHour.length > 0
                      ? formatMoney(u.costPerHour)
                      : u.costPerAnswer.length > 0
                        ? `${formatMoney(u.costPerAnswer)} per answer`
                        : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {notes.map((u) => (
          <p key={u.id} className="text-xs text-[var(--muted)]">
            {u.title}: {u.perAnswerNote}
          </p>
        ))}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Approvals this month</h2>
        {r.decisions.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">None this month.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {r.decisions.map((d, i) => (
              <li key={i}>
                {d.decidedAt} · <span className="font-medium">{d.useCase}</span>: {STAGE_LABELS[d.from]} →{" "}
                {STAGE_LABELS[d.to]} {d.decision} by {d.approver}
                {d.selfApproved && " (self-approved, sole owner)"}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Where the numbers come from</h2>
        {r.sources.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No cost recorded for {formatMonth(month)}.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {r.sources.map((s) => (
              <li key={s.kind}>
                <span className="font-medium">{SOURCE_WORDS[s.kind]}:</span> {s.services.join(", ")}
              </li>
            ))}
          </ul>
        )}
        {r.imports.length > 0 && (
          <ul className="space-y-2 text-sm">
            {r.imports.map((i) => (
              <li key={`${i.tool}-${i.importer}`}>
                <span className="font-medium">{i.tool}</span> via {i.importer}, {i.ranAt} UTC:{" "}
                {i.error ? <span className="text-red-600">failed ({i.error})</span> : `${i.lineCount} line(s)`}
                {i.notes.map((n) => (
                  <span key={n} className="block text-xs text-[var(--muted)]">
                    {n}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-[var(--muted)]">
          Amounts are in {r.currency}, each bill converted at the ECB monthly average rate of the month billed, as on the{" "}
          <Link href="/spend" className="underline">
            spend page
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
