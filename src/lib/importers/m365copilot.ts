/**
 * Microsoft 365 Copilot: seat cost from the Copilot usage report.
 * https://learn.microsoft.com/en-us/microsoft-365-copilot/extensibility/api/admin-settings/reports/copilotreportroot-getmicrosoft365copilotusageuserdetail
 *
 * Copilot is billed per seat, and Microsoft publishes no per-tenant price, so
 * cost is licensed users × the seat price the customer pays (configured). The
 * v1.0 endpoint returns CSV (report version v2, period D28); the report is a
 * snapshot of the last 28 days, so only the current or the previous month can
 * be imported. Only counts are kept: user names and
 * principal names are read to count and never stored.
 *
 * Auth: Entra app with application permission Reports.Read.All, client
 * credentials flow.
 */
import { z } from "zod";

import { multiply, toFixed } from "./decimal";
import { monthBounds, type CostImporter, type FetchLike } from "./types";

const configSchema = z.object({
  tenantId: z.string().min(1, "Entra tenant id is required"),
  clientId: z.string().min(1, "Entra app client id is required"),
  clientSecret: z.string().min(1, "Entra app client secret is required"),
  seatPrice: z.string().regex(/^\d+(\.\d+)?$/, "Seat price per month as a decimal, e.g. 30.00"),
  currency: z.string().regex(/^[A-Za-z]{3}$/).transform((c) => c.toUpperCase()),
  graphBaseUrl: z.url().default("https://graph.microsoft.com"),
  loginBaseUrl: z.url().default("https://login.microsoftonline.com"),
});

/** Minimal RFC 4180 parser: quoted fields, doubled quotes, CRLF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

async function graphToken(fetch: FetchLike, c: z.infer<typeof configSchema>): Promise<string> {
  const res = await fetch(`${c.loginBaseUrl}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: c.clientId,
      client_secret: c.clientSecret,
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }).toString(),
  });
  if (!res.ok) throw new Error(`Entra token request answered ${res.status}`);
  const body = z.object({ access_token: z.string() }).parse(await res.json());
  return body.access_token;
}

export const m365CopilotImporter: CostImporter<z.infer<typeof configSchema>> = {
  id: "m365-copilot",
  label: "Microsoft 365 Copilot (seats × price)",
  vendor: "Microsoft",
  configSchema,
  async fetchMonth(config, month, fetch, now) {
    const { start, end } = monthBounds(month);
    const afterNext = monthBounds(end.toISOString().slice(0, 10)).end;
    if (now < start || now >= afterNext) {
      throw new Error("The Copilot report is a last-30-days snapshot: import only the current or the previous month.");
    }
    const token = await graphToken(fetch, config);
    const url = `${config.graphBaseUrl}/v1.0/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D28')`;
    const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`graph.microsoft.com answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    // Strip a UTF-8 byte-order mark if the stream starts with one.
    const [header, ...users] = parseCsv((await res.text()).replace(/^\uFEFF/, ""));
    const lastActivity = header?.indexOf("Last Activity Date") ?? -1;
    if (lastActivity < 0) throw new Error("Copilot report has no 'Last Activity Date' column; the report format changed");
    const seats = users.length;
    const active = users.filter((u) => (u[lastActivity] ?? "").trim() !== "").length;
    const notes = [
      `Seat count is the report's enabled users on the day it ran; price ${config.seatPrice} ${config.currency} per seat is configured, not read from Microsoft.`,
      `${active} of ${seats} seats used Copilot in the last 28 days.`,
    ];
    if (now < end) notes.push("Month not over: seats may still change.");
    return {
      lines: seats
        ? [
            {
              externalId: "seats",
              label: `Microsoft 365 Copilot seats (${seats})`,
              amount: multiply(toFixed(config.seatPrice), seats),
              currency: config.currency,
            },
          ]
        : [],
      notes,
    };
  },
};
