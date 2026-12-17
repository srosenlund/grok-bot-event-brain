-- 001_event_stream.sql
-- Generic, industry-agnostic schema for a shared company event stream + <=8s context enrichment
-- before webhook dispatch to personal Grok Bots and shared Slack specialist bots.

create extension if not exists pgcrypto;

-- 1. Business streams (customize freely for your company: sales, customers, ops, finance, product, etc.)
create table if not exists public.streams (
  key text primary key,                       -- e.g. 'sales', 'customers', 'ops', 'finance', 'product'
  display_name text not null,
  slack_channel text,                         -- e.g. '#sales', '#customers'
  bot_name text,                              -- e.g. 'Sales Assistant' or a friendly first name
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Example starter streams (edit or replace for your own business)
insert into public.streams (key, display_name, slack_channel, bot_name) values
  ('sales',     'Sales & Pipeline',     '#sales',     'Sales Bot'),
  ('customers', 'Customers & Delivery', '#customers', 'Account Bot'),
  ('ops',       'Finance & Ops',        '#ops',       'Ops Bot'),
  ('signals',   'Market Signals',       '#signals',   'Signals Bot'),
  ('product',   'Product & Tech',       '#product',   'Product Bot')
on conflict (key) do nothing;

-- 2. Canonical entities (customers, accounts, leads, suppliers, projects synced from your CRM/docs)
create table if not exists public.entities (
  id uuid primary key default gen_random_uuid(),
  external_ref text unique not null,          -- e.g. crm:company:<id>
  entity_type text not null,                  -- e.g. 'customer', 'lead', 'supplier', 'project', 'partner'
  name text not null,
  domains text[] not null default '{}',       -- used for deterministic sender matching
  stream_key text not null references public.streams(key),
  metadata jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

create index if not exists idx_entities_domains on public.entities using gin (domains);

-- 3. Append-only event stream across any connected business platforms
create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  source text not null,                       -- e.g. 'email', 'calendar', 'chat', 'crm', 'files', 'docs'
  provider text not null,                     -- e.g. 'outlook', 'gmail', 'slack', 'hubspot', 'attio', 'notion', 'sharepoint', 'gdrive'
  external_id text not null,
  thread_key text,
  actor_email text,
  actor_name text,
  counterparty_domain text,
  channel_or_folder text,
  is_private_dm boolean not null default false,
  is_bulk_noise boolean not null default false,
  subject text,
  snippet text,
  occurred_at timestamptz not null,
  ingested_at timestamptz not null default now(),
  raw_meta jsonb not null default '{}',
  unique (provider, external_id)
);

create index if not exists idx_events_occurred on public.events (occurred_at desc);
create index if not exists idx_events_thread on public.events (thread_key) where thread_key is not null;

-- 4. Structured memory linked to entities (facts, open tasks, decisions)
create table if not exists public.entity_facts (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.entities(id) on delete cascade,
  fact_key text not null,
  fact_value text not null,
  source_event_id uuid references public.events(id) on delete set null,
  observed_at timestamptz not null default now(),
  unique (entity_id, fact_key)
);

create table if not exists public.open_tasks (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.entities(id) on delete cascade,
  title text not null,
  owner_role text,
  status text not null default 'open' check (status in ('open', 'done', 'dismissed')),
  due_date date,
  source_event_id uuid references public.events(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.decisions (
  id uuid primary key default gen_random_uuid(),
  entity_id uuid not null references public.entities(id) on delete cascade,
  summary text not null,
  decided_at timestamptz not null default now(),
  source_event_id uuid references public.events(id) on delete set null
);

-- 5. Enrichment & webhook dispatch log (tracks the <= 8s enrichment window)
create table if not exists public.event_enrichments (
  event_id uuid primary key references public.events(id) on delete cascade,
  status text not null check (status in ('dropped_private', 'dropped_noise', 'unmatched_hold', 'enriched', 'failed')),
  matched_entity_id uuid references public.entities(id) on delete set null,
  stream_key text references public.streams(key),
  action_needed boolean not null default false,
  enriched_payload jsonb,
  enrichment_ms integer,
  created_at timestamptz not null default now()
);

create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  target_bot text not null,                   -- e.g. stream:customers, personal:<user>
  http_status integer,
  delivered_at timestamptz not null default now()
);

-- 6. Event-driven wakeup for the stateless worker (Postgres LISTEN/NOTIFY)
create or replace function public.notify_event_brain_worker()
returns trigger
language plpgsql
as $$
begin
  perform pg_notify('event_brain_enrich', new.id::text);
  return new;
end;
$$;

drop trigger if exists trg_events_notify_worker on public.events;
create trigger trg_events_notify_worker
after insert on public.events
for each row
execute function public.notify_event_brain_worker();
