import Link from "next/link";

import { appMonth } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMoney, formatMonth } from "@/lib/format";
import { tenantName } from "@/lib/ledger";
import { monthSchema } from "@/lib/schemas";
import { requireContext } from "@/lib/session";
import { KIND_LABELS, spendOverview, type SpendRow } from "@/lib/spend";

import { categoryOrder } from "./charts";
import { CategoryDonut } from "./Donut";
import { SpendChart } from "./SpendChart";
import { UseCaseTrends } from "./Trends";
import "./spend.css";

export const dynamic = "force-dynamic";

const MONTHS = 6;
const th = "px-3 py-2 text-right font-medium text-[var(--muted)] whitespace-nowrap";
const td = "px-3 py-2 text-right tabular-nums whitespace-nowrap";

const amount = (n: number) =>
  n === 0 ? "–" : n.toLocaleString("en-GB", { minimumFractionDigits: 0, maximumFractionDigits: 0 });

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
      <div className="text-xs uppercase tracking-wide text-[var(--muted)]">{label}</div>
      <div className="mt-1 text-2xl font-semibold">{value}</div>
      {note && <div className="text-xs text-[var(--muted)]">{note}</div>}
    </div>
  );
}

function Swatch({ kind }: { kind: string }) {
  return <span className="inline-block size-2.5 shrink-0 rounded-sm" style={{ background: `var(--cat-${kind})` }} />;
}

function MonthTable({ months, rows, first, children }: { months: string[]; rows?: SpendRow[]; first: string; children?: React.ReactNode }) {
  return (
    <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
      <table className="w-full text-sm">
        <thead className="border-b border-[var(--line)]">
          <tr>
            <th className="px-3 py-2 text-left font-medium text-[var(--muted)]">{first}</th>
            {months.map((m) => (
              <th key={m} className={th}>
                {formatMonth(m)}
              </th>
            ))}
            <th className={th}>Total</th>
          </tr>
        </thead>
        <tbody>
          {children ??
            rows!.map((r) => (
              <tr key={r.key} className="border-b border-[var(--line)] last:border-0">
                <td className="px-3 py-2 font-medium">{r.label}</td>
                {r.byMonth.map((v, i) => (
                  <td key={i} className={td}>
                    {amount(v)}
                  </td>
                ))}
                <td className={`${td} font-semibold`}>{amount(r.total)}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function SpendPage({ searchParams }: { searchParams: Promise<{ until?: string }> }) {
  const ctx = await requireContext();
  const parsed = monthSchema.safeParse((await searchParams).until ?? "");
  const until = parsed.success ? parsed.data : appMonth();
  const { tenant, o } = await asTenant(await getDriver(), ctx, async (sql) => ({
    tenant: await tenantName(sql),
    o: await spendOverview(sql, until, MONTHS),
  }));
  const cur = o.currency;
  const active = o.byMonth.filter((v) => v > 0).length;
  const last = o.byMonth[o.byMonth.length - 1];
  const order = categoryOrder(o);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">AI spend</h1>
        <p className="text-sm text-[var(--muted)]">
          {tenant} · {formatMonth(o.months[0])} – {formatMonth(o.months[o.months.length - 1])} · in {cur}
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={`Total, ${MONTHS} months`} value={`${cur} ${amount(o.total)}`} />
        <Stat label="Monthly average" value={`${cur} ${amount(active ? o.total / active : 0)}`} note={active < MONTHS ? `per month, over the ${active} months with spend` : "per month"} />
        <Stat label={formatMonth(o.months[o.months.length - 1])} value={`${cur} ${amount(last)}`} note="month to date" />
        <Stat label="Services billed" value={String(o.tools.length)} note={`in ${o.categories.length} categories`} />
      </div>

      {o.tools.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          No cost in these months yet. Import it from <Link href="/billing" className="underline">the vendors</Link> or a CSV.
        </p>
      ) : (
        <section className="grid gap-6 lg:grid-cols-[3fr_2fr]">
          <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
            <h2 className="mb-2 text-sm font-medium text-[var(--muted)]">Per month, by category</h2>
            <SpendChart o={o} order={order} className="hidden sm:block" />
            <SpendChart o={o} order={order} width={360} className="sm:hidden" />
          </div>
          <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
            <h2 className="mb-3 text-sm font-medium text-[var(--muted)]">Share of the {MONTHS} months</h2>
            <CategoryDonut o={o} order={order} />
          </div>
        </section>
      )}

      {o.tools.length > 0 && <UseCaseTrends o={o} toDate={until === appMonth()} />}

      {o.tools.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">By service</h2>
          <MonthTable months={o.months} first="Service">
            {order.map((kind) => (
              <CategoryRows key={kind} kind={kind} o={o} />
            ))}
          </MonthTable>
        </section>
      )}

      {o.costCenters.length > 0 && (
        <section id="who-pays" className="space-y-3">
          <h2 className="text-xl font-semibold">By who pays</h2>
          <p className="text-sm text-[var(--muted)]">
            Who pays for each service: the cost center set on its billing key.
          </p>
          <MonthTable months={o.months} rows={o.costCenters} first="Cost center" />
        </section>
      )}

      {o.useCases.length > 0 && (
        <section id="use-cases" className="space-y-3">
          <h2 className="text-xl font-semibold">By use case</h2>
          <p className="text-sm text-[var(--muted)]">
            Shared subscriptions stay “not attributed” until they are mapped on{" "}
            <Link href="/billing" className="underline">
              Billing keys
            </Link>
            .
          </p>
          <MonthTable months={o.months} rows={o.useCases} first="Use case" />
        </section>
      )}

      <section className="space-y-1 text-xs text-[var(--muted)]">
        <p>
          Amounts are what each vendor billed, converted to {cur} at the ECB monthly average rate of the month billed
          (data.ecb.europa.eu); the current month uses the average so far. Original currencies are under each service.
        </p>
        {o.unconverted.length > 0 && (
          <p>
            Left out for want of a rate:{" "}
            {o.unconverted.map((u) => `${formatMonth(u.month)} ${formatMoney([{ currency: u.currency, amount: u.amount }])}`).join("; ")}.
            Run <code>npm run fx</code>.
          </p>
        )}
      </section>
    </div>
  );
}

function CategoryRows({ kind, o }: { kind: keyof typeof KIND_LABELS; o: Awaited<ReturnType<typeof spendOverview>> }) {
  const c = o.categories.find((x) => x.kind === kind)!;
  return (
    <>
      <tr className="border-b border-[var(--line)] bg-[var(--bg)]">
        <td className="px-3 py-2 font-semibold">
          <span className="flex items-center gap-2">
            <Swatch kind={kind} />
            {c.label}
          </span>
        </td>
        {c.byMonth.map((v, i) => (
          <td key={i} className={`${td} font-semibold`}>
            {amount(v)}
          </td>
        ))}
        <td className={`${td} font-semibold`}>{amount(c.total)}</td>
      </tr>
      {o.tools
        .filter((t) => t.kind === kind)
        .map((t) => (
          <tr key={t.key} className="border-b border-[var(--line)] last:border-0">
            <td className="py-2 pl-8 pr-3">
              {t.label}
              <span className="block text-xs text-[var(--muted)]">
                {t.vendor && t.vendor !== t.label ? `${t.vendor} · ` : ""}billed {formatMoney(t.original)}
              </span>
            </td>
            {t.byMonth.map((v, i) => (
              <td key={i} className={td}>
                {amount(v)}
              </td>
            ))}
            <td className={td}>{amount(t.total)}</td>
          </tr>
        ))}
    </>
  );
}
