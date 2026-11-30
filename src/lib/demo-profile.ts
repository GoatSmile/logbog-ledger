/**
 * Which story the public demo tells, chosen by LOGBOG_DEMO_PROFILE:
 *
 *   northwind (default)  the illustrative ledger of Northwind, an invented
 *                       software company.
 *   generic             the same ledger under an unnamed example company.
 *
 * The data is identical apart from names, so the checked-in analysis applies
 * to both (src/lib/demo.test.ts compares the two digests).
 */
export interface DemoProfile {
  key: "northwind" | "generic";
  /** The illustrative tenant's name. */
  tenant: string;
  /** Long notice stored on the tenant. */
  notice: string;
  /** Short banner shown under the header. */
  banner: string;
  /** Names inside the example data. */
  platform: string;
  emailDomain: string;
  githubOrg: string;
  /** One line saying what the demo is: start page and link previews. */
  tagline: string;
  /** Meta description and footer line. */
  description: string;
  footer: string;
  /** Lead-in to the three duty links on the start page. */
  dutiesLead: string;
  /** The example's card on the start page. */
  exampleWhat: string;
  exampleButton: string;
  /** About page: why it exists, and how to read the example. */
  aboutWhy: string;
  aboutExample: string;
  /** Overview heading for the 90-day plan. */
  planHeading: string;
}

const NORTHWIND: DemoProfile = {
  key: "northwind",
  tenant: "Northwind (illustrative)",
  notice:
    "Illustrative example: Northwind is an invented mid-size software company. Every tool, number and person here is made up.",
  banner: "Illustrative: an invented company. Every number is made up.",
  platform: "Northwind Cloud",
  emailDomain: "northwind-demo.example",
  githubOrg: "northwind",
  tagline: "An AI operations ledger, built by Nazar Taras",
  description: "An AI operations ledger by Nazar Taras: the AI bill, the hours saved, and who approved each project.",
  footer: "Built by Nazar Taras",
  dutiesLead: "The job, on screen:",
  exampleWhat:
    "Six months in the life of Northwind, an invented company with an AI operations owner. Every number is made up.",
  exampleButton: "Open the Northwind example →",
  aboutWhy: "I built Logbog to show how I run AI operations.",
  aboutExample: "Northwind is invented. People appear as roles, not names.",
  planHeading: "The first 90 days with an AI operations owner",
};

const GENERIC: DemoProfile = {
  key: "generic",
  tenant: "Example company (illustrative)",
  notice:
    "Illustrative example: an invented mid-size manufacturing-software company. Every tool, number and person here is made up.",
  banner: "Illustrative: an invented company. Every number is made up.",
  platform: "Product Cloud",
  emailDomain: "example-co.example",
  githubOrg: "example-co",
  tagline: "An AI operations ledger, built by Nazar Taras",
  description: "An AI operations ledger by Nazar Taras: the AI bill, the hours saved, and who approved each project.",
  footer: "Built by Nazar Taras",
  dutiesLead: "The job, on screen:",
  exampleWhat:
    "Six months in the life of a mid-size software company with an AI operations owner. The company is invented; every number is made up.",
  exampleButton: "Open the example →",
  aboutWhy: "I built Logbog in two days to show how I run AI operations.",
  aboutExample: "The example company is invented. People appear as roles, not names.",
  planHeading: "The first 90 days with an AI operations owner",
};

export const DEMO_PROFILES = { northwind: NORTHWIND, generic: GENERIC } as const;

export function demoProfile(env: NodeJS.ProcessEnv = process.env): DemoProfile {
  return env.LOGBOG_DEMO_PROFILE === "generic" ? GENERIC : NORTHWIND;
}
