-- Logbog 01: the ledger's data model.
--
-- Metadata only: names, owners, scopes, data classes, costs, scores and
-- decisions. No prompts, documents or customer content ever land here; that
-- is what makes the admin-key request to a customer's security team
-- answerable (PLAN.md, positioning).
--
-- Isolation: every row carries tenant_id. The app connects as the database
-- owner and runs each request inside a transaction that switches to role
-- logbog_app and sets logbog.tenant_id (src/lib/db.ts, asTenant). RLS below
-- applies to logbog_app only; the owner role is reserved for sign-in lookups
-- and seeding (asSystem). The schema is not exposed to Supabase's Data API.

create schema if not exists logbog;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'logbog_app') then
    create role logbog_app nologin;
  end if;
end
$$;
grant logbog_app to current_user;
grant usage on schema logbog to logbog_app;

create function logbog.current_tenant_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('logbog.tenant_id', true), '')::uuid $$;

-- Tenants, people, members (vocabulary shared with MUNR) -------------------

create table logbog.tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

-- Identity that travels between tenants.
create table logbog.people (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (email = lower(email)),
  display_name text not null,
  created_at timestamptz not null default now()
);

create table logbog.members (
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  person_id uuid not null references logbog.people (id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (tenant_id, person_id)
);

-- Bearer tokens for the MCP endpoint. Only the hash is stored; read by the
-- owner role during sign-in, never by logbog_app.
create table logbog.api_tokens (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  person_id uuid not null,
  token_sha256 text not null unique,
  label text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  foreign key (tenant_id, person_id) references logbog.members (tenant_id, person_id) on delete cascade
);

-- The ledger ---------------------------------------------------------------

-- A business problem someone wants AI to solve, with the benefit claimed at
-- intake. The stage moves only through gate_decisions.
create table logbog.use_cases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  process text not null default '',
  owner_person_id uuid not null,
  systems_touched text[] not null default '{}',
  data_classes text[] not null default '{}',
  claimed_hours_per_month numeric(10, 2) check (claimed_hours_per_month >= 0),
  claimed_benefit_note text not null default '',
  stage text not null default 'intake'
    check (stage in ('intake', 'pilot', 'controlled_production', 'scale', 'retired')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, owner_person_id) references logbog.members (tenant_id, person_id),
  foreign key (tenant_id, created_by) references logbog.members (tenant_id, person_id)
);

-- A vendor product the company pays for: Anthropic API, Claude Enterprise,
-- OpenAI API, Microsoft 365 Copilot, n8n.
create table logbog.tools (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  vendor text not null,
  name text not null,
  kind text not null check (kind in ('model_api', 'assistant', 'agent_platform', 'automation', 'other')),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, name)
);

create table logbog.agents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  name text not null check (length(name) between 1 and 200),
  description text not null default '',
  use_case_id uuid,
  tool_id uuid,
  model text not null default '',
  owner_person_id uuid not null,
  data_classes text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'active', 'paused', 'retired')),
  -- Where the row came from; external_ref is the source system's id
  -- (Agent 365, Copilot Studio, Bedrock) so a re-import updates, not duplicates.
  source text not null default 'manual' check (source in ('manual', 'mcp', 'import')),
  external_ref text,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, name),
  unique (tenant_id, source, external_ref),
  foreign key (tenant_id, use_case_id) references logbog.use_cases (tenant_id, id),
  foreign key (tenant_id, tool_id) references logbog.tools (tenant_id, id),
  foreign key (tenant_id, owner_person_id) references logbog.members (tenant_id, person_id)
);

-- MCP servers, APIs and plugins an agent reaches, with what they may touch.
create table logbog.connectors (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('mcp_server', 'api', 'plugin', 'other')),
  scopes text[] not null default '{}',
  data_classes text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, name)
);

create table logbog.agent_connectors (
  tenant_id uuid not null,
  agent_id uuid not null,
  connector_id uuid not null,
  primary key (tenant_id, agent_id, connector_id),
  foreign key (tenant_id, agent_id) references logbog.agents (tenant_id, id) on delete cascade,
  foreign key (tenant_id, connector_id) references logbog.connectors (tenant_id, id) on delete cascade
);

-- Vendors bill by API key, workspace or project, not by use case. This maps
-- each billing handle to the agent or use case it pays for; importers attribute
-- cost lines through it (weeks 3–4).
create table logbog.billing_keys (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  tool_id uuid not null,
  external_id text not null,
  label text not null default '',
  agent_id uuid,
  use_case_id uuid,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, tool_id, external_id),
  check (num_nonnulls(agent_id, use_case_id) <= 1),
  foreign key (tenant_id, tool_id) references logbog.tools (tenant_id, id),
  foreign key (tenant_id, agent_id) references logbog.agents (tenant_id, id),
  foreign key (tenant_id, use_case_id) references logbog.use_cases (tenant_id, id)
);

-- One month of cost from one source. Attributed to an agent or a use case
-- directly (never both, so totals do not double count), or left on the tool
-- as unattributed spend.
create table logbog.cost_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  tool_id uuid not null,
  billing_key_id uuid,
  agent_id uuid,
  use_case_id uuid,
  month date not null check (month = date_trunc('month', month)::date),
  amount numeric(14, 4) not null,
  currency char(3) not null check (currency = upper(currency)),
  source text not null,
  imported_at timestamptz not null default now(),
  check (num_nonnulls(agent_id, use_case_id) <= 1),
  foreign key (tenant_id, tool_id) references logbog.tools (tenant_id, id),
  foreign key (tenant_id, billing_key_id) references logbog.billing_keys (tenant_id, id),
  foreign key (tenant_id, agent_id) references logbog.agents (tenant_id, id),
  foreign key (tenant_id, use_case_id) references logbog.use_cases (tenant_id, id)
);

create table logbog.evaluations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  agent_id uuid not null,
  name text not null,
  score numeric(8, 4),
  dataset text not null default '',
  evidence_url text,
  run_at timestamptz not null default now(),
  foreign key (tenant_id, agent_id) references logbog.agents (tenant_id, id) on delete cascade
);

-- Every stage change of a use case, with the evidence shown and who decided.
create table logbog.gate_decisions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  use_case_id uuid not null,
  from_stage text not null,
  to_stage text not null,
  decision text not null check (decision in ('approved', 'rejected')),
  approver_person_id uuid not null,
  evidence jsonb not null default '{}',
  note text not null default '',
  decided_at timestamptz not null default now(),
  foreign key (tenant_id, use_case_id) references logbog.use_cases (tenant_id, id) on delete cascade,
  foreign key (tenant_id, approver_person_id) references logbog.members (tenant_id, person_id)
);

-- Audit trail of what an agent ran on: model, prompt version, connector set.
create table logbog.agent_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references logbog.tenants (id) on delete cascade,
  agent_id uuid not null,
  model text not null,
  prompt_version text not null default '',
  connector_ids uuid[] not null default '{}',
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  foreign key (tenant_id, agent_id) references logbog.agents (tenant_id, id) on delete cascade,
  foreign key (tenant_id, changed_by) references logbog.members (tenant_id, person_id)
);

create index on logbog.use_cases (tenant_id, stage);
create index on logbog.agents (tenant_id, use_case_id);
create index on logbog.cost_lines (tenant_id, month);
create index on logbog.cost_lines (tenant_id, agent_id, month);
create index on logbog.cost_lines (tenant_id, use_case_id, month);

-- Row-level security --------------------------------------------------------

alter table logbog.tenants enable row level security;
create policy tenant_self on logbog.tenants
  for select to logbog_app using (id = logbog.current_tenant_id());

alter table logbog.people enable row level security;
create policy people_in_tenant on logbog.people
  for select to logbog_app using (
    exists (select 1 from logbog.members m
            where m.person_id = people.id and m.tenant_id = logbog.current_tenant_id())
  );

do $$
declare t text;
begin
  foreach t in array array[
    'members', 'use_cases', 'tools', 'agents', 'connectors', 'agent_connectors',
    'billing_keys', 'cost_lines', 'evaluations', 'gate_decisions', 'agent_versions'
  ] loop
    execute format('alter table logbog.%I enable row level security', t);
    execute format(
      'create policy tenant_isolation on logbog.%I for all to logbog_app
         using (tenant_id = logbog.current_tenant_id())
         with check (tenant_id = logbog.current_tenant_id())', t);
    execute format('grant select, insert, update, delete on logbog.%I to logbog_app', t);
  end loop;
end
$$;

grant select on logbog.tenants, logbog.people to logbog_app;
-- api_tokens: no grant to logbog_app on purpose.
