/**
 * Every cost importer, by id. Adding a vendor is an adapter file plus a row
 * here; nothing else changes.
 */
import { anthropicImporter } from "./anthropic";
import { csvImporter } from "./csv";
import { m365CopilotImporter } from "./m365copilot";
import { openaiImporter } from "./openai";
import { twilioImporter } from "./twilio";
import type { CostImporter } from "./types";
import { vercelImporter } from "./vercel";

export const IMPORTERS: Record<string, CostImporter<never>> = Object.fromEntries(
  [anthropicImporter, openaiImporter, twilioImporter, vercelImporter, m365CopilotImporter, csvImporter].map((i) => [i.id, i as CostImporter<never>]),
);

export function getImporter(id: string): CostImporter<never> {
  const i = IMPORTERS[id];
  if (!i) throw new Error(`unknown importer "${id}"; known: ${Object.keys(IMPORTERS).join(", ")}`);
  return i;
}
