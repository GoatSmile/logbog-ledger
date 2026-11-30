-- Logbog 04: the benefit measured each month against the benefit claimed at
-- intake. One row per use case and month; a correction overwrites the month
-- and keeps who recorded it last. "method" says how the number was measured,
-- because a claim checked against a guess is not evidence.

create table logbog.value_measurements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  use_case_id uuid not null,
  month date not null check (month = date_trunc('month', month)::date),
  hours_saved numeric(10, 2) check (hours_saved >= 0),
  other_benefit text not null default '',
  method text not null check (length(method) between 1 and 2000),
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  unique (use_case_id, month),
  check (hours_saved is not null or other_benefit <> ''),
  foreign key (tenant_id, use_case_id) references logbog.use_cases (tenant_id, id) on delete cascade,
  foreign key (tenant_id, recorded_by) references logbog.members (tenant_id, person_id)
);

alter table logbog.value_measurements enable row level security;
create policy tenant_isolation on logbog.value_measurements for all to logbog_app
  using (tenant_id = logbog.current_tenant_id())
  with check (tenant_id = logbog.current_tenant_id());
grant select, insert, update, delete on logbog.value_measurements to logbog_app;
