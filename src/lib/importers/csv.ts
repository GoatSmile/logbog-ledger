/**
 * Any vendor, from a CSV the person exports or types: the fallback for
 * invoices and for vendors without an API (n8n, a reseller's Copilot bill).
 *
 *   external_id,label,amount,currency
 *   n8n-cloud,n8n Cloud Pro,50.00,EUR
 */
import { z } from "zod";

import { toFixed } from "./decimal";
import { parseCsv } from "./m365copilot";
import { mergeLines, type CostImporter } from "./types";

const configSchema = z.object({ csv: z.string().min(1, "CSV content is required") });

export const csvImporter: CostImporter<z.infer<typeof configSchema>> = {
  id: "csv",
  label: "CSV (any vendor)",
  vendor: "",
  configSchema,
  async fetchMonth(config) {
    const [header, ...rows] = parseCsv(config.csv.replace(/^﻿/, ""));
    const cols = (header ?? []).map((h) => h.trim().toLowerCase());
    const at = (name: string) => {
      const i = cols.indexOf(name);
      if (i < 0) throw new Error(`CSV needs a column "${name}" (columns: external_id, label, amount, currency)`);
      return i;
    };
    const [id, label, amount, currency] = [at("external_id"), at("label"), at("amount"), at("currency")];
    const lines = rows.map((r, n) => {
      const cur = (r[currency] ?? "").trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(cur)) throw new Error(`row ${n + 2}: currency must be a three-letter code`);
      if (!(r[id] ?? "").trim()) throw new Error(`row ${n + 2}: external_id is empty`);
      return { externalId: r[id].trim(), label: (r[label] ?? "").trim(), amount: toFixed(r[amount] ?? ""), currency: cur };
    });
    return { lines: mergeLines(lines), notes: [] };
  },
};
