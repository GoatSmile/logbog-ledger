import type { Metadata } from "next";
import Link from "next/link";

import { AUTHOR } from "@/components/Author";
import { HideOn } from "@/components/HideOn";
import { countBy } from "@/lib/alerts";
import { appNow } from "@/lib/clock";
import { asTenant, getDriver } from "@/lib/db";
import { demoEnabled } from "@/lib/demo";
import { tenantName, tenantNotice } from "@/lib/ledger";
import { requestAlerts } from "@/lib/request-alerts";
import { demoProfile } from "@/lib/demo-profile";
import { currentContext } from "@/lib/session";

import "./globals.css";

// Every page depends on the signed-in member; nothing is prerendered.
export const dynamic = "force-dynamic";

const TITLE = "Logbog: what does your AI cost, and is it paying off?";
const DESCRIPTION = demoProfile().description;

// No metadataBase: Next.js takes the deployment's own URL on Vercel
// (VERCEL_BRANCH_URL / VERCEL_URL) and localhost elsewhere, which is what a
// preview link needs. The image comes from app/opengraph-image.tsx.
export const metadata: Metadata = {
  title: { default: TITLE, template: "%s · Logbog" },
  description: DESCRIPTION,
  applicationName: "Logbog",
  authors: [{ name: AUTHOR.name, url: AUTHOR.siteHref }],
  openGraph: { type: "website", siteName: "Logbog", title: TITLE, description: DESCRIPTION, locale: "en_GB" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
  // The demo is public on the production address so link previews and MCP
  // connectors reach it, but it is a demo, not something to index.
  ...(demoEnabled() && { robots: { index: false, follow: false } }),
};

/** The demo's story (src/lib/demo-profile.ts): the illustrative tenant gets a short banner; any other shows its own notice. */
const PROFILE = demoProfile();

const navLink = "shrink-0 text-sm hover:underline";
const moreLink = "shrink-0 text-xs text-[var(--muted)] hover:text-[var(--fg)] hover:underline";
const footLink = "underline hover:text-[var(--fg)]";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const ctx = await currentContext();
  const demo = demoEnabled();
  const { tenant, notice } = ctx
    ? await asTenant(await getDriver(), ctx, async (sql) => ({
        tenant: await tenantName(sql),
        notice: await tenantNotice(sql),
      }))
    : { tenant: null, notice: "" };
  const banner = notice && tenant === PROFILE.tenant ? PROFILE.banner : notice;
  const alerts = ctx ? countBy(await requestAlerts(ctx, appNow())) : null;
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col font-sans antialiased">
        <header className="border-b border-[var(--line)] print:hidden">
          <div className="mx-auto max-w-6xl space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Link href={ctx ? "/overview" : demo ? "/demo" : "/"} className="font-semibold tracking-tight">
                Logbog
              </Link>
              {demo && (
                <span className="rounded border border-[var(--line)] px-1.5 py-0.5 text-xs text-[var(--muted)]">
                  read-only demo
                </span>
              )}
              <span className="ml-auto flex flex-wrap items-center gap-x-3 text-sm">
                <HideOn paths={["/demo"]}>
                  {ctx ? (
                    <span className="text-[var(--muted)]">
                      {tenant} ·{" "}
                      <Link href={demo ? "/demo" : "/dev-login"} className="underline hover:text-[var(--fg)]">
                        switch
                      </Link>
                    </span>
                  ) : (
                    demo && (
                      <Link href="/demo" className="hover:underline">
                        Open the demo
                      </Link>
                    )
                  )}
                </HideOn>
                <Link href="/about" className="hover:underline">
                  About
                </Link>
              </span>
            </div>
            {ctx && (
              <HideOn paths={["/demo"]}>
                <nav aria-label="Main" className="flex flex-wrap items-baseline gap-x-4 gap-y-1 sm:gap-x-5">
                  <Link href="/overview" className={navLink}>
                    Overview
                  </Link>
                  <Link href="/alerts" className={navLink}>
                    Alerts
                    {alerts && alerts.critical + alerts.warning > 0 && (
                      <span
                        className="ml-1 rounded-full border border-[var(--line)] px-1.5 text-xs tabular-nums"
                        aria-label={`${alerts.critical} critical, ${alerts.warning} warnings`}
                      >
                        {alerts.critical > 0 ? `${alerts.critical}!` : alerts.warning}
                      </span>
                    )}
                  </Link>
                  <Link href="/inventory" className={navLink}>
                    Use cases
                  </Link>
                  {!demo && (
                    <Link href="/intake" className={navLink}>
                      New use case
                    </Link>
                  )}
                  <Link href="/spend" className={navLink}>
                    Spend
                  </Link>
                  <Link href="/report" className={navLink}>
                    Report
                  </Link>
                  {/* The secondary pages: a muted group that wraps to its own row on a phone. No JavaScript. */}
                  <span className="flex basis-full flex-wrap items-baseline gap-x-3 gap-y-1 sm:ml-auto sm:basis-auto">
                    <span className="text-xs text-[var(--muted)]">More:</span>
                    <Link href="/map" className={moreLink}>
                      Map
                    </Link>
                    <Link href="/insights" className={moreLink}>
                      Insights
                    </Link>
                    <Link href="/sources" className={moreLink}>
                      Sources
                    </Link>
                    <Link href="/billing" className={moreLink}>
                      Billing keys
                    </Link>
                    {!demo && (
                      <Link href="/tokens" className={moreLink}>
                        Tokens
                      </Link>
                    )}
                  </span>
                </nav>
              </HideOn>
            )}
          </div>
        </header>
        {banner && (
          <HideOn paths={["/demo"]}>
            <div className="border-b border-[var(--line)] bg-[var(--card)]">
              <p className="mx-auto max-w-6xl px-4 py-2 text-sm text-[var(--muted)]">{banner}</p>
            </div>
          </HideOn>
        )}
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
        <footer className="border-t border-[var(--line)] print:hidden">
          <p className="mx-auto max-w-6xl px-4 py-4 text-sm text-[var(--muted)]">
            {demo ? PROFILE.footer : <>Logbog · {AUTHOR.name}</>} ·{" "}
            <a href={`mailto:${AUTHOR.email}`} className={footLink}>
              {AUTHOR.email}
            </a>{" "}
            ·{" "}
            <Link href="/about" className={footLink}>
              About
            </Link>
          </p>
        </footer>
      </body>
    </html>
  );
}
