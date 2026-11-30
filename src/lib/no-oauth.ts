/**
 * Logbog's MCP endpoint has no OAuth server. MCP clients that find no OAuth
 * metadata fall back to these default paths (/register, /token, /authorize);
 * Next.js would answer a POST to an unknown path with its not-found page and
 * status 200, which a client can read as a server that exists. A plain 404
 * says there is no sign-in to do.
 */
export function noOAuth(): Response {
  return Response.json({ error: "not_found", error_description: "No OAuth server; use the MCP link as given." }, { status: 404 });
}
