-- Logbog 09: insights, a written analysis of a tenant's ledger (trends, what
-- changed, risks, next steps). Each row is one analysis: by Claude from a
-- metadata-only digest of the ledger, or from the rule-based findings alone
-- when no API key is set. digest_hash identifies the digest it was written
-- from, so the page can say when the ledger has changed since. Append-only
-- for the app: a new analysis is a new row, and the latest one is shown.

create table logbog.insights (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  generated_at timestamptz not null default now(),
  model text not null check (length(model) between 1 and 200),
  source text not null check (source in ('claude', 'rules')),
  headline text not null check (length(headline) between 1 and 1000),
  items jsonb not null default '{}',
  digest_hash text not null,
  unique (tenant_id, id)
);

create index on logbog.insights (tenant_id, generated_at desc);

alter table logbog.insights enable row level security;
create policy tenant_isolation on logbog.insights for all to logbog_app
  using (tenant_id = logbog.current_tenant_id())
  with check (tenant_id = logbog.current_tenant_id());
grant select, insert on logbog.insights to logbog_app;
