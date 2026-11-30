-- Logbog 08: monthly budgets, so the ledger can warn before a limit is
-- crossed (src/lib/alerts.ts). One limit per scope:
--   tenant        the company's total AI spend (scope_ref is null)
--   cost_center   a billing key's cost center, by name
--   use_case      a use case, by id
--   tool          a vendor product, by id
-- scope_ref is text because it names rows in different tables (or none); a
-- reference that no longer resolves shows as such on the Alerts page.
-- The limit is in its own currency and converted at the month's ECB rate.

create table logbog.budgets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  scope text not null check (scope in ('tenant', 'cost_center', 'use_case', 'tool')),
  scope_ref text check ((scope = 'tenant') = (scope_ref is null)),
  monthly_amount numeric(14, 2) not null check (monthly_amount > 0),
  currency char(3) not null check (currency = upper(currency)),
  warn_at_pct int not null default 80 check (warn_at_pct between 1 and 100),
  owner_person_id uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique nulls not distinct (tenant_id, scope, scope_ref),
  foreign key (tenant_id, owner_person_id) references logbog.members (tenant_id, person_id)
);

alter table logbog.budgets enable row level security;
create policy tenant_isolation on logbog.budgets for all to logbog_app
  using (tenant_id = logbog.current_tenant_id())
  with check (tenant_id = logbog.current_tenant_id());
grant select, insert, update, delete on logbog.budgets to logbog_app;
