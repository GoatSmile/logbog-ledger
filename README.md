# Logbog

An AI operations ledger: what every AI use case costs, what it promised, what it proved, and who signed off.

**Live demo:** [logbog-ledger.vercel.app](https://logbog-ledger.vercel.app): an invented example company beside my own real AI bill. In this code the example company is called Northwind; it is invented and every number in it is made up.

## What it does

- Every AI use case on one line: owner, stage (intake, pilot, controlled production, scale, retired), monthly cost, hours promised against hours saved.
- Stage gates with evidence: a DPIA reference when personal data is declared, a human in the loop, a switch-off, a named approver, separation of duties, and the full decision history.
- Costs read from the vendors' own billing APIs (Anthropic, Vercel, Twilio; OpenAI and Microsoft 365 Copilot importers tested on fixtures). See `docs/integrations.md`.
- A monthly keep, fix or drop report, and an MCP endpoint (`list_agents`, `register_agent`, `cost_for`, `record_evaluation`) so any AI assistant can ask the ledger.
- Metadata only: no prompts, documents or customer content are stored.

## How it is built

Next.js and TypeScript, Postgres (Supabase in production, PGlite on a laptop) with row-level security per tenant, Vitest. Security model: `docs/SECURITY.md`.

```bash
npm install
npm run seed      # with the dev server stopped
npm run dev       # http://localhost:5642
npm test
```

This is a public copy of a private repository, published without its planning notes and history.

Built by [Nazar Taras](https://www.linkedin.com/in/nazartaras/), [Valent](https://valent.dk).
