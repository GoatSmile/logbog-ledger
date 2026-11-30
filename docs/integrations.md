# Integrations

What each cost importer calls and assumes, from the vendor's own docs (read
30 Oct 2026). None has run against a real account yet: run each once with
`npm run import -- --dry-run ...` and correct this page with what came back.

## Anthropic (`anthropic`)

- `GET https://api.anthropic.com/v1/organizations/analytics/cost`, headers
  `x-api-key` (Admin API key), `anthropic-version: 2023-06-01`,
  `anthropic-beta: analytics-usage-cost-2026-08-24`.
  Docs: https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api
- One request per month (a request may span at most 31 days, from 1 Jan 2026),
  no time buckets, `group_by[]=api_key_id&group_by[]=workspace_id`, paged with
  `page`/`next_page`.
- `cost.amount` is a decimal string **in cents** with six decimals.
- Billing handles: `key:<api_key_id>`, else `workspace:<id>`, else
  `workspace:default` (Console playground has no key).
- Values may change until about 7 days after month end; the import says
  "provisional" until then. Priority Tier commitment fees are not in it.
- Not covered: Claude Enterprise organizations (Analytics key, `actor` and
  `rbac_group_id` dimensions instead of API keys).

## OpenAI (`openai`)

- `GET https://api.openai.com/v1/organization/costs`, `Authorization: Bearer`
  Admin key. Spec: https://github.com/openai/openai-openapi, path
  `/organization/costs` (the docs site refused automated reads).
- `start_time`/`end_time` in Unix seconds, `bucket_width=1d` (the only value),
  `group_by=api_key_id&group_by=project_id` (repeated keys: the spec does not
  show brackets; unverified), `limit=31`, paged with `page`.
- `amount.value` is a number in currency units; `amount.currency` lowercase.
- Billing handles: `key:<api_key_id>`, else `project:<project_id>`.
- A forum thread reports a 404 from this endpoint for some orgs:
  https://community.openai.com/t/v1-organization-costs-returning-404/1365618

## Twilio (`twilio`)

- `GET https://api.twilio.com/2010-04-01/Accounts/{AccountSid}/Usage/Records/Monthly.json`,
  HTTP Basic with an API key SID and secret (not the auth token).
  Docs: https://www.twilio.com/docs/usage/api/usage-record (read 2026-10-31).
- `Category=totalprice`, `StartDate`/`EndDate` as `YYYY-MM-DD` (GMT),
  `IncludeSubaccounts=true`, `PageSize=1000`, paged with `next_page_uri`.
- Uses `totalprice` only: Twilio says some costs fall in no category, so the
  categories may not add up to the bill.
- Verified 2026-10-31 on a real account: the Monthly path with a one-month
  date range returns that month's `totalprice` (October month to date $48.19,
  as on the console).
- `totalprice` is usage before credits and promotions. Against the console's
  bill history: Aug $62.42 = the bill's "total sales" (the bill then took a
  $15.00 credit); Sep $47.00 equal; Jul $71.74 vs $70.57 on the bill, a $1.17
  gap not explained yet. Credits go in as a spend-file adjustment line.
- `price` is a number in the schema but a string in the sample; both parse.
- Billing handle: `account:<AccountSid>`. Subaccounts are summed into the main
  account; one subaccount per project would make per-project lines possible
  (not built).

## Vercel (`vercel`)

- `GET https://api.vercel.com/v1/billing/charges?teamId=…&from=…&to=…`,
  `Authorization: Bearer` token of a team member with Owner, Member,
  Developer, Security, Billing or Enterprise Viewer role.
  Docs: https://vercel.com/docs/rest-api/reference/endpoints/billing/list-focus-billing-charges
  and https://vercel.com/changelog/access-billing-usage-cost-data-api (read 2026-10-31).
- Response is JSONL in FOCUS v1.3, daily; `from` inclusive, `to` exclusive,
  at most one year.
- Amount: `BilledCost` (what is invoiced), all charge categories summed, so
  credits reduce it and tax is included (a note says so).
- Billing handle: `project:<ProjectId>` from `Tags`, labelled with
  `ProjectName`; charges without a project go to `team:<teamId>`.
- Verified 2026-10-31 on a real Pro team: tag keys are `ProjectId` and
  `ProjectName`; October so far was 33,790 charge lines, all `Usage`.
  `BilledCost` summed to $0.76 (usage beyond what the plan includes) while
  `EffectiveCost` summed to $41.73 (the value of all usage). The $20/month Pro
  plan fee does not appear as a charge, so it stays a spend-file line.
  Tiny amounts arrive as JSON numbers in exponent form (2.86e-12).
- `BilledCost` is a number in the schema but a string in the sample, and
  `Tags` an object in the schema but a string in the sample; both parse.

## Microsoft 365 Copilot (`m365-copilot`)

- Token: client credentials at
  `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token`, scope
  `https://graph.microsoft.com/.default`; the Entra app needs application
  permission `Reports.Read.All`.
- `GET https://graph.microsoft.com/v1.0/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D28')`
  returns CSV (report version v2, whose periods are D7/D28/D90/D180/ALL).
  Docs: https://learn.microsoft.com/en-us/microsoft-365-copilot/extensibility/api/admin-settings/reports/copilotreportroot-getmicrosoft365copilotusageuserdetail
- Rows are licensed users. Cost = rows × configured seat price; users with a
  `Last Activity Date` count as active. Names are read only to count.
- A 28-day snapshot: only the current or previous month can be imported.

## CSV (`csv`)

Columns `external_id,label,amount,currency`, any order. For invoices and
vendors without an API.
