# Logbog security note (draft)

Draft of 30 Oct 2026 for the security review a bank, pharma or MedTech buyer
will run before handing over usage-report credentials. It describes the code
in this repository. Lines marked **planned** are not built yet; nothing here
claims a certification Logbog does not hold.

## What Logbog stores

Metadata about the company's AI estate, never its content:

| Stored | Example |
| --- | --- |
| Use cases | Title, process in a sentence, owner, systems touched, declared data classes, claimed benefit |
| Agents, tools, connectors | Name, platform, model id, owner, status, connector names and scopes |
| Cost | Monthly amount per vendor billing handle (API key id, workspace id, project id, seat pool) |
| Evaluations | Name, score, dataset name, link to the full report |
| Measured value | Hours saved per month and how they were measured |
| Gate decisions | Who decided, when, the checks shown, the attestations typed (e.g. a DPIA reference) |
| People | Work e-mail and display name of members, and role |

**Never stored:** prompts, model outputs, documents, test cases, customer
records, or vendor usage payloads. The Microsoft 365 Copilot import reads
user names only to count licensed and active seats and keeps the counts.
The MCP tools tell the calling assistant the same: metadata only.

## Isolation between customers

- Every row carries a `tenant_id`. Postgres row-level security enforces
  isolation, not application code: each request runs in one transaction as a
  dedicated role (`logbog_app`) with the tenant set, and the policies hide and
  refuse rows of any other tenant (`supabase/migrations/…_01_schema.sql`).
- References between tables are composite foreign keys that include
  `tenant_id`, so a row cannot point at another tenant's agent or person.
- The schema is not exposed through Supabase's public Data API.
- Automated tests check isolation on every change: reads, writes with another
  tenant's id, cross-tenant owners and mappings (`src/lib/*.test.ts`).

## Access

- **People** sign in to the web app. **Planned:** Microsoft Entra ID single
  sign-on. Today only a laptop-only development sign-in exists, refused on
  Vercel production.
- **Roles:** owner (decides gates, sees all tokens), editor (records and
  maps), viewer (reads). Only an owner decides a stage gate, and not on a use
  case they own unless they are the only owner; that case is recorded as
  self-approved.
- **Assistants** (Claude Code, Claude, Copilot) reach the ledger through an
  MCP endpoint with a per-person bearer token. Tokens are random 192-bit
  values, shown once, stored only as SHA-256 hashes. The application role can
  write a hash but never read one back. Members revoke their own tokens;
  owners revoke any in their tenant.
- **Public demo only:** one read-only demo token opens the illustrative
  tenant, never a real one. Because some connectors cannot send headers, the
  demo accepts that one token in the MCP link (`?key=…`); member tokens are
  only ever read from the Authorization header.

## Vendor credentials (admin keys)

Cost import needs read access to usage and cost reports:

| Vendor | Credential | Scope Logbog needs |
| --- | --- | --- |
| Anthropic | Admin API key, or OAuth with `org:admin` | Read the Usage and Cost Analytics API |
| OpenAI | Admin key | Read the Costs API |
| Microsoft 365 | Entra app, client credentials | `Reports.Read.All` (application) |

- **Today:** keys are read from the environment of the machine that runs the
  import and are not stored by Logbog.
- **Planned:** per-tenant encrypted storage with scheduled imports. The design
  will be agreed with the first design partner's security team before it is
  built. Where a vendor offers short-lived credentials (Anthropic: Workload
  Identity Federation), those come first.
- Anthropic's own guidance applies: a dedicated key for the collector, stored
  in a secrets manager, with an expiry.

## Hosting and sub-processors (planned)

- Database: Supabase, EU region. Application: Vercel, with functions pinned
  to an EU region. Neither account exists for Logbog yet.
- No other sub-processor receives customer data by default.
- **Optional, off unless the customer turns it on: written insights.** When
  an Anthropic API key is configured for a tenant and an analysis is run
  (`npm run analyze`), a metadata digest of that tenant goes to Anthropic's
  Messages API: use-case titles and stages, service and cost-center names,
  billing-key labels, monthly amounts, claimed and measured hours,
  evaluation names and scores, and gate decisions with their notes. No
  people, emails or vendor payloads. Anthropic is then a sub-processor for
  that tenant. Without a key, insights are computed by rules in Logbog and
  nothing leaves it.

## Retention and deletion

- A tenant's rows are deleted with the tenant (`on delete cascade` from
  `tenants`). **Planned:** a self-service export and delete for the owner,
  and a written retention period agreed per customer.
- Gate decisions and import runs are append-only in the application; they
  are the audit trail.

## Known gaps, stated plainly

- No penetration test, SOC 2 or ISO 27001 yet.
- No production deployment yet; the migrations have run only on embedded
  Postgres, not on Supabase.
- Rate limiting and audit logging of reads are not built.
- Single-person operation: support and incident response depend on one
  person.
