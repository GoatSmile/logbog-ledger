import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { AUTHOR } from "@/components/Author";
import { getDriver } from "@/lib/db";
import { contextFromDemoCookie, DEMO_COOKIE, demoChoices, demoEnabled } from "@/lib/demo";
import { demoProfile } from "@/lib/demo-profile";

import { openTenant } from "./actions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Demo" };

const link = "text-[var(--accent)] underline-offset-2 hover:underline";

/** The AI operations duties and the screen that answers each one. */
const DUTIES: { duty: string; screen: string; href: string }[] = [
  { duty: "Own the bill", screen: "Spend", href: "/spend" },
  { duty: "Prove cost against benefit", screen: "Overview", href: "/overview" },
  { duty: "Decide what to keep or drop", screen: "Alerts", href: "/alerts" },
];

/** Opens the illustrative company read-only and goes straight to one of the DUTIES screens. */
async function openExampleAt(formData: FormData): Promise<void> {
  "use server";
  const to = DUTIES.find((d) => d.href === formData.get("to"))?.href;
  const tenant = demoProfile().tenant;
  if (!to || !demoEnabled() || !(await contextFromDemoCookie(await getDriver(), tenant))) redirect("/demo");
  (await cookies()).set(DEMO_COOKIE, tenant, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });
  redirect(to);
}

/** Card copy. An illustrative company carries a notice; a real one does not. */
function describe(notice: string) {
  const p = demoProfile();
  return notice
    ? {
        badge: "Illustrative",
        what: p.exampleWhat,
        button: p.exampleButton,
      }
    : {
        badge: "Real figures",
        what: "My own AI bill, read from the vendors' billing APIs and invoices. Every number shows its source.",
        button: "See the real numbers →",
      };
}

export default async function DemoPage() {
  if (!demoEnabled()) redirect("/login");
  const choices = await demoChoices(await getDriver());
  const profile = demoProfile();
  const hasExample = choices.some((c) => c.tenant === profile.tenant);
  return (
    <div className="max-w-3xl space-y-6">
      <section className="space-y-2">
        <p className="text-sm text-[var(--muted)]">{profile.tagline}</p>
        <h1 className="text-2xl font-semibold sm:text-3xl">What does your AI cost, and is it paying off?</h1>
        <p className="sm:text-lg">
          One ledger for every AI tool and project: the monthly bill, the hours each project promised against the hours
          it saved, and who approved it.
        </p>
      </section>

      <form id="open" action={openTenant} className="grid scroll-mt-4 gap-3 sm:grid-cols-2" aria-label="Pick a company">
        {choices.map((c) => {
          const d = describe(c.notice);
          return (
            <article key={c.tenant} className="flex flex-col gap-2 rounded border border-[var(--line)] bg-[var(--card)] p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-semibold">{c.tenant.replace(/\s*\(illustrative\)$/, "")}</h2>
                <span className="rounded border border-[var(--line)] px-1.5 py-0.5 text-xs text-[var(--muted)]">
                  {d.badge}
                </span>
              </div>
              <p className="text-sm">{d.what}</p>
              <button
                name="tenant"
                value={c.tenant}
                className="mt-auto self-start rounded border border-[var(--accent)] px-3 py-2 text-sm font-medium text-[var(--accent)] hover:bg-[var(--bg)]"
              >
                {d.button}
              </button>
            </article>
          );
        })}
        {choices.length === 0 && <p className="text-sm text-[var(--muted)]">No demo company is loaded on this server.</p>}
      </form>

      {hasExample && (
        <form action={openExampleAt} className="text-sm leading-relaxed">
          <span className="text-[var(--muted)]">{profile.dutiesLead} </span>
          {DUTIES.map((d, i) => (
            <span key={d.href}>
              {i > 0 && <span className="text-[var(--muted)]"> · </span>}
              <span className="whitespace-nowrap">
                {d.duty} →{" "}
                <button name="to" value={d.href} className={`${link} cursor-pointer`}>
                  {d.screen}
                </button>
              </span>
            </span>
          ))}
        </form>
      )}

      <p className="border-t border-[var(--line)] pt-4 text-sm text-[var(--muted)]">
        {AUTHOR.name} · 10+ years running IT and transformation projects, on a foundation in Java development · building
        with AI since 2022 ·{" "}
        <a href={`mailto:${AUTHOR.email}`} className={link}>
          {AUTHOR.email}
        </a>
      </p>
    </div>
  );
}
