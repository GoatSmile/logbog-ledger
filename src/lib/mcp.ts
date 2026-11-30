/**
 * The ledger as an MCP server, so Claude Code, Claude or Copilot can ask what
 * agents a company runs, what AI costs and where each figure comes from, and
 * register a new agent from the terminal. One server per request (stateless); the caller's TenantContext is
 * fixed at construction, so a tool can never reach another tenant.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { alertsFor, budgetReport } from "./alerts";
import { appMonth, appNow } from "./clock";
import { asTenant, type Driver, type TenantContext } from "./db";
import { latestInsights } from "./insights";
import { costFor, listAgents, recordEvaluation, registerAgent } from "./ledger";
import { costForSchema, DATA_CLASSES, recordEvaluationSchema, registerAgentSchema } from "./schemas";
import { dataSources } from "./sources";
import { spendOverview } from "./spend";

function json(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function failure(e: unknown) {
  const text =
    e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : e instanceof Error ? e.message : String(e);
  return { content: [{ type: "text" as const, text }], isError: true };
}

export function createLedgerServer(driver: Driver, ctx: TenantContext): McpServer {
  const server = new McpServer({ name: "logbog", version: "0.1.0" });

  server.registerTool(
    "list_agents",
    {
      title: "List agents",
      description:
        "Every AI agent registered in this company's Logbog ledger: owner, use case, tool, model, status, connectors, and cost for the given month (default: this month).",
      inputSchema: { month: z.string().optional().describe("YYYY-MM; defaults to the current month") },
      annotations: { readOnlyHint: true },
    },
    async ({ month }) => {
      try {
        const m = month ? costForSchema.shape.month.parse(month) : appMonth();
        return json(await asTenant(driver, ctx, (sql) => listAgents(sql, m)));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "register_agent",
    {
      title: "Register agent",
      description:
        "Add an agent to the ledger, owned by the caller. Metadata only: never send prompts, documents or customer content.",
      inputSchema: {
        name: z.string().describe("Unique name within the company"),
        description: z.string().optional().describe("What the agent does, one or two sentences"),
        useCaseId: z.string().optional().describe("Id of the use case it serves, if known"),
        toolName: z.string().optional().describe("Platform it runs on, e.g. 'Anthropic API', 'n8n'"),
        model: z.string().optional().describe("Model id, e.g. 'claude-sonnet-5-5'"),
        dataClasses: z.array(z.enum(DATA_CLASSES)).optional(),
        connectors: z.array(z.string()).optional().describe("MCP servers or APIs it reaches"),
      },
    },
    async (args) => {
      try {
        const input = registerAgentSchema.parse(args);
        const id = await asTenant(driver, ctx, (sql) => registerAgent(sql, ctx, input, "mcp"));
        return json({ id, name: input.name });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "cost_for",
    {
      title: "Cost for agent or use case",
      description:
        "One month's cost for an agent (by id or name) or a use case (its own lines plus its agents'). Totals per currency, with the lines behind them.",
      inputSchema: {
        agentId: z.string().optional(),
        agentName: z.string().optional(),
        useCaseId: z.string().optional(),
        month: z.string().describe("YYYY-MM"),
      },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const input = costForSchema.parse(args);
        return json(await asTenant(driver, ctx, (sql) => costFor(sql, input)));
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "record_evaluation",
    {
      title: "Record evaluation",
      description:
        "Record an evaluation result for an agent (e.g. from an eval harness or CI). Scores and dataset names only: never send test cases, prompts or outputs.",
      inputSchema: {
        agentName: z.string(),
        name: z.string().describe("What was evaluated, e.g. 'invoice match accuracy'"),
        score: z.number().optional().describe("The headline score, in the evaluation's own unit"),
        dataset: z.string().optional().describe("Name or version of the evaluation set"),
        evidenceUrl: z.string().optional().describe("Link to the full report"),
      },
    },
    async (args) => {
      try {
        const input = recordEvaluationSchema.parse(args);
        const id = await asTenant(driver, ctx, (sql) => recordEvaluation(sql, ctx, input));
        return json({ id });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "spend_summary",
    {
      title: "AI spend summary",
      description:
        "Monthly AI spend in the company's reporting currency, converted at ECB rates: totals, and breakdowns by category (chat assistants, model APIs…), by who pays (cost center), by use case and by service with the amounts the vendors billed.",
      inputSchema: {
        until: z.string().optional().describe("Last month to include, YYYY-MM; defaults to the current month"),
        months: z.number().int().min(1).max(12).optional().describe("How many months back, 1–12; default 6"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ until, months }) => {
      try {
        const m = until ? costForSchema.shape.month.parse(until) : appMonth();
        const o = await asTenant(driver, ctx, (sql) => spendOverview(sql, m, months ?? 6));
        const row = (r: { label: string; byMonth: number[]; total: number }) => ({ label: r.label, byMonth: r.byMonth, total: r.total });
        return json({
          currency: o.currency,
          months: o.months.map((x) => x.slice(0, 7)),
          total: o.total,
          byMonth: o.byMonth,
          categories: o.categories.map(row),
          costCenters: o.costCenters.map(row),
          useCases: o.useCases.map(row),
          services: o.tools.map((t) => ({ ...row(t), vendor: t.vendor, billed: t.original })),
          unconverted: o.unconverted,
        });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "alerts",
    {
      title: "Alerts and budgets",
      description:
        "What an AI operations owner should look at now: budgets exceeded or near their limit, spend spikes, unattributed or orphaned API keys, shadow AI on expense claims, spend before approval, measured value below the claim, overdue evaluations, rejected gates. Each alert links to its evidence. Also the month's budgets with % used.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const now = appNow();
        return json(
          await asTenant(driver, ctx, async (sql) => ({ alerts: await alertsFor(sql, now), budgets: await budgetReport(sql, now) })),
        );
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "insights",
    {
      title: "AI analysis of the ledger",
      description:
        "The latest written analysis of this ledger: a headline, trends, risks, opportunities and suggested actions, each citing figures from the ledger, with the model that wrote it and when. Empty when none has been written.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return json((await asTenant(driver, ctx, (sql) => latestInsights(sql))) ?? { insights: null });
      } catch (e) {
        return failure(e);
      }
    },
  );

  server.registerTool(
    "data_sources",
    {
      title: "Where the numbers come from",
      description:
        "For each service: whether its cost was read from the vendor's billing API, entered from invoices, or is illustrative; and for API imports, each fetch's request (no secrets), records read, SHA-256 of the response and time.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        return json(await asTenant(driver, ctx, (sql) => dataSources(sql)));
      } catch (e) {
        return failure(e);
      }
    },
  );

  return server;
}
