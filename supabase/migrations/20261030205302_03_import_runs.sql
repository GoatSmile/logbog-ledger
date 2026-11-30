-- Logbog 03: a record of every cost import, so the ledger can say how fresh
-- and how complete each tool's numbers are. Notes are the importer's caveats
-- (provisional month, configured seat price), never vendor payloads.

create table logbog.import_runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  tool_id uuid not null,
  importer text not null,
  month date not null check (month = date_trunc('month', month)::date),
  ran_at timestamptz not null default now(),
  ran_by uuid not null,
  line_count int not null default 0,
  notes text[] not null default '{}',
  error text,
  foreign key (tenant_id, tool_id) references logbog.tools (tenant_id, id) on delete cascade,
  foreign key (tenant_id, ran_by) references logbog.members (tenant_id, person_id)
);

create index on logbog.import_runs (tenant_id, tool_id, month, ran_at desc);

alter table logbog.import_runs enable row level security;
create policy tenant_isolation on logbog.import_runs for all to logbog_app
  using (tenant_id = logbog.current_tenant_id())
  with check (tenant_id = logbog.current_tenant_id());
grant select, insert on logbog.import_runs to logbog_app;
