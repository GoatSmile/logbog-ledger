-- One understandable total across vendors billed in different currencies:
-- ECB monthly reference rates, and the currency each tenant reports in.
-- Also two more tool categories, so voice services and the hosting behind
-- AI apps are not lumped into "other".

-- Reference data shared by every tenant (published rates, no customer data),
-- so no tenant_id and no RLS. The app reads; only the owner role writes
-- (`npm run fx`).
create table logbog.fx_rates (
  month date not null check (month = date_trunc('month', month)::date),
  currency char(3) not null check (currency = upper(currency)),
  per_eur numeric(18, 8) not null check (per_eur > 0),
  source text not null,
  fetched_at timestamptz not null default now(),
  primary key (month, currency)
);
grant select on logbog.fx_rates to logbog_app;

alter table logbog.tenants
  add column reporting_currency char(3) not null default 'EUR'
    check (reporting_currency = upper(reporting_currency));

alter table logbog.tools drop constraint tools_kind_check;
alter table logbog.tools add constraint tools_kind_check
  check (kind in ('assistant', 'model_api', 'voice', 'agent_platform', 'automation', 'infrastructure', 'other'));
