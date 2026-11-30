import type { Metadata } from "next";
import Link from "next/link";

import { AUTHOR, ContactList } from "@/components/Author";
import { demoEnabled } from "@/lib/demo";
import { demoProfile } from "@/lib/demo-profile";
import { GLOSSARY } from "@/lib/glossary";
import { currentContext } from "@/lib/session";

// Open to everyone, signed in or not, in demo mode and outside it.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "About",
  description: `Who made Logbog and why, how it works, and the words it uses. Built by ${AUTHOR.name}.`,
};

const link = "text-[var(--accent)] underline-offset-2 hover:underline";

const STEPS: [string, string][] = [
  [
    "Import",
    "Costs come in from the vendors' bills. Twilio and Vercel costs are read from their billing APIs today. Anthropic, OpenAI and Microsoft importers are built and tested against their documented formats.",
  ],
  ["Link", "Each bill is linked to the project it pays for, and to who pays."],
  ["Measure", "Each month the project owner enters the hours actually saved, and how they were counted."],
  ["Approve", "Moving from pilot to production needs a named approver and the evidence."],
  ["Report", "One monthly page for management, printable, with the figures as a spreadsheet."],
];

export default async function AboutPage() {
  const demo = demoEnabled();
  const signedIn = (await currentContext()) !== null;
  const start = demo ? { href: "/demo", label: "Open the demo" } : signedIn ? { href: "/overview", label: "Open Logbog" } : null;

  return (
    <div className="max-w-3xl space-y-10">
      <h1 className="text-2xl font-semibold sm:text-3xl">About this demo</h1>

      <section className="space-y-3" aria-labelledby="who">
        <h2 id="who" className="text-xl font-semibold">
          Who made it and why
        </h2>
        <p>
          {demoProfile().aboutWhy} It is not a product for sale.
        </p>
        <p>It shows how I would own the AI bill, prove cost against benefit, and decide what to keep or drop.</p>
        <div className="grid gap-6 rounded border border-[var(--line)] bg-[var(--card)] p-4 sm:grid-cols-[1fr_auto]">
          <div className="space-y-2 text-sm">
            <p className="font-medium">{AUTHOR.name}, Copenhagen</p>
            <p>
              10+ years running IT and transformation projects, on a foundation in Java development. Building with
              generative AI in business since 2022.
            </p>
          </div>
          <div className="space-y-2 sm:border-l sm:border-[var(--line)] sm:pl-6">
            <h3 className="text-sm font-medium">Contact</h3>
            <ContactList />
          </div>
        </div>
        {start && (
          <p>
            <Link href={start.href} className={`${link} font-medium`}>
              {start.label} →
            </Link>
          </p>
        )}
      </section>

      <section className="space-y-3" aria-labelledby="how">
        <h2 id="how" className="text-xl font-semibold">
          How it works
        </h2>
        <ol className="divide-y divide-[var(--line)] rounded border border-[var(--line)] bg-[var(--card)]">
          {STEPS.map(([title, text], i) => (
            <li key={title} className="flex gap-3 px-4 py-2.5 text-sm">
              <span className="w-4 shrink-0 tabular-nums text-[var(--muted)]">{i + 1}</span>
              <p>
                <span className="font-semibold text-[var(--accent)]">{title}.</span> {text}
              </p>
            </li>
          ))}
        </ol>
      </section>

      <section className="space-y-3" aria-labelledby="read">
        <h2 id="read" className="text-xl font-semibold">
          How to read this demo
        </h2>
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>Read-only: you can look at everything and change nothing. “switch” at the top changes company.</li>
          <li>Money is in Danish kroner, converted at the European Central Bank&apos;s average rate for each month.</li>
          <li>{demoProfile().aboutExample}</li>
          <li>Logbog keeps amounts, hours, scores and decisions. Never prompts, documents or customer content.</li>
          <li>
            Where each number comes from:{" "}
            <Link href="/sources" className={link}>
              Sources
            </Link>
            .
          </li>
        </ul>
      </section>

      <details id="glossary" className="group scroll-mt-4 rounded border border-[var(--line)] bg-[var(--card)]">
        <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 font-medium [&::-webkit-details-marker]:hidden">
          Words used in this demo
          <span aria-hidden className="ml-auto text-xs text-[var(--muted)] group-open:rotate-180">
            ▾
          </span>
        </summary>
        <dl className="divide-y divide-[var(--line)] border-t border-[var(--line)]">
          {GLOSSARY.map((g) => (
            <div key={g.id} id={g.id} className="scroll-mt-4 px-4 py-2.5 text-sm target:bg-[var(--bg)] sm:grid sm:grid-cols-[12rem_1fr] sm:gap-4">
              <dt className="font-medium">{g.term}</dt>
              <dd className="text-[var(--muted)] sm:text-[var(--fg)]">{g.meaning}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
