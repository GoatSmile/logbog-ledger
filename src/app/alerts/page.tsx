import Link from "next/link";

import { budgetReport, SCOPE_LABELS, SEVERITIES, type Alert, type BudgetStatus, type Severity } from "@/lib/alerts";
import { appNow } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMonth } from "@/lib/format";
import { tenantName } from "@/lib/ledger";
import { budgetTargets } from "@/lib/editing";
import { requestAlerts } from "@/lib/request-alerts";
import { requireContext } from "@/lib/session";

import { deleteBudgetAction } from "./actions";
import { BudgetForm } from "./BudgetForm";

export const dynamic = "force-dynamic";

// Status colours from the dataviz reference palette (mode-invariant). They are
// reserved for state and always sit next to an icon and a label, never alone.
// Info is not a status there, so it uses the app's accent.
const STATUS_VARS = {
  "--status-critical": "#d03b3b",
  "--status-warning": "#fab219",
  "--status-good": "#0ca30c",
  "--status-info": "var(--accent)",
} as React.CSSProperties;

type Tone = Severity | "good";
const LABELS: Record<Tone, string> = { critical: "Critical", warning: "Warning", info: "Info", good: "Within budget" };
const HEADINGS: Record<Severity, string> = { critical: "Act now", warning: "Look at this month", info: "For information" };

const money = (currency: string, n: number) =>
  `${currency} ${Math.round(n).toLocaleString("en-GB", { maximumFractionDigits: 0 })}`;

function Icon({ tone, size = 16 }: { tone: Tone; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": true, className: "shrink-0" } as const;
  if (tone === "critical")
    return (
      <svg {...common}>
        <path d="M5 1h6l4 4v6l-4 4H5l-4-4V5z" fill="var(--status-critical)" />
        <path d="M8 4.5v4.5" stroke="#fff" strokeWidth={1.8} strokeLinecap="round" />
        <circle cx={8} cy={11.6} r={1} fill="#fff" />
      </svg>
    );
  if (tone === "warning")
    return (
      <svg {...common}>
        <path d="M8 1.2 15.2 14.3H.8z" fill="var(--status-warning)" strokeLinejoin="round" />
        <path d="M8 5.6v4" stroke="#0b0b0b" strokeWidth={1.7} strokeLinecap="round" />
        <circle cx={8} cy={12} r={0.95} fill="#0b0b0b" />
      </svg>
    );
  if (tone === "good")
    return (
      <svg {...common}>
        <circle cx={8} cy={8} r={7} fill="var(--status-good)" />
        <path d="m4.8 8.2 2.1 2.1 4.3-4.4" stroke="#fff" strokeWidth={1.8} fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  return (
    <svg {...common}>
      <circle cx={8} cy={8} r={7} fill="var(--status-info)" />
      <circle cx={8} cy={4.9} r={1} fill="var(--card)" />
      <path d="M8 7.4v4.2" stroke="var(--card)" strokeWidth={1.8} strokeLinecap="round" />
    </svg>
  );
}

function Badge({ tone, children }: { tone: Tone; children?: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium">
      <Icon tone={tone} />
      {children ?? LABELS[tone]}
    </span>
  );
}

/**
 * Actual against a limit: the fill carries the state (accent within budget,
 * warning, critical over), the track is a light step of the same hue, a thin
 * dashed mark shows where the warning starts and a solid one the limit.
 */
function Meter({ actual, limit, warnAtPct, currency, compact = false }: {
  actual: number;
  limit: number;
  warnAtPct: number;
  currency: string;
  compact?: boolean;
}) {
  const over = actual > limit;
  const warn = !over && (actual / limit) * 100 >= warnAtPct;
  const hue = over ? "var(--status-critical)" : warn ? "var(--status-warning)" : "var(--accent)";
  const domain = Math.max(limit, actual);
  const at = (v: number) => `${(v / domain) * 100}%`;
  const pct = Math.round((actual / limit) * 100);
  const label = `${money(currency, actual)} of ${money(currency, limit)} (${pct}%), warning from ${warnAtPct}%`;
  return (
    <div className={compact ? "hidden w-24 md:block" : "max-w-md"} title={label}>
      <div
        role="img"
        aria-label={label}
        className={`relative ${compact ? "h-2" : "h-3"} rounded-full`}
        style={{ background: `color-mix(in srgb, ${hue} 22%, var(--card))` }}
      >
        <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: at(actual), background: hue }} />
        <div
          className="absolute -inset-y-1 w-0 border-l border-dashed border-[var(--fg)] opacity-60"
          style={{ left: at((limit * warnAtPct) / 100) }}
        />
        <div className="absolute -inset-y-1 w-0.5 -translate-x-1/2 bg-[var(--fg)]" style={{ left: at(limit) }} />
      </div>
      {!compact && (
        <div className="mt-1.5 flex flex-wrap justify-between gap-x-3 text-xs text-[var(--muted)] tabular-nums">
          <span>
            <span className="font-medium text-[var(--fg)]">{money(currency, actual)}</span> of {money(currency, limit)} ({pct}%)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-3 border-l border-dashed border-[var(--fg)] opacity-60" aria-hidden />
            warning from {warnAtPct}%
            <span className="ml-2 inline-block h-3 w-0.5 bg-[var(--fg)]" aria-hidden />
            limit
          </span>
        </div>
      )}
    </div>
  );
}

function AlertCard({ a }: { a: Alert }) {
  return (
    <li
      className="space-y-2 rounded border border-[var(--line)] border-l-4 bg-[var(--card)] p-4"
      style={{ borderLeftColor: `var(--status-${a.severity})` }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge tone={a.severity} />
        <span className="text-xs text-[var(--muted)]">{formatMonth(a.month)}</span>
      </div>
      <h3 className="font-semibold">{a.title}</h3>
      <p className="text-sm text-[var(--muted)]">{a.detail}</p>
      {a.budget && <Meter {...a.budget} />}
      <Link href={a.link} className="inline-block text-sm text-[var(--accent)] hover:underline">
        See evidence →
      </Link>
    </li>
  );
}

function statusTone(b: BudgetStatus): Tone | null {
  return b.status === "over" ? "critical" : b.status === "warning" ? "warning" : b.status === "ok" ? "good" : null;
}

const th = "px-3 py-2 font-medium text-[var(--muted)] whitespace-nowrap";
const td = "px-3 py-2 whitespace-nowrap";

export default async function AlertsPage() {
  const ctx = await requireContext();
  const now = appNow();
  const alerts = await requestAlerts(ctx, now);
  const canWrite = ctx.role !== "viewer";
  const { tenant, report, targets } = await asTenant(await getDriver(), ctx, async (sql) => ({
    tenant: await tenantName(sql),
    report: await budgetReport(sql, now),
    targets: canWrite ? await budgetTargets(sql) : null,
  }));
  const cur = report.currency;
  const count = (s: Severity) => alerts.filter((a) => a.severity === s).length;

  return (
    <div className="space-y-8" style={STATUS_VARS}>
      <div>
        <h1 className="text-2xl font-semibold">Alerts</h1>
        <p className="text-sm text-[var(--muted)]">
          {tenant} · {formatMonth(report.month)} so far · in {cur}
        </p>
      </div>

      <ul className="flex flex-wrap gap-2" aria-label="Alerts by severity">
        {SEVERITIES.map((s) => (
          <li key={s}>
            <a
              href={count(s) ? `#${s}` : undefined}
              className="inline-flex items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--card)] px-3 py-1.5 text-sm"
            >
              <Icon tone={s} />
              <span className="font-semibold tabular-nums">{count(s)}</span>
              <span>{LABELS[s].toLowerCase()}</span>
            </a>
          </li>
        ))}
      </ul>

      {alerts.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">
          Nothing to flag: no budget is close to its limit, every key with cost has an owner, and every use case in production
          has a recent evaluation.
        </p>
      ) : (
        SEVERITIES.filter((s) => count(s) > 0).map((s) => (
          <section key={s} id={s} className="space-y-3 scroll-mt-4">
            <h2 className="flex items-center gap-2 text-xl font-semibold">
              <Icon tone={s} size={18} />
              {HEADINGS[s]}
              <span className="text-sm font-normal text-[var(--muted)]">
                {count(s)} {LABELS[s].toLowerCase()}
              </span>
            </h2>
            <ul className="grid gap-3 lg:grid-cols-2">
              {alerts
                .filter((a) => a.severity === s)
                .map((a) => (
                  <AlertCard key={a.id} a={a} />
                ))}
            </ul>
          </section>
        ))
      )}

      <section className="space-y-3">
        <h2 className="text-xl font-semibold">Budgets</h2>
        {report.budgets.length === 0 ? (
          <div className="rounded border border-[var(--line)] bg-[var(--card)] p-4 text-sm">
            <p className="font-medium">No budgets are set for {tenant}.</p>
            <p className="mt-1 text-[var(--muted)]">
              A budget is a monthly limit on AI spend for the whole company, a cost center, a use case or one service, with an
              owner and a point (80% by default) from which this page warns. This month&apos;s spend is converted to {cur} and
              compared with each limit. The alerts above work without budgets.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded border border-[var(--line)] bg-[var(--card)]">
            <table className="w-full text-sm">
              <thead className="border-b border-[var(--line)]">
                <tr>
                  <th className={`${th} text-left`}>Scope</th>
                  <th className={`${th} text-right`}>Monthly limit</th>
                  <th className={`${th} text-right`}>{formatMonth(report.month)} so far</th>
                  <th className={`${th} text-left`}>% used</th>
                  <th className={`${th} text-left`}>Status</th>
                  {canWrite && <th className={th}><span className="sr-only">Remove</span></th>}
                </tr>
              </thead>
              <tbody>
                {report.budgets.map((b) => {
                  const tone = statusTone(b);
                  return (
                    <tr key={b.id} className="border-b border-[var(--line)] last:border-0">
                      <td className="min-w-44 px-3 py-2">
                        <span className="font-medium">{b.label}</span>
                        <span className="block text-xs text-[var(--muted)]">
                          {SCOPE_LABELS[b.scope]} · {b.owner}
                        </span>
                      </td>
                      <td className={`${td} text-right tabular-nums`}>
                        {b.limit === null ? "–" : money(cur, b.limit)}
                        {b.limitOriginal.currency !== cur && (
                          <span className="block text-xs text-[var(--muted)]">
                            set as {money(b.limitOriginal.currency, b.limitOriginal.amount)}
                          </span>
                        )}
                      </td>
                      <td className={`${td} text-right tabular-nums`}>{money(cur, b.actual)}</td>
                      <td className={td}>
                        {b.limit !== null && (
                          <span className="flex items-center gap-3">
                            <span className="w-10 text-right tabular-nums">{b.pct}%</span>
                            <Meter actual={b.actual} limit={b.limit} warnAtPct={b.warnAtPct} currency={cur} compact />
                          </span>
                        )}
                      </td>
                      <td className={td}>
                        {tone ? (
                          <Badge tone={tone}>{b.status === "over" ? "Over budget" : b.status === "warning" ? "Warning" : "Within budget"}</Badge>
                        ) : (
                          <span className="text-[var(--muted)]">No rate for {b.limitOriginal.currency}</span>
                        )}
                      </td>
                      {canWrite && (
                        <td className={td}>
                          <form action={deleteBudgetAction}>
                            <input type="hidden" name="id" value={b.id} />
                            <button className="text-xs text-[var(--muted)] underline hover:text-[var(--fg)]" aria-label={`Remove the budget for ${b.label}`}>
                              Remove
                            </button>
                          </form>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {targets && (
          <div className="space-y-2 pt-2">
            <h3 className="font-medium">Set a budget</h3>
            <p className="max-w-3xl text-sm text-[var(--muted)]">
              A monthly limit for the company, a cost center, a use case or one service. You become its owner. Saving the
              same scope again replaces its limit.
            </p>
            <BudgetForm targets={targets} currency={cur} />
          </div>
        )}
      </section>

      <section className="space-y-1 text-xs text-[var(--muted)]">
        <p>
          Computed from the ledger each time this page opens; nothing here is stored. Spend is converted to {cur} at the ECB
          monthly average rate of the month billed, as on the{" "}
          <Link href="/spend" className="underline">
            spend page
          </Link>
          . The current month is month to date.
        </p>
        <p>
          Seat utilisation is not checked: the ledger records what seats cost, not whether anyone uses them.
        </p>
      </section>
    </div>
  );
}
