-- Logbog 02: members manage their own MCP tokens.
--
-- logbog_app may insert a token's hash but never read it back: the column
-- grants below leave token_sha256 out of select and update. A member sees and
-- revokes their own tokens; a tenant owner sees and revokes all in the tenant.

create function logbog.current_person_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('logbog.person_id', true), '')::uuid $$;

create function logbog.current_is_owner() returns boolean
  language sql stable
  as $$
    select exists (select 1 from logbog.members
                    where tenant_id = logbog.current_tenant_id()
                      and person_id = logbog.current_person_id()
                      and role = 'owner')
  $$;

alter table logbog.api_tokens enable row level security;

create policy own_or_owner_reads on logbog.api_tokens
  for select to logbog_app
  using (tenant_id = logbog.current_tenant_id()
         and (person_id = logbog.current_person_id() or logbog.current_is_owner()));

create policy own_issue on logbog.api_tokens
  for insert to logbog_app
  with check (tenant_id = logbog.current_tenant_id() and person_id = logbog.current_person_id());

create policy own_or_owner_revokes on logbog.api_tokens
  for update to logbog_app
  using (tenant_id = logbog.current_tenant_id()
         and (person_id = logbog.current_person_id() or logbog.current_is_owner()))
  with check (tenant_id = logbog.current_tenant_id());

grant select (id, tenant_id, person_id, label, created_at, revoked_at) on logbog.api_tokens to logbog_app;
grant insert (tenant_id, person_id, token_sha256, label) on logbog.api_tokens to logbog_app;
grant update (revoked_at) on logbog.api_tokens to logbog_app;
