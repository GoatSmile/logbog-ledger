-- A notice shown on every page of a tenant (e.g. "illustrative example, not
-- this company's data"), and a tool category for coding assistants.
alter table logbog.tenants add column notice text not null default '' check (length(notice) <= 500);

alter table logbog.tools drop constraint tools_kind_check;
alter table logbog.tools add constraint tools_kind_check
  check (kind in ('assistant', 'coding', 'model_api', 'voice', 'agent_platform', 'automation', 'infrastructure', 'other'));
