/**
 * Twilio: Usage Records API.
 * Docs: https://www.twilio.com/docs/usage/api/usage-record
 *
 * GET /2010-04-01/Accounts/{AccountSid}/Usage/Records/Monthly.json with
 * Category=totalprice for the month. Twilio warns that some costs fall in no
 * usage category, so the per-category prices may not add up to the total;
 * the totalprice record is the one that matches the bill. `price` is
 * documented as a number but the sample shows a string; both are accepted.
 * Auth is HTTP Basic with an API key (SID and secret), not the auth token.
 */
import { z } from "zod";

import { toFixed } from "./decimal";
import { mergeLines, monthBounds, sha256Hex, type CostImporter, type ImportedLine } from "./types";

const configSchema = z.object({
  accountSid: z.string().regex(/^AC[0-9a-f]{32}$/, "Twilio Account SID (AC…) is required"),
  apiKeySid: z.string().regex(/^SK[0-9a-f]{32}$/, "Twilio API key SID (SK…) is required"),
  apiKeySecret: z.string().min(1, "Twilio API key secret is required"),
  baseUrl: z.url().default("https://api.twilio.com"),
});

const recordSchema = z.object({
  account_sid: z.string().nullable().optional(),
  category: z.string().nullable(),
  start_date: z.string().nullable(),
  price: z.union([z.number(), z.string()]).nullable(),
  price_unit: z.string().nullable(),
});
const pageSchema = z.object({ usage_records: z.array(recordSchema), next_page_uri: z.string().nullable().optional() });

export const twilioImporter: CostImporter<z.infer<typeof configSchema>> = {
  id: "twilio",
  label: "Twilio (Usage Records API)",
  vendor: "Twilio",
  configSchema,
  async fetchMonth(config, month, fetch, now) {
    const { start, end } = monthBounds(month);
    const last = new Date(end.getTime() - 86_400_000);
    const q = new URLSearchParams({
      Category: "totalprice",
      StartDate: start.toISOString().slice(0, 10),
      EndDate: last.toISOString().slice(0, 10),
      IncludeSubaccounts: "true",
      PageSize: "1000",
    });
    const auth = `Basic ${btoa(`${config.apiKeySid}:${config.apiKeySecret}`)}`;
    const lines: ImportedLine[] = [];
    const bodies: string[] = [];
    let records = 0;
    let path: string | null = `/2010-04-01/Accounts/${config.accountSid}/Usage/Records/Monthly.json?${q}`;
    while (path) {
      const res = await fetch(`${config.baseUrl}${path}`, { headers: { authorization: auth } });
      if (!res.ok) throw new Error(`api.twilio.com answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const raw = await res.text();
      bodies.push(raw);
      const body = pageSchema.parse(JSON.parse(raw));
      records += body.usage_records.length;
      for (const r of body.usage_records) {
        // Monthly records carry their own period; keep only the asked month.
        if (r.category !== "totalprice" || !r.start_date?.startsWith(month.slice(0, 7))) continue;
        if (r.price === null || r.price_unit === null) continue;
        const sid = r.account_sid ?? config.accountSid;
        lines.push({
          externalId: `account:${sid}`,
          label: `Twilio account ${sid}`,
          amount: toFixed(String(r.price)),
          currency: r.price_unit.toUpperCase(),
        });
      }
      path = body.next_page_uri ?? null;
    }
    const notes = now < end ? ["Month to date: Twilio's figure grows until the month ends."] : [];
    const sid = `${config.accountSid.slice(0, 2)}…${config.accountSid.slice(-4)}`;
    return {
      lines: mergeLines(lines),
      notes,
      provenance: {
        endpoint: `GET api.twilio.com/2010-04-01/Accounts/${sid}/Usage/Records/Monthly.json?${q}`,
        records,
        sha256: await sha256Hex(bodies),
        fetchedAt: now.toISOString(),
      },
    };
  },
};
