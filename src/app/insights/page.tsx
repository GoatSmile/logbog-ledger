import type { Metadata } from "next";
import Link from "next/link";

import { asTenant, getDriver } from "@/lib/db";
import {
  checkNumbers,
  deterministicFindings,
  digestHash,
  KINDS,
  latestInsights,
  ledgerDigest,
  monthLabel,
  resolveEvidence,
  useCaseRefs,
  type InsightKind,
  type Severity,
} from "@/lib/insights";
import { tenantName } from "@/lib/ledger";
import { requireContext } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Insights" };

const KIND_LABELS: Record<InsightKind, string> = {
  trend: "Trend",
  risk: "Risk",
  opportunity: "Opportunity",
  action: "Action",
};
const KIND_HEADINGS: Record<InsightKind, string> = {
  trend: "What changed",
  risk: "Risks",
  opportunity: "Opportunities",
  action: "Decisions to take",
};
// Colour only reinforces the icon and the label; it never carries the meaning alone.
const KIND_COLOURS: Record<InsightKind, string> = {
  trend: "var(--cat-assistant)",
  risk: "var(--cat-other)",
  opportunity: "var(--cat-automation)",
  action: "var(--cat-coding)",
};
const SEVERITY_LABELS: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low" };

function KindIcon({ kind }: { kind: InsightKind }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (kind) {
    case "trend": // a rising line
      return (
        <svg {...common}>
          <path d="M2 12l4-4 3 3 5-6" />
          <path d="M10 5h4v4" />
        </svg>
      );
    case "risk": // a warning triangle
      return (
        <svg {...common}>
          <path d="M8 2l6.5 11.5h-13z" />
          <path d="M8 6.5v3" />
          <path d="M8 11.8v.01" />
        </svg>
      );
    case "opportunity": // a star
      return (
        <svg {...common}>
          <path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" />
        </svg>
      );
    case "action": // an arrow into a target
      return (
        <svg {...common}>
          <circle cx="8" cy="8" r="6" />
          <path d="M5.5 8.2l1.8 1.8 3.3-3.6" />
        </svg>
      );
  }
}

function KindBadge({ kind, severity }: { kind: InsightKind; severity: Severity }) {
  return (
    <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide">
      <span className="flex items-center gap-1.5" style={{ color: KIND_COLOURS[kind] }}>
        <KindIcon kind={kind} />
        {KIND_LABELS[kind]}
      </span>
      <span className="text-[var(--muted)]">· {SEVERITY_LABELS[severity]} severity</span>
    </div>
  );
}

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export default async function InsightsPage() {
  const ctx = await requireContext();
  const { tenant, stored, digest, findings, refs } = await asTenant(await getDriver(), ctx, async (sql) => {
    const stored = await latestInsights(sql);
    // The findings are computed for the day the analysis describes, so the two agree.
    const digest = await ledgerDigest(sql, stored ? new Date(stored.generatedAt) : new Date());
    return {
      tenant: await tenantName(sql),
      stored,
      digest,
      findings: deterministicFindings(digest),
      refs: await useCaseRefs(sql),
    };
  });
  const link = (l: string) => resolveEvidence(l, refs);
  const check = stored ? checkNumbers({ headline: stored.headline, insights: stored.insights, actions: stored.actions }, findings, digest) : null;
  const changed = stored !== null && digestHash(digest) !== stored.digestHash;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Insights</h1>
        <p className="text-sm text-[var(--muted)]">
          {tenant} · {monthLabel(digest.months[0])} – {monthLabel(digest.months[digest.months.length - 1])} · as of {day(`${digest.asOf}T00:00:00Z`)}
        </p>
      </div>

      {!stored ? (
        <p className="rounded border border-dashed border-[var(--line)] bg-[var(--card)] p-6 text-sm">
          No analysis written for this company yet.
        </p>
      ) : (
        <>
          <section className="space-y-3">
            <p className="text-xl font-semibold leading-snug sm:text-2xl">{stored.headline}</p>
            <p className="text-sm text-[var(--muted)]">
              {stored.source === "claude"
                ? "Drafted by AI from the ledger's numbers, reviewed by Nazar."
                : "Worked out by fixed rules from the ledger's numbers."}{" "}
              {check!.unmatched.length === 0
                ? "Each figure it cites appears in the ledger's data."
                : `These figures could not be found in the ledger's data: ${check!.unmatched.join(", ")}.`}
              {changed && " The numbers have changed since it was written."}
            </p>
            <details className="text-xs text-[var(--muted)]">
              <summary className="cursor-pointer">Details</summary>
              <p className="mt-1">
                Written on {day(stored.generatedAt)}
                {stored.source === "claude" ? ` by ${stored.model}` : ""}, from amounts, hours and decisions only.
              </p>
            </details>
          </section>

          {KINDS.filter((k) => stored.insights.some((i) => i.kind === k)).map((k) => (
            <section key={k} className="space-y-3">
              <h2 className="text-lg font-semibold">{KIND_HEADINGS[k]}</h2>
              <div className="grid gap-3 md:grid-cols-2">
                {stored.insights
                  .filter((i) => i.kind === k)
                  .map((i, n) => (
                    <article
                      key={n}
                      className="flex flex-col gap-2 rounded border border-[var(--line)] border-l-4 bg-[var(--card)] p-4"
                      style={{ borderLeftColor: KIND_COLOURS[k] }}
                    >
                      <KindBadge kind={i.kind} severity={i.severity} />
                      <h3 className="font-semibold">{i.title}</h3>
                      <p className="text-sm leading-relaxed">{i.body}</p>
                      <Link href={link(i.evidenceLink)} className="mt-auto self-start text-sm text-[var(--accent)] hover:underline">
                        evidence →
                      </Link>
                    </article>
                  ))}
              </div>
            </section>
          ))}

          {stored.actions.length > 0 && (
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Suggested next steps</h2>
              <ol className="list-decimal space-y-2 pl-6 text-sm">
                {stored.actions.map((a, n) => (
                  <li key={n}>
                    {a.text}{" "}
                    <Link href={link(a.evidenceLink)} className="whitespace-nowrap text-[var(--accent)] hover:underline">
                      evidence →
                    </Link>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">What the numbers say</h2>
        <p className="text-sm text-[var(--muted)]">
          Worked out by fixed rules from the same data, in {digest.currency}.
          {stored && " The analysis above has to agree with them."}
        </p>
        {findings.length === 0 ? (
          <p className="text-sm text-[var(--muted)]">No costs, claimed hours or approvals in these months yet.</p>
        ) : (
          <ul className="divide-y divide-[var(--line)] rounded border border-[var(--line)] bg-[var(--card)]">
            {findings.map((f) => (
              <li key={f.id} className="space-y-1 px-4 py-3 text-sm">
                <KindBadge kind={f.kind} severity={f.severity} />
                <p>
                  <span className="font-medium">{f.title}.</span> {f.text}{" "}
                  <Link href={link(f.evidenceLink)} className="whitespace-nowrap text-[var(--accent)] hover:underline">
                    evidence →
                  </Link>
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
