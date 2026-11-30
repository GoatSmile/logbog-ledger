/**
 * CSV exports of the steering report, for the signed-in member's tenant.
 *   /report/export?month=2026-10&kind=use-cases | cost-lines
 */
import { asTenant, getDriver } from "@/lib/db";
import { costLinesCsv, steeringReport, useCasesCsv } from "@/lib/report";
import { monthSchema } from "@/lib/schemas";
import { currentContext } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const ctx = await currentContext();
  if (!ctx) return new Response("Sign in first", { status: 401 });
  const url = new URL(req.url);
  const month = monthSchema.safeParse(url.searchParams.get("month") ?? "");
  const kind = url.searchParams.get("kind");
  if (!month.success || (kind !== "use-cases" && kind !== "cost-lines")) {
    return new Response("Use ?month=YYYY-MM&kind=use-cases|cost-lines", { status: 400 });
  }
  const csv = await asTenant(await getDriver(), ctx, async (sql) =>
    kind === "use-cases" ? useCasesCsv(await steeringReport(sql, month.data)) : costLinesCsv(sql, month.data),
  );
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="logbog-${kind}-${month.data.slice(0, 7)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
