/**
 * A cost importer turns one vendor's report for one month into lines keyed by
 * the vendor's billing handle (API key, workspace, project, seat pool). Which
 * agent or use case a handle pays for is the ledger's billing-key mapping, not
 * the importer's business.
 *
 * Importers never call the network directly: they get a fetch function, so
 * tests run on recorded fixtures and no test ever reaches a vendor.
 */
import type { z } from "zod";

import type { Fixed } from "./decimal";

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}>;

export interface ImportedLine {
  /** Stable billing handle within the tool, e.g. "key:apikey_01…", "project:proj_…". */
  externalId: string;
  /** Human label for the mapping page. Never personal data. */
  label: string;
  amount: Fixed;
  currency: string;
}

export interface ImportResult {
  lines: ImportedLine[];
  /** Things the person should know: provisional data, assumptions, gaps. */
  notes: string[];
  /** What was read from the vendor, for tracing a figure back to its source. */
  provenance?: Provenance;
}

export interface Provenance {
  /** Method, host and path with query; no keys, tokens or full account ids. */
  endpoint: string;
  /** Records in the vendor's answer (usage records, charge lines…). */
  records: number;
  /** SHA-256 of the raw response bodies, in order. */
  sha256: string;
  fetchedAt: string;
}

/** Hex SHA-256 of response bodies, joined in the order they were read. */
export async function sha256Hex(bodies: string[]): Promise<string> {
  const { createHash } = await import("node:crypto");
  const h = createHash("sha256");
  for (const b of bodies) h.update(b);
  return h.digest("hex");
}

export interface CostImporter<C = unknown> {
  id: string;
  label: string;
  vendor: string;
  configSchema: z.ZodType<C>;
  /** `month` is "YYYY-MM-01". */
  fetchMonth(config: C, month: string, fetch: FetchLike, now: Date): Promise<ImportResult>;
}

export function monthBounds(month: string): { start: Date; end: Date } {
  const start = new Date(`${month.slice(0, 7)}-01T00:00:00Z`);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1);
  return { start, end };
}

export async function getJson(fetch: FetchLike, url: string, headers: Record<string, string>): Promise<unknown> {
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const body = (await res.text()).slice(0, 300);
    throw new Error(`${new URL(url).host} answered ${res.status}: ${body}`);
  }
  return res.json();
}

/** Sums lines that share a billing handle and currency. */
export function mergeLines(lines: ImportedLine[]): ImportedLine[] {
  const byKey = new Map<string, ImportedLine>();
  for (const l of lines) {
    const k = `${l.externalId}\u0000${l.currency}`;
    const prev = byKey.get(k);
    byKey.set(k, prev ? { ...prev, amount: prev.amount + l.amount } : { ...l });
  }
  return [...byKey.values()].sort((a, b) => a.externalId.localeCompare(b.externalId) || a.currency.localeCompare(b.currency));
}
