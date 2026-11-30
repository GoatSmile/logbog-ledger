import Link from "next/link";

import { appNow } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { formatMonth } from "@/lib/format";
import { latestInsights } from "@/lib/insights";
import { companyOverview, DECISION_LABELS, type Decision, type OverviewUseCase } from "@/lib/overview";
import { requestAlerts } from "@/lib/request-alerts";
import { STAGE_LABELS } from "@/lib/schemas";
import { demoProfile } from "@/lib/demo-profile";
import { requireContext } from "@/lib/session";

import "../spend/spend.css";
import { BillChart } from "./BillChart";

export const dynamic = "force-dynamic";

const whole = (n: number) => Math.round(n).toLocaleString("en-GB");
const money = (currency: string, n: number) => `${currency} ${whole(n)}`;
const link = "text-[var(--accent)] underline-offset-2 hover:underline";

function DecisionIcon({ d }: { d: Decision }) {
  const common = {
    width: 14,
    height: 14,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    className: "shrink-0",
  };
  if (d === "keep") return <svg {...common}><path d="m3 8.5 3.2 3.2L13 4.8" /></svg>;
  if (d === "fix")
    return (
      <svg {...common}>
        <path d="M10.2 2.3a3.4 3.4 0 0 0-3.9 4.6L2.4 10.8a1.4 1.4 0 0 0 2 2l3.9-3.9a3.4 3.4 0 0 0 4.6-3.9l-2 2-1.9-.5-.5-1.9z" />
      </svg>
    );
  if (d === "drop") return <svg {...common}><path d="M4 4l8 8M12 4l-8 8" /></svg>;
  return (
    <svg {...common}>
      <path d="M8 14V8.5M8 8.5 4 4.5M8 8.5l4-4" />
      <path d="M2.5 4.5H4.5V2.5M13.5 4.5h-2v-2" />
    </svg>
  );
}

/** Keep / Fix / Drop / Decide: an icon and the word, never colour alone. */
function DecisionChip({ d }: { d: Decision }) {
  return (
    <span
      className={`inline-flex w-20 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
        d === "keep"
          ? "border-[var(--line)] text-[var(--muted)]"
          : "border-[color-mix(in_srgb,var(--accent)_45%,var(--line))] text-[var(--accent)]"
      }`}
    >
      <DecisionIcon d={d} />
      {DECISION_LABELS[d]}
    </span>
  );
}

function Tile({ label, value, children }: { label: string; value: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5">
      <div className="text-xs font-medium text-[var(--muted)]">{label}</div>
      <div className="text-2xl font-semibold tracking-tight sm:text-3xl">{value}</div>
      {children && <div className="space-y-0.5 text-xs leading-snug text-[var(--muted)]">{children}</div>}
    </div>
  );
}

/** Saved against promised hours: the track is the claim, the fill what was measured. */
function HoursBar({ u }: { u: OverviewUseCase }) {
  if (u.stage === "retired") return <span className="text-xs text-[var(--muted)]">Retired: no longer measured</span>;
  if (u.claimedHours === null) return <span className="text-xs text-[var(--muted)]">No hours promised</span>;
  const pct = u.measuredHours === null ? 0 : Math.min(100, (u.measuredHours / u.claimedHours) * 100);
  const label =
    u.measuredHours === null ? `${u.claimedHours} h promised, not measured` : `${u.measuredHours} of ${u.claimedHours} h`;
  return (
    <div className="w-full">
      <div
        role="img"
        aria-label={`Hours saved: ${label}`}
        className="h-2 rounded-full"
        style={{ background: "color-mix(in srgb, var(--accent) 20%, var(--card))" }}
      >
        <div className="h-2 rounded-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-1 text-xs text-[var(--muted)] tabular-nums">{label}</div>
    </div>
  );
}

export default async function OverviewPage() {
  const ctx = await requireContext();
  const now = appNow();
  const alerts = await requestAlerts(ctx, now);
  const { o, insights } = await asTenant(await getDriver(), ctx, async (sql) => ({
    o: await companyOverview(sql, now, alerts),
    insights: await latestInsights(sql),
  }));
  const cur = o.currency;
  const month = formatMonth(o.month);
  const h = o.hours;
  const hoursMonth = h.month ? formatMonth(h.month) : month;
  const illustrative = o.tenant === demoProfile().tenant;
  const triage = o.useCases.find((u) => u.title.startsWith("Support ticket triage"));
  const hasSpend = o.byMonth.some((v) => v > 0);

  const plan: { days: string; theme: string; items: [string, string][] }[] = [
    {
      days: "Days 1–30",
      theme: "Learn",
      items: [
        ["I own the bill: every AI cost in one place", "/spend"],
        ["I meet every department: who pays for what", "/spend#who-pays"],
        ["I give every key an owner", "/billing"],
      ],
    },
    {
      days: "Days 31–60",
      theme: "Decide",
      items: [
        ["I find what to drop", "/alerts"],
        ["I draft the roadmap: keep, streamline, drop", "/inventory"],
        ["I agree budgets with department heads", "/alerts"],
      ],
    },
    {
      days: "Days 61–90",
      theme: "Prove",
      items: [
        ["I run a first initiative: support triage to production", triage ? `/use-cases/${triage.id}` : "/inventory"],
        ["I prove it: hours saved against cost", "#use-cases"],
        ["I report monthly on one page", "/report"],
      ],
    },
  ];

  return (
    <div className="space-y-10">
      <header>
        <h1 className="text-2xl font-semibold">{o.tenant}</h1>
        <p className="text-sm text-[var(--muted)]">
          Overview · {month} so far · in {cur}
        </p>
      </header>

      <section aria-label="Key numbers" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label={`AI bill, ${month}`} value={money(cur, o.bill.amount)}>
          {o.bill.changePct !== null && (
            <p>
              {o.bill.changePct > 0 ? "+" : ""}
              {o.bill.changePct}% on {formatMonth(o.months[o.months.length - 2])}
            </p>
          )}
        </Tile>
        <Tile
          label={`Hours saved, ${hoursMonth}`}
          value={
            h.month ? (
              <>
                {whole(h.measured)}
                <span className="block text-sm font-normal leading-snug tracking-normal text-[var(--muted)] sm:inline sm:text-base">
                  {" "}
                  of {whole(h.claimed)} promised{h.pct !== null && ` (${h.pct}%)`}
                </span>
              </>
            ) : (
              "–"
            )
          }
        >
          {!h.month ? (
            <p>No hours measured in the last {o.months.length} months.</p>
          ) : (
            <>
              {h.value !== null ? (
                <p>
                  Worth {money(cur, h.value)} at {money(cur, o.hourlyValue!)}/h (assumed)
                </p>
              ) : (
                <p>No hourly value set, so no money value.</p>
              )}
            </>
          )}
        </Tile>
        <Tile label="Value ÷ cost" value={h.roi !== null ? `${h.roi.toLocaleString("en-GB")}×` : "–"}>
          {h.roi !== null ? (
            <p>
              Hours&apos; value over the {money(cur, h.measuringCost)} cost of the {h.measuringUseCases} use cases that
              measured them, not the whole bill
            </p>
          ) : (
            <p>{h.month ? "Needs an hourly value to price the hours." : "Needs measured hours."}</p>
          )}
        </Tile>
        <Tile label="Not linked to any use case" value={money(cur, o.unowned.amount)}>
          {o.unowned.share !== null && <p>{o.unowned.share}% of the bill, with no return to show</p>}
        </Tile>
      </section>

      {insights && (
        <section aria-label="AI summary" className="rounded-lg border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5">
          <p className="text-base leading-relaxed sm:text-lg">{insights.headline}</p>
          <p className="mt-2 text-xs text-[var(--muted)]">
            Drafted by AI from these numbers ·{" "}
            <Link href="/insights" className={link}>
              Insights →
            </Link>
          </p>
        </section>
      )}

      <div className="grid gap-10 lg:grid-cols-2 lg:gap-8">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Decisions this month</h2>
          {o.decisions.length === 0 ? (
            <p className="text-sm text-[var(--muted)]">Nothing needs a decision.</p>
          ) : (
            <ul className="space-y-2">
              {o.decisions.map((d) => (
                <li key={d.id} className="rounded-lg border border-[var(--line)] bg-[var(--card)] p-3 sm:p-4">
                  <div className="flex items-start gap-3">
                    <DecisionChip d={d.decision} />
                    <div className="min-w-0 space-y-1">
                      <p className="text-sm font-medium leading-snug">{d.text}</p>
                      <p className="text-xs text-[var(--muted)]">
                        Owner: {d.owner ?? "nobody"} ·{" "}
                        <Link href={d.link} className={link}>
                          Evidence →
                        </Link>
                      </p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <Link href="/alerts" className={`inline-block text-sm ${link}`}>
            All {o.alertCount} alerts →
          </Link>
        </section>

        <section className="space-y-3">
          <h2 className="text-lg font-semibold">AI bill, last {o.months.length} months</h2>
          {hasSpend ? (
            <div className="rounded-lg border border-[var(--line)] bg-[var(--card)] p-3 sm:p-4">
              <BillChart months={o.months} byMonth={o.byMonth} currency={cur} className="hidden sm:block" />
              <BillChart months={o.months} byMonth={o.byMonth} currency={cur} width={340} className="sm:hidden" />
            </div>
          ) : (
            <p className="text-sm text-[var(--muted)]">No cost recorded in these months.</p>
          )}
          <Link href="/spend" className={`inline-block text-sm ${link}`}>
            By service and department →
          </Link>
        </section>
      </div>

      <section id="use-cases" className="scroll-mt-6 space-y-3">
        <h2 className="text-lg font-semibold">Use cases</h2>
        <p className="text-xs text-[var(--muted)]">
          Hours saved in {hoursMonth} against hours promised; highest value for money first.
        </p>
        <ul className="space-y-2">
          {o.useCases.map((u) => (
            <li
              key={u.id}
              className={`grid grid-cols-2 gap-3 rounded-lg border border-[var(--line)] bg-[var(--card)] p-3 sm:p-4 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_7rem_5rem] md:items-center ${
                u.stage === "retired" ? "opacity-70" : ""
              }`}
            >
              <div className="col-span-2 flex min-w-0 items-start gap-3 md:col-span-1">
                <DecisionChip d={u.decision} />
                <div className="min-w-0">
                  <Link href={`/use-cases/${u.id}`} className="text-sm font-medium leading-snug hover:underline">
                    {u.title}
                  </Link>
                  <p className="text-xs text-[var(--muted)]">
                    {STAGE_LABELS[u.stage]} · {u.owner}
                  </p>
                </div>
              </div>
              <div className="col-span-2 md:col-span-1">
                <HoursBar u={u} />
              </div>
              <div className="md:text-right">
                <span className="block text-xs text-[var(--muted)]">Cost, {month}</span>
                <span className="text-sm tabular-nums">{u.cost > 0 ? money(cur, u.cost) : "–"}</span>
              </div>
              <div className="text-right">
                <span className="block text-xs text-[var(--muted)]">Value ÷ cost</span>
                <span className="text-sm font-semibold tabular-nums">
                  {u.valuePerCost !== null ? `${u.valuePerCost.toLocaleString("en-GB")}×` : "–"}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {illustrative && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">{demoProfile().planHeading}</h2>
          <div className="grid gap-3 md:grid-cols-3">
            {plan.map((p) => (
              <div key={p.days} className="rounded-lg border border-[var(--line)] bg-[var(--card)] p-4 sm:p-5">
                <h3 className="text-sm font-semibold">
                  {p.days} <span className="font-normal text-[var(--muted)]">· {p.theme}</span>
                </h3>
                <ul className="mt-3 space-y-2.5 text-sm">
                  {p.items.map(([text, href]) => (
                    <li key={text}>
                      <Link href={href} className={`${link} leading-snug`}>
                        {text} →
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
