/**
 * Remote MCP endpoint (Streamable HTTP, stateless, JSON responses).
 *
 *   claude mcp add --transport http logbog http://localhost:5642/api/mcp \
 *     --header "Authorization: Bearer $LOGBOG_DEV_TOKEN"
 *
 * In demo mode, LOGBOG_DEMO_MCP_TOKEN also works and opens the illustrative
 * tenant read-only, as a bearer token or in the link itself (?key=…) for
 * connectors without custom headers. A Vercel preview also needs
 * ?x-vercel-protection-bypass=… in that link (docs/DECISIONS.md).
 */
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";

import { bearerToken, contextFromToken } from "@/lib/auth";
import { getDriver } from "@/lib/db";
import { contextFromDemoToken, contextFromDemoUrl } from "@/lib/demo";
import { createLedgerServer } from "@/lib/mcp";

export const dynamic = "force-dynamic";

async function handle(req: Request): Promise<Response> {
  const token = bearerToken(req.headers.get("authorization"));
  const driver = await getDriver();
  const ctx = token
    ? ((await contextFromDemoToken(driver, token)) ?? (await contextFromToken(driver, token)))
    : await contextFromDemoUrl(driver, req.url);
  if (!ctx) {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: "Missing or unknown bearer token" }, id: null },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );
  }
  const server = createLedgerServer(driver, ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}

/**
 * Stateless: there is no server-to-client stream to open, so GET answers 405
 * at once, as the Streamable HTTP spec allows. Without this, a client that
 * tries the stream holds a function open until the 300-second timeout.
 */
function noStream(): Response {
  return new Response(null, { status: 405, headers: { Allow: "POST, DELETE" } });
}

export { noStream as GET, handle as POST, handle as DELETE };
