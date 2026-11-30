/**
 * "Now" for pages and tools. In demo mode the data is a fixed six months, so
 * the clock is pinned to the end of it (LOGBOG_DEMO_NOW, default the date the
 * demo data was made); otherwise it is the real time. Without this, the demo
 * would show an empty month from the first day after its data ends.
 */
import { demoEnabled } from "./demo";
import { currentMonth } from "./ledger";

export const DEMO_NOW = "2026-10-31T12:00:00Z";

export function appNow(env: NodeJS.ProcessEnv = process.env): Date {
  return demoEnabled(env) ? new Date(env.LOGBOG_DEMO_NOW || DEMO_NOW) : new Date();
}

/** The month pages open on by default: YYYY-MM-01. */
export function appMonth(env: NodeJS.ProcessEnv = process.env): string {
  return currentMonth(appNow(env));
}
