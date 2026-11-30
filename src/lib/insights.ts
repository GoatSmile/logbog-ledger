/**
 * Insights: a written analysis of one tenant's ledger, for people who will
 * not read the tables: what grew, what changed, what is at risk, what to do.
 *
 * Three layers, so the prose can be checked:
 *
 *   ledgerDigest           a compact, metadata-only JSON view of the ledger
 *                          (spend per category, service, cost center and use
 *                          case in the reporting currency; claimed against
 *                          measured hours; stages, gate decisions and
 *                          evaluations). No people, no prompts, no content.
 *   deterministicFindings  facts computed in code from the digest. The AI
 *                          text must agree with them.
 *   analyzeWithClaude      asks Claude for a headline, 3–6 insights and 3
 *                          actions as structured output, using only numbers
 *                          from the digest and the findings. checkNumbers
 *                          then finds every number in the text and looks it
 *                          up in the findings, so the page can say how many
 *                          match.
 *
 * Like the cost importers, the Claude call takes a fetch function: tests run
 * on recorded response shapes and never reach the network.
 */
import { createHash } from "node:crypto";

import { z } from "zod";

import type { Sql } from "./db";
import type { FetchLike } from "./importers/types";
import { currentMonth } from "./ledger";
import { STAGE_LABELS, type Stage } from "./schemas";
import { convertedAmount, spendLines, spendOverview, unattributedKeys } from "./spend";

export const DIGEST_MONTHS = 6;

// Digest -----------------------------------------------------------------

export interface DigestSeries {
  label: string;
  /** Whole units of the reporting currency, aligned with LedgerDigest.months. */
  byMonth: number[];
  total: number;
  /** Latest month against the one before, in %; null when the one before is 0. */
  momPct: number | null;
}

export interface DigestUseCase {
  /** Stable reference (from the title), also the evidence link "use-case:<ref>". */
  ref: string;
  title: string;
  stage: Stage;
  dataClasses: string[];
  claimedHoursPerMonth: number | null;
  costByMonth: number[];
  costTotal: number;
  measured: { month: string; hours: number | null; other: string; method: string }[];
  /** Cost of the month divided by hours saved that month, whole units. */
  costPerHourSaved: { month: string; value: number }[];
  agents: { name: string; tool: string; model: string; status: string }[];
  evaluations: { agent: string; name: string; scorePct: number | null; dataset: string; runAt: string; ageDays: number }[];
}

export interface LedgerDigest {
  version: 1;
  tenant: string;
  /** The day the digest describes (UTC); the latest month runs to this day. */
  asOf: string;
  currency: string;
  /** YYYY-MM, oldest first. */
  months: string[];
  spend: {
    byMonth: number[];
    total: number;
    momPct: number | null;
    categories: DigestSeries[];
    services: (DigestSeries & { vendor: string; category: string })[];
    costCenters: DigestSeries[];
    useCases: DigestSeries[];
  };
  unattributed: {
    byMonth: number[];
    total: number;
    /** Share of all spend over the months, and in the latest month, in %. */
    sharePct: number;
    latestSharePct: number;
    billingKeys: { service: string; label: string; costCenter: string; byMonth: number[]; total: number }[];
  };
  useCases: DigestUseCase[];
  /** Gate decisions since the first month, oldest first. */
  gateDecisions: { useCase: string; ref: string; from: Stage; to: Stage; decision: "approved" | "rejected"; decidedAt: string; note: string }[];
  counts: { liveUseCases: number; activeAgents: number; services: number; unmappedBillingKeysWithSpend: number };
  /** Lines left out of the totals for want of an exchange rate. */
  unconverted: { month: string; currency: string; amount: number }[];
}

const whole = (n: number) => Math.round(n);
const pct = (part: number, of: number) => (of ? Math.round((part / of) * 100) : 0);
const momPct = (byMonth: number[]) => {
  const prev = byMonth[byMonth.length - 2] ?? 0;
  const last = byMonth[byMonth.length - 1] ?? 0;
  return prev > 0 ? Math.round(((last - prev) / prev) * 100) : null;
};
const series = (label: string, byMonth: number[]): DigestSeries => {
  const w = byMonth.map(whole);
  return { label, byMonth: w, total: whole(byMonth.reduce((a, b) => a + b, 0)), momPct: momPct(w) };
};

export function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "use-case";
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The tenant's ledger as compact JSON for the six months ending with the
 * month of `now`. Deterministic: the same ledger and day give the same
 * digest and hash (no ids, no clock beyond `now`).
 */
export async function ledgerDigest(sql: Sql, now: Date): Promise<LedgerDigest> {
  const until = currentMonth(now);
  const o = await spendOverview(sql, until, DIGEST_MONTHS);
  const months = o.months.map((m) => m.slice(0, 7));
  const asOf = day(now);

  const [{ name: tenant }] = await sql.query<{ name: string }>("select name from logbog.tenants limit 1");

  const useCases = await sql.query<{
    id: string;
    title: string;
    stage: Stage;
    dataClasses: string[];
    claimed: number | null;
  }>(
    `select id, title, stage, data_classes as "dataClasses", claimed_hours_per_month::float8 as claimed
       from logbog.use_cases order by created_at, title`,
  );
  const measurements = await sql.query<{ useCaseId: string; month: string; hours: number | null; other: string; method: string }>(
    `select use_case_id as "useCaseId", to_char(month, 'YYYY-MM') as month, hours_saved::float8 as hours,
            other_benefit as other, method
       from logbog.value_measurements where month between $1::date and $2::date order by month`,
    [o.months[0], o.months[o.months.length - 1]],
  );
  const agents = await sql.query<{ useCaseId: string | null; name: string; tool: string; model: string; status: string }>(
    `select a.use_case_id as "useCaseId", a.name, coalesce(t.name, '') as tool, a.model, a.status
       from logbog.agents a left join logbog.tools t on t.id = a.tool_id order by a.name`,
  );
  const evaluations = await sql.query<{
    useCaseId: string | null;
    agent: string;
    name: string;
    score: number | null;
    dataset: string;
    runAt: string;
  }>(
    `select a.use_case_id as "useCaseId", a.name as agent, e.name, e.score::float8 as score, e.dataset,
            to_char(e.run_at at time zone 'UTC', 'YYYY-MM-DD') as "runAt"
       from logbog.evaluations e join logbog.agents a on a.id = e.agent_id
      where e.run_at <= $1::timestamptz
      order by e.run_at, e.name`,
    [now.toISOString()],
  );
  const decisions = await sql.query<{ useCaseId: string; from: Stage; to: Stage; decision: "approved" | "rejected"; decidedAt: string; note: string }>(
    `select g.use_case_id as "useCaseId", g.from_stage as "from", g.to_stage as "to", g.decision,
            to_char(g.decided_at at time zone 'UTC', 'YYYY-MM-DD') as "decidedAt", g.note
       from logbog.gate_decisions g
      where g.decided_at >= $1::date and g.decided_at <= $2::timestamptz
      order by g.decided_at, g.to_stage`,
    [o.months[0], now.toISOString()],
  );
  // Unattributed spend per billing key, converted by spendLines as everywhere
  // else; a line without a rate stays out (spendOverview lists it as unconverted).
  const lines = await spendLines(sql, o.months[0], o.months[o.months.length - 1], o.currency);
  const unattributedLines = lines
    .filter((l) => l.useCaseId === null && l.factor !== null)
    .map((l) => ({
      service: l.tool,
      label: l.billingKeyId ? l.billingKey : "No billing key",
      costCenter: l.costCenter,
      month: l.month.slice(0, 7),
      amount: convertedAmount(l),
    }));

  const refs = new Map<string, string>();
  for (const u of useCases) {
    let ref = slug(u.title);
    for (let i = 2; [...refs.values()].includes(ref); i++) ref = `${slug(u.title)}-${i}`;
    refs.set(u.id, ref);
  }
  const ucSpend = new Map(o.useCases.map((u) => [u.key, u]));
  const at = new Map(months.map((m, i) => [m, i]));

  const digestUseCases: DigestUseCase[] = useCases.map((u) => {
    const cost = (ucSpend.get(u.id)?.byMonth ?? months.map(() => 0)).map(whole);
    const measured = measurements
      .filter((m) => m.useCaseId === u.id)
      .map((m) => ({ month: m.month, hours: m.hours, other: m.other, method: m.method }));
    return {
      ref: refs.get(u.id)!,
      title: u.title,
      stage: u.stage,
      dataClasses: u.dataClasses,
      claimedHoursPerMonth: u.claimed,
      costByMonth: cost,
      costTotal: whole((ucSpend.get(u.id)?.byMonth ?? []).reduce((a, b) => a + b, 0)),
      measured,
      costPerHourSaved: measured
        .filter((m) => m.hours && cost[at.get(m.month)!] > 0)
        .map((m) => ({ month: m.month, value: whole(cost[at.get(m.month)!] / m.hours!) })),
      agents: agents
        .filter((a) => a.useCaseId === u.id)
        .map((a) => ({ name: a.name, tool: a.tool, model: a.model, status: a.status })),
      evaluations: evaluations
        .filter((e) => e.useCaseId === u.id)
        .map((e) => ({
          agent: e.agent,
          name: e.name,
          scorePct: e.score === null ? null : Math.round(e.score * 100),
          dataset: e.dataset,
          runAt: e.runAt,
          ageDays: Math.floor((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${e.runAt}T00:00:00Z`)) / 86_400_000),
        })),
    };
  });

  const keys = new Map<string, { service: string; label: string; costCenter: string; byMonth: number[] }>();
  for (const l of unattributedLines) {
    if (l.amount === null) continue;
    const k = `${l.service}\u0000${l.label}`;
    const row = keys.get(k) ?? keys.set(k, { service: l.service, label: l.label, costCenter: l.costCenter, byMonth: months.map(() => 0) }).get(k)!;
    row.byMonth[at.get(l.month)!] += l.amount;
  }
  const none = o.useCases.find((u) => u.key === "none");
  const unByMonth = (none?.byMonth ?? months.map(() => 0)).map(whole);
  const last = months.length - 1;

  return {
    version: 1,
    tenant,
    asOf,
    currency: o.currency,
    months,
    spend: {
      byMonth: o.byMonth.map(whole),
      total: whole(o.total),
      momPct: momPct(o.byMonth.map(whole)),
      categories: o.categories.map((c) => series(c.label, c.byMonth)),
      services: o.tools.map((t) => ({ ...series(t.label, t.byMonth), vendor: t.vendor, category: o.categories.find((c) => c.kind === t.kind)!.label })),
      costCenters: o.costCenters.map((c) => series(c.label, c.byMonth)),
      useCases: o.useCases.map((u) => series(u.label, u.byMonth)),
    },
    unattributed: {
      byMonth: unByMonth,
      total: whole(none?.total ?? 0),
      sharePct: pct(none?.total ?? 0, o.total),
      latestSharePct: pct(none?.byMonth[last] ?? 0, o.byMonth[last]),
      billingKeys: [...keys.values()]
        .map((k) => ({ ...k, byMonth: k.byMonth.map(whole), total: whole(k.byMonth.reduce((a, b) => a + b, 0)) }))
        .sort((a, b) => b.total - a.total || a.service.localeCompare(b.service) || a.label.localeCompare(b.label)),
    },
    useCases: digestUseCases,
    gateDecisions: decisions.map((d) => ({
      useCase: useCases.find((u) => u.id === d.useCaseId)?.title ?? "",
      ref: refs.get(d.useCaseId) ?? "",
      from: d.from,
      to: d.to,
      decision: d.decision,
      decidedAt: d.decidedAt,
      note: d.note.slice(0, 300),
    })),
    counts: {
      liveUseCases: useCases.filter((u) => u.stage !== "retired").length,
      activeAgents: agents.filter((a) => a.status === "active").length,
      services: o.tools.length,
      // Counted as the unattributed-spend alert counts them (src/lib/spend.ts).
      unmappedBillingKeysWithSpend: unattributedKeys(lines, o.months[last]).length,
    },
    unconverted: o.unconverted.map((u) => ({ ...u, month: u.month.slice(0, 7) })),
  };
}

/** sha256 of the digest's JSON. Key order is fixed by construction above. */
export function digestHash(digest: LedgerDigest): string {
  return createHash("sha256").update(JSON.stringify(digest)).digest("hex");
}

// Findings ---------------------------------------------------------------

export const KINDS = ["trend", "risk", "opportunity", "action"] as const;
export type InsightKind = (typeof KINDS)[number];
export const SEVERITIES = ["low", "medium", "high"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  id: string;
  kind: Exclude<InsightKind, "action">;
  severity: Severity;
  title: string;
  /** One or two sentences, numbers formatted as the AI text should cite them. */
  text: string;
  evidenceLink: string;
  /** What a person could do about it; used for the rules-only analysis. */
  action?: string;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthLabel = (m: string) => `${MONTH_NAMES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const shortMonth = (m: string) => MONTH_NAMES[Number(m.slice(5, 7)) - 1];
const n = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 0 });
const signed = (p: number) => `${p >= 0 ? "+" : "−"}${Math.abs(p)}%`;

/** Rule-based findings: facts the AI text must agree with. Deterministic. */
export function deterministicFindings(d: LedgerDigest): Finding[] {
  const out: Finding[] = [];
  const cur = d.currency;
  const money = (v: number) => `${cur} ${n(v)}`;
  const L = d.months.length - 1;
  const latest = shortMonth(d.months[L]);
  const prev = L > 0 ? shortMonth(d.months[L - 1]) : "";
  const first = shortMonth(d.months[0]);
  const ucLink = (ref: string) => `use-case:${ref}`;

  // 1. Total spend and its month-on-month change.
  if (d.spend.total > 0) {
    const m = d.spend.momPct;
    out.push({
      id: "spend-total",
      kind: "trend",
      severity: m !== null && m >= 15 ? "medium" : "low",
      title: "Total AI spend",
      text:
        `AI spend was ${money(d.spend.byMonth[L])} in ${latest}` +
        (m !== null ? `, ${signed(m)} on ${prev} (${money(d.spend.byMonth[L - 1])})` : "") +
        `, and ${money(d.spend.total)} over ${d.months.length} months (${first}–${latest}).`,
      evidenceLink: "/spend",
    });
  }

  // 2. The service that grew the most between the first and latest month.
  const grew = d.spend.services
    .map((s) => ({ s, delta: s.byMonth[L] - s.byMonth[0] }))
    .filter((x) => x.delta > 0)
    .sort((a, b) => b.delta - a.delta || a.s.label.localeCompare(b.s.label))[0];
  if (grew) {
    const from = grew.s.byMonth[0];
    const growth = from > 0 ? Math.round((grew.s.byMonth[L] / from) * 10) / 10 : null;
    out.push({
      id: "growth-largest",
      kind: "trend",
      severity: grew.delta >= d.spend.byMonth[L] * 0.15 ? "medium" : "low",
      title: `Largest increase: ${grew.s.label}`,
      text:
        `${grew.s.label} went from ${money(from)} in ${first} to ${money(grew.s.byMonth[L])} in ${latest}` +
        (growth ? ` (${growth}×)` : "") +
        `, up ${money(grew.delta)} a month: the largest increase of any service. It is ${pct(grew.s.byMonth[L], d.spend.byMonth[L])}% of ${latest} spend.`,
      evidenceLink: "/spend",
    });
  }

  // 3. The largest category in the latest month.
  const topCat = [...d.spend.categories].sort((a, b) => b.byMonth[L] - a.byMonth[L])[0];
  if (topCat && d.spend.byMonth[L] > 0) {
    out.push({
      id: "category-largest",
      kind: "trend",
      severity: "low",
      title: `Largest category: ${topCat.label}`,
      text: `${topCat.label} were ${money(topCat.byMonth[L])} in ${latest}, ${pct(topCat.byMonth[L], d.spend.byMonth[L])}% of spend` +
        (topCat.momPct !== null ? ` (${signed(topCat.momPct)} on ${prev}).` : "."),
      evidenceLink: "/spend",
    });
  }

  // 4. Spend that no use case answers for.
  if (d.unattributed.total > 0) {
    const share = d.unattributed.sharePct;
    const keys = d.unattributed.billingKeys.filter((k) => k.byMonth[L] > 0);
    const keyCount = d.counts.unmappedBillingKeysWithSpend;
    out.push({
      id: "unattributed",
      kind: "risk",
      severity: share >= 25 ? "high" : share >= 10 ? "medium" : "low",
      title: "Spend not attributed to a use case",
      text:
        `${money(d.unattributed.total)} (${share}%) of spend over ${d.months.length} months has no use case, ` +
        `${money(d.unattributed.byMonth[L])} (${d.unattributed.latestSharePct}%) in ${latest}, ` +
        `from ${keyCount} billing key${keyCount === 1 ? "" : "s"}. ` +
        `Largest in ${latest}: ${[...keys].sort((a, b) => b.byMonth[L] - a.byMonth[L]).slice(0, 3).map((k) => `${k.service} (${money(k.byMonth[L])})`).join(", ")}.`,
      evidenceLink: "/billing",
      action: "Map the unattributed billing keys to a use case, or record why they stay shared.",
    });
  }

  const live = d.useCases.filter((u) => u.stage !== "retired");

  // 5. Claimed against measured hours, all use cases measured in the latest month.
  const measuredNow = live
    .map((u) => ({ u, m: u.measured.find((x) => x.month === d.months[L] && x.hours !== null) }))
    .filter((x) => x.m && x.u.claimedHoursPerMonth);
  if (measuredNow.length) {
    const measured = measuredNow.reduce((a, x) => a + x.m!.hours!, 0);
    const claimed = measuredNow.reduce((a, x) => a + x.u.claimedHoursPerMonth!, 0);
    const realised = pct(measured, claimed);
    out.push({
      id: "hours-total",
      kind: realised >= 100 ? "opportunity" : "trend",
      severity: realised < 50 ? "high" : realised < 80 ? "medium" : "low",
      title: "Hours saved against hours claimed",
      text: `The ${measuredNow.length} use case${measuredNow.length === 1 ? "" : "s"} measured in ${latest} saved ${n(measured)} hours, against ${n(claimed)} hours a month claimed at intake (${realised}%).`,
      evidenceLink: "/report",
    });
  }

  // 6. Measured hours below the claim, latest measured month.
  for (const u of live) {
    const m = [...u.measured].reverse().find((x) => x.hours !== null);
    if (!u.claimedHoursPerMonth || !m) continue;
    const realised = pct(m.hours!, u.claimedHoursPerMonth);
    if (realised >= 100) continue;
    out.push({
      id: `below-claim:${u.ref}`,
      kind: "risk",
      severity: realised < 50 ? "high" : realised < 80 ? "medium" : "low",
      title: `Below its claim: ${u.title}`,
      text: `${n(m.hours!)} hours saved measured in ${shortMonth(m.month)} against ${n(u.claimedHoursPerMonth)} hours a month claimed at intake (${realised}%).`,
      evidenceLink: ucLink(u.ref),
      action: `Revisit the claimed benefit of ${u.title}, or find out what holds it back.`,
    });
  }

  // 7. Cost per hour saved, first against latest measured month.
  for (const u of live) {
    if (u.costPerHourSaved.length < 2) continue;
    const a = u.costPerHourSaved[0];
    const b = u.costPerHourSaved[u.costPerHourSaved.length - 1];
    const change = pct(b.value - a.value, a.value);
    if (change === 0) continue;
    out.push({
      id: `cost-per-hour:${u.ref}`,
      kind: change > 0 ? "risk" : "opportunity",
      severity: change >= 50 ? "high" : change >= 15 ? "medium" : "low",
      title: `Cost per hour saved ${change > 0 ? "rising" : "falling"}: ${u.title}`,
      text: `${money(a.value)} per hour saved in ${shortMonth(a.month)}, ${money(b.value)} in ${shortMonth(b.month)} (${signed(change)}).`,
      evidenceLink: ucLink(u.ref),
      action: change > 0 ? `Find out why ${u.title} costs more per hour saved.` : undefined,
    });
  }

  // 8. Evaluations: missing past intake, or older than 90 days.
  for (const u of live) {
    if (u.stage === "intake") continue;
    const newest = u.evaluations[u.evaluations.length - 1];
    if (!newest) {
      out.push({
        id: `no-evaluation:${u.ref}`,
        kind: "risk",
        severity: u.stage === "pilot" ? "medium" : "high",
        title: `No evaluation: ${u.title}`,
        text: `${u.title} is in ${STAGE_LABELS[u.stage].toLowerCase()} with no evaluation recorded; the next gate needs one.`,
        evidenceLink: ucLink(u.ref),
        action: `Record an evaluation for ${u.title}.`,
      });
    } else if (newest.ageDays > 90) {
      out.push({
        id: `stale-evaluation:${u.ref}`,
        kind: "risk",
        severity: u.stage === "scale" || u.stage === "controlled_production" ? "high" : "medium",
        title: `Evaluation out of date: ${u.title}`,
        text: `The latest evaluation of ${u.title} is ${newest.ageDays} days old (${newest.runAt}); the scale gate asks for one within 90 days.`,
        evidenceLink: ucLink(u.ref),
        action: `Re-run the evaluation of ${u.title}.`,
      });
    }
  }

  // 8b. Recent evaluation scores below 70%, lowest first.
  const low = live
    .flatMap((u) => u.evaluations.filter((e) => e.ageDays <= 90 && e.scorePct !== null && e.scorePct < 70).map((e) => ({ u, e })))
    .sort((a, b) => a.e.scorePct! - b.e.scorePct! || a.e.name.localeCompare(b.e.name));
  for (const { u, e } of low) {
    out.push({
      id: `low-score:${u.ref}:${slug(e.name)}`,
      kind: "risk",
      severity: e.scorePct! < 50 ? "high" : "medium",
      title: `Low evaluation score: ${u.title}`,
      text: `“${e.name}” scored ${e.scorePct}% on ${e.runAt} (${e.dataset}).`,
      evidenceLink: ucLink(u.ref),
      action: `Find out what holds “${e.name}” of ${u.title} back and set a target.`,
    });
  }

  // 9. Gate rejections in the last 90 days.
  const asOf = Date.parse(`${d.asOf}T00:00:00Z`);
  for (const g of d.gateDecisions) {
    if (g.decision !== "rejected" || asOf - Date.parse(`${g.decidedAt}T00:00:00Z`) > 90 * 86_400_000) continue;
    out.push({
      id: `gate-rejected:${g.ref}`,
      kind: "risk",
      severity: "medium",
      title: `Gate rejected: ${g.useCase}`,
      text: `The gate from ${STAGE_LABELS[g.from].toLowerCase()} to ${STAGE_LABELS[g.to].toLowerCase()} was rejected on ${g.decidedAt}` +
        (g.note ? `: “${g.note.replace(/\.$/, "")}”.` : "."),
      evidenceLink: ucLink(g.ref),
      action: `Close what the rejected gate of ${g.useCase} asked for, then bring it back.`,
    });
  }

  // 10. Retired use cases still billed after the month they were retired.
  for (const u of d.useCases.filter((x) => x.stage === "retired")) {
    const retiredAt = [...d.gateDecisions].reverse().find((g) => g.ref === u.ref && g.to === "retired" && g.decision === "approved");
    if (!retiredAt) continue;
    const after = d.months.findIndex((m) => m > retiredAt.decidedAt.slice(0, 7));
    const billed = after < 0 ? 0 : u.costByMonth.slice(after).reduce((a, b) => a + b, 0);
    if (billed > 0) {
      out.push({
        id: `retired-billed:${u.ref}`,
        kind: "risk",
        severity: "medium",
        title: `Retired but still billed: ${u.title}`,
        text: `${u.title} was retired on ${retiredAt.decidedAt} and has cost ${money(billed)} since.`,
        evidenceLink: "/billing",
        action: `Cancel what ${u.title} still pays for.`,
      });
    }
  }

  return out;
}

// Analysis -----------------------------------------------------------------

export const insightItemSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(1000),
  kind: z.enum(KINDS),
  severity: z.enum(SEVERITIES),
  evidenceLink: z.string().min(1).max(300),
});
export type InsightItem = z.infer<typeof insightItemSchema>;

export const actionSchema = z.object({
  text: z.string().min(1).max(500),
  evidenceLink: z.string().min(1).max(300),
});
export type SuggestedAction = z.infer<typeof actionSchema>;

export const analysisSchema = z.object({
  headline: z.string().min(1).max(400),
  insights: z.array(insightItemSchema).min(3).max(6),
  actions: z.array(actionSchema).length(3),
});
export type Analysis = z.infer<typeof analysisSchema>;

export interface AnalysisResult {
  analysis: Analysis;
  model: string;
  source: "claude" | "rules";
  digestHash: string;
  /** Things to know about this result, e.g. a body over 60 words. */
  warnings: string[];
}

/** App paths an insight may point to: fixed pages plus one per use case. */
export function evidenceTargets(d: LedgerDigest): string[] {
  return ["/spend", "/billing", "/report", "/inventory", ...d.useCases.map((u) => `use-case:${u.ref}`)];
}

/** "use-case:<ref>" → "/use-cases/<id>"; paths pass through; unknown → /inventory. */
export function resolveEvidence(link: string, idByRef: Map<string, string>): string {
  if (link.startsWith("use-case:")) {
    const id = idByRef.get(link.slice("use-case:".length));
    return id ? `/use-cases/${id}` : "/inventory";
  }
  return link.startsWith("/") && !link.startsWith("//") ? link : "/inventory";
}

/** Live use-case refs to ids, computed as ledgerDigest does. */
export async function useCaseRefs(sql: Sql): Promise<Map<string, string>> {
  const rows = await sql.query<{ id: string; title: string }>("select id, title from logbog.use_cases order by created_at, title");
  const out = new Map<string, string>();
  for (const r of rows) {
    let ref = slug(r.title);
    for (let i = 2; out.has(ref); i++) ref = `${slug(r.title)}-${i}`;
    out.set(ref, r.id);
  }
  return out;
}

export const CLAUDE_MODEL = "claude-opus-5-5";
const API_URL = "https://api.anthropic.com/v1/messages";

const SYSTEM = `You write the monthly AI-operations briefing for a company's managers, from its AI ledger: what each AI service costs, which use case it pays for, what benefit was claimed and measured, which stage gates were passed, and which evaluations exist.

You get two inputs:
- DIGEST: metadata about the ledger as JSON. Amounts are whole units of the reporting currency; percentages are whole numbers; the latest month runs to the "asOf" day.
- FINDINGS: facts computed in code from the same digest. They are correct. Your text must agree with them.

Write plain English for a manager who will not read tables. No jargon, no hype, no hedging filler.

Numbers:
- Use only numbers that appear in FINDINGS or DIGEST, written the same way (e.g. "DKK 9,045", "23%", "49 hours"). Prefer the numbers in FINDINGS.
- Do not compute new numbers: no sums, differences, ratios, averages, forecasts or rounding of your own. If a number you want is not in the inputs, say it in words instead.
- Never invent tools, use cases, people, dates or amounts.

Output:
- headline: one sentence, the single most important thing this month.
- insights: 3 to 6, most important first. Each has a title (under 10 words), a body of at most 60 words that cites at least one number, a kind (trend: what changed; risk: what could go wrong or is unproven; opportunity: where value is or could be; action: a decision someone should take), a severity (low, medium, high), and evidenceLink: the page where the reader can check it, from the allowed list.
- actions: exactly 3 concrete next steps, each one sentence that says who or what it concerns, with an evidenceLink.
Do not repeat a finding word for word: explain what it means and why it matters together with the others.`;

function outputSchema(targets: string[]): Record<string, unknown> {
  const link = { type: "string", enum: targets };
  return {
    type: "object",
    properties: {
      headline: { type: "string" },
      insights: {
        type: "array",
        items: {
          type: "object",
          properties: {
            title: { type: "string" },
            body: { type: "string" },
            kind: { type: "string", enum: [...KINDS] },
            severity: { type: "string", enum: [...SEVERITIES] },
            evidenceLink: link,
          },
          required: ["title", "body", "kind", "severity", "evidenceLink"],
          additionalProperties: false,
        },
      },
      actions: {
        type: "array",
        items: {
          type: "object",
          properties: { text: { type: "string" }, evidenceLink: link },
          required: ["text", "evidenceLink"],
          additionalProperties: false,
        },
      },
    },
    required: ["headline", "insights", "actions"],
    additionalProperties: false,
  };
}

/** The Messages API request body. Exported for tests and --dry-run. */
export function claudeRequest(digest: LedgerDigest, findings: Finding[]): Record<string, unknown> {
  const findingsText = findings.map((f) => `- [${f.kind}, ${f.severity}] ${f.title}: ${f.text} (evidence: ${f.evidenceLink})`).join("\n");
  return {
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    // Opus 5.5 always thinks adaptively; effort is the only control and
    // defaults to medium there. High: the numbers have to be right.
    output_config: { effort: "high", format: { type: "json_schema", schema: outputSchema(evidenceTargets(digest)) } },
    // On a safety decline, re-run on Anthropic's recommended fallback model.
    fallbacks: "default",
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: `DIGEST:\n${JSON.stringify(digest)}\n\nFINDINGS:\n${findingsText || "(none)"}\n\nAllowed evidenceLink values: ${evidenceTargets(digest).join(", ")}`,
      },
    ],
  };
}

const responseSchema = z.object({
  model: z.string(),
  stop_reason: z.string().nullable(),
  stop_details: z.object({ category: z.string().nullable().optional() }).nullable().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() }).loose()),
});

/** Asks Claude for the analysis. `fetch` is injected, as for the importers. */
export async function analyzeWithClaude(
  digest: LedgerDigest,
  findings: Finding[],
  opts: { apiKey: string; fetch: FetchLike },
): Promise<AnalysisResult> {
  const res = await opts.fetch(API_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": opts.apiKey,
      "anthropic-version": "2026-10-21",
      "anthropic-beta": "server-side-fallback-2026-07-01",
      "user-agent": "Logbog/0.1",
    },
    body: JSON.stringify(claudeRequest(digest, findings)),
  });
  if (!res.ok) throw new Error(`api.anthropic.com answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = responseSchema.parse(await res.json());
  if (body.stop_reason === "refusal") {
    throw new Error(`Claude declined the request${body.stop_details?.category ? ` (${body.stop_details.category})` : ""}`);
  }
  if (body.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off at max_tokens");
  const text = body.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Claude's answer had no text block");
  const parsed = analysisSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`Claude's answer did not match the schema: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`);
  const { analysis, warnings } = tidy(parsed.data, digest);
  return { analysis, model: body.model, source: "claude", digestHash: digestHash(digest), warnings };
}

/** Points unknown evidence links at /inventory and notes overlong bodies. */
function tidy(a: Analysis, digest: LedgerDigest): { analysis: Analysis; warnings: string[] } {
  const targets = new Set(evidenceTargets(digest));
  const warnings: string[] = [];
  const fix = (l: string) => {
    if (targets.has(l)) return l;
    warnings.push(`evidence link ${l} is not a known page; replaced by /inventory`);
    return "/inventory";
  };
  for (const i of a.insights) {
    const words = i.body.trim().split(/\s+/).length;
    if (words > 60) warnings.push(`"${i.title}" is ${words} words (limit 60)`);
  }
  return {
    analysis: {
      headline: a.headline,
      insights: a.insights.map((i) => ({ ...i, evidenceLink: fix(i.evidenceLink) })),
      actions: a.actions.map((x) => ({ ...x, evidenceLink: fix(x.evidenceLink) })),
    },
    warnings,
  };
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** The analysis without a model: the findings themselves, most severe first. */
export function rulesOnlyAnalysis(digest: LedgerDigest, findings: Finding[]): AnalysisResult {
  const ranked = [...findings].sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  const actions = ranked
    .filter((f) => f.action)
    .slice(0, 3)
    .map((f) => ({ text: f.action!, evidenceLink: f.evidenceLink }));
  return {
    analysis: {
      // The most severe finding's first sentence.
      headline: ranked[0] ? ranked[0].text.split(/(?<=[.!?])\s/)[0] : "Nothing in the ledger stands out this month.",
      insights: ranked.slice(0, 6).map((f) => ({ title: f.title, body: f.text, kind: f.kind, severity: f.severity, evidenceLink: f.evidenceLink })),
      actions,
    },
    model: "rule-based findings (no model)",
    source: "rules",
    digestHash: digestHash(digest),
    warnings: [],
  };
}

// Number check ---------------------------------------------------------------

const MONTH_RE =
  "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t|tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\b\\.?";
// "14 Oct 2026", "Oct 14, 2026", "May–Oct", "2026-10-14", "2026": dates, not figures.
const DATE_PATTERNS = [
  /\b\d{4}-\d{2}(?:-\d{2})?\b/g,
  new RegExp(
    `\\b(?:\\d{1,2}\\s+)?${MONTH_RE}(?:\\s+\\d{1,2}(?:st|nd|rd|th)?(?=,|\\s+\\d{4}))?(?:\\s*[–-]\\s*${MONTH_RE})?(?:,?\\s+\\d{4})?`,
    "g",
  ),
  /\b(?:19|20)\d{2}\b/g,
];
const NUMBER_RE = /(?<![A-Za-z0-9_.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![0-9])|(?<![A-Za-z0-9_.,])\d+(?:\.\d+)?(?![0-9])/g;

/** Numbers in a text, ignoring dates and the digits inside names (e.g. "Microsoft 365"). */
export function numbersIn(text: string, names: string[] = []): number[] {
  let t = text;
  for (const name of [...names].sort((a, b) => b.length - a.length)) if (/\d/.test(name)) t = t.split(name).join(" ");
  for (const re of DATE_PATTERNS) t = t.replace(re, " ");
  return [...t.matchAll(NUMBER_RE)].map((m) => Number(m[0].replace(/,/g, "")));
}

function digestNames(d: LedgerDigest): string[] {
  return [
    d.tenant,
    ...d.spend.services.map((s) => s.label),
    ...d.spend.costCenters.map((s) => s.label),
    ...d.unattributed.billingKeys.map((k) => k.label),
    ...d.useCases.flatMap((u) => [u.title, ...u.agents.flatMap((a) => [a.name, a.model]), ...u.evaluations.map((e) => e.name)]),
  ];
}

function digestNumbers(value: unknown, names: string[], into: Set<number>): Set<number> {
  if (typeof value === "number") into.add(Math.abs(value));
  else if (typeof value === "string") for (const x of numbersIn(value, names)) into.add(x);
  else if (Array.isArray(value)) for (const v of value) digestNumbers(v, names, into);
  else if (value && typeof value === "object") for (const v of Object.values(value)) digestNumbers(v, names, into);
  return into;
}

export interface NumberCheck {
  /** Numbers cited in the headline, insights and actions. */
  total: number;
  /** Of those, found in the rule-based findings. */
  inFindings: number;
  /** Not in the findings but in the digest. */
  inDigestOnly: number;
  /** In neither: invented or computed. */
  unmatched: string[];
}

/** Every number the analysis cites, looked up in the findings, then the digest. */
export function checkNumbers(a: Analysis, findings: Finding[], digest: LedgerDigest): NumberCheck {
  const names = digestNames(digest);
  const fromFindings = new Set(findings.flatMap((f) => [...numbersIn(f.title, names), ...numbersIn(f.text, names)]));
  const fromDigest = digestNumbers(digest, names, new Set());
  const texts = [a.headline, ...a.insights.flatMap((i) => [i.title, i.body]), ...a.actions.map((x) => x.text)];
  const result: NumberCheck = { total: 0, inFindings: 0, inDigestOnly: 0, unmatched: [] };
  for (const t of texts) {
    for (const x of numbersIn(t, names)) {
      result.total++;
      if (fromFindings.has(x)) result.inFindings++;
      else if (fromDigest.has(x)) result.inDigestOnly++;
      else result.unmatched.push(String(x));
    }
  }
  return result;
}

// Storage ----------------------------------------------------------------------

export interface StoredInsights {
  id: string;
  generatedAt: string;
  model: string;
  source: "claude" | "rules";
  headline: string;
  insights: InsightItem[];
  actions: SuggestedAction[];
  digestHash: string;
}

/** Writes one analysis for the tenant of the asTenant (or asSystem) transaction. */
export async function storeInsights(sql: Sql, tenantId: string, r: AnalysisResult, generatedAt: Date): Promise<string> {
  const [row] = await sql.query<{ id: string }>(
    `insert into logbog.insights (tenant_id, generated_at, model, source, headline, items, digest_hash)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [
      tenantId,
      generatedAt.toISOString(),
      r.model,
      r.source,
      r.analysis.headline,
      JSON.stringify({ insights: r.analysis.insights, actions: r.analysis.actions }),
      r.digestHash,
    ],
  );
  return row.id;
}

export async function latestInsights(sql: Sql): Promise<StoredInsights | null> {
  const [row] = await sql.query<{
    id: string;
    generatedAt: string;
    model: string;
    source: "claude" | "rules";
    headline: string;
    items: { insights?: InsightItem[]; actions?: SuggestedAction[] };
    digestHash: string;
  }>(
    `select id, to_char(generated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as "generatedAt", model, source,
            headline, items, digest_hash as "digestHash"
       from logbog.insights order by generated_at desc, id limit 1`,
  );
  if (!row) return null;
  return { ...row, insights: row.items.insights ?? [], actions: row.items.actions ?? [] };
}

/** A checked-in analysis (e.g. src/lib/insights-northwind.json). */
export const insightsFileSchema = z.object({
  tenant: z.string(),
  generatedAt: z.iso.datetime(),
  model: z.string().min(1),
  source: z.enum(["claude", "rules"]),
  digestHash: z.string(),
  headline: z.string(),
  insights: z.array(insightItemSchema),
  actions: z.array(actionSchema),
});
export type InsightsFile = z.infer<typeof insightsFileSchema>;

export function toInsightsFile(tenant: string, r: AnalysisResult, generatedAt: Date): InsightsFile {
  return {
    tenant,
    generatedAt: generatedAt.toISOString(),
    model: r.model,
    source: r.source,
    digestHash: r.digestHash,
    headline: r.analysis.headline,
    insights: r.analysis.insights,
    actions: r.analysis.actions,
  };
}

/**
 * Stores a checked-in analysis for a tenant, for the seed and demo mode (no
 * network at start). `sql` may be asSystem's: tenant_id is given explicitly.
 */
export async function seedInsights(sql: Sql, tenantId: string, json: unknown): Promise<string> {
  const f = insightsFileSchema.parse(json);
  return storeInsights(
    sql,
    tenantId,
    {
      analysis: { headline: f.headline, insights: f.insights, actions: f.actions },
      model: f.model,
      source: f.source,
      digestHash: f.digestHash,
      warnings: [],
    },
    new Date(f.generatedAt),
  );
}
