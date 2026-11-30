import type { Metadata } from "next";

import { asTenant, getDriver } from "@/lib/db";
import { tenantName } from "@/lib/ledger";
import { requireContext } from "@/lib/session";
import { dataSources, SOURCE_LABELS, type SourceKind } from "@/lib/sources";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Sources" };

const BADGE: Record<SourceKind, string> = {
  api: "border-[var(--accent)] text-[var(--accent)]",
  invoice: "border-[var(--line)] text-[var(--fg)]",
  sample: "border-dashed border-[var(--muted)] text-[var(--muted)]",
};

/** One plain sentence per kind of source, for the cards. */
const MEANING: Record<SourceKind, string> = {
  api: "Read from the vendor's billing API.",
  invoice: "Typed in from the invoice.",
  sample: "My estimate, not a real bill.",
};

function Badge({ kind }: { kind: SourceKind }) {
  return (
    <span className={`inline-block rounded border px-1.5 py-0.5 text-xs whitespace-nowrap ${BADGE[kind]}`}>
      {SOURCE_LABELS[kind]}
    </span>
  );
}

const monthLabel = (ym: string) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

const money = (n: number, currency: string) => `${currency} ${Math.round(n).toLocaleString("en-GB")}`;

export default async function SourcesPage() {
  const ctx = await requireContext();
  const { tenant, s } = await asTenant(await getDriver(), ctx, async (sql) => ({
    tenant: await tenantName(sql),
    s: await dataSources(sql),
  }));
  const total = s.amounts.api + s.amounts.invoice + s.amounts.sample;
  const allSample = s.services.length > 0 && s.services.every((svc) => svc.kinds.length === 1 && svc.kinds[0] === "sample");
  const kinds = (["api", "invoice", "sample"] as const).filter((k) => s.lineCounts[k] > 0);

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold">Where the numbers come from</h1>
        <p className="text-sm text-[var(--muted)]">{tenant}</p>
        <p className="max-w-3xl">Every amount shows its source: a vendor&apos;s billing API, an invoice, or an estimate.</p>
      </div>

      {s.services.length === 0 ? (
        <p className="text-sm text-[var(--muted)]">No cost recorded yet.</p>
      ) : allSample ? (
        <p className="max-w-3xl rounded border border-dashed border-[var(--line)] bg-[var(--card)] p-4">
          Every figure for this company is my estimate from public information, not a real bill.
        </p>
      ) : (
        <>
          <section className="space-y-2">
            <h2 className="text-lg font-semibold">Share of the bill</h2>
            <div className="grid gap-3 sm:grid-cols-3">
              {kinds.map((k) => (
                <div key={k} className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
                  <Badge kind={k} />
                  <div className="mt-2 text-2xl font-semibold tabular-nums">
                    {total ? `${Math.round((s.amounts[k] / total) * 100)}%` : "–"}
                  </div>
                  <div className="text-sm tabular-nums">{money(s.amounts[k], s.currency)}</div>
                  <div className="mt-1 text-xs text-[var(--muted)]">{MEANING[k]}</div>
                </div>
              ))}
            </div>
            {s.unconvertedLines > 0 && (
              <p className="text-xs text-[var(--muted)]">
                {s.unconvertedLines} cost {s.unconvertedLines === 1 ? "line has" : "lines have"} no exchange rate yet and
                are left out.
              </p>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="text-lg font-semibold">By service</h2>
            <div className="space-y-3">
              {s.services.map((svc) => (
                <article key={svc.service} className="rounded border border-[var(--line)] bg-[var(--card)] p-4">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <h3 className="font-medium">{svc.service}</h3>
                    <span className="flex gap-1">
                      {svc.kinds.map((k) => (
                        <Badge key={k} kind={k} />
                      ))}
                    </span>
                    <span className="ml-auto text-sm tabular-nums">{money(svc.amount, s.currency)}</span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--muted)]">
                    {monthLabel(svc.months[0])}
                    {svc.months.length > 1 ? ` – ${monthLabel(svc.months[svc.months.length - 1])}` : ""}
                  </p>
                  {svc.fetches.length > 0 && (
                    <details className="mt-2 text-sm">
                      <summary className="cursor-pointer text-[var(--accent)]">Show receipts</summary>
                      <p className="mt-2 text-xs text-[var(--muted)]">
                        Each billing API call is logged: when, what was asked, how many records came back, and a
                        fingerprint of the answer. The answer itself is not kept.
                      </p>
                      <ul className="mt-2 divide-y divide-[var(--line)] border-t border-[var(--line)]">
                        {svc.fetches.map((f) => (
                          <li key={`${f.month}-${f.importer}`} className="space-y-0.5 py-2">
                            <p>
                              <span className="font-medium">{monthLabel(f.month)}</span>
                              <span className="text-[var(--muted)]">
                                {" "}
                                · fetched {f.fetchedAt ? `${f.fetchedAt} UTC` : "–"} ·{" "}
                                {f.records === null ? "–" : f.records.toLocaleString("en-GB")}{" "}
                                {f.records === 1 ? "record" : "records"}
                              </span>
                            </p>
                            <p className="font-mono text-xs break-all text-[var(--muted)]">
                              <span title={f.sha256 ?? undefined}>
                                fingerprint {f.sha256 ? `${f.sha256.slice(0, 12)}…` : "–"}
                              </span>
                              {f.endpoint && <> · {f.endpoint}</>}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </article>
              ))}
            </div>
          </section>

          {s.lineCounts.api > 0 && (
            <section className="max-w-3xl space-y-1 rounded border border-[var(--line)] bg-[var(--card)] p-4">
              <h2 className="text-lg font-semibold">Check it yourself</h2>
              <p className="text-sm">
                On a call, I run the import live next to the vendor&apos;s console. The amount and record count match.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
