create table public.site_visitor_registry (
  visitor_hash text primary key check (visitor_hash ~ '^[0-9a-f]{64}$'),
  last_seen timestamptz not null
);

create index site_visitor_registry_last_seen_idx
  on public.site_visitor_registry (last_seen);

alter table public.site_visitor_registry enable row level security;

revoke all on table public.site_visitor_registry from anon, authenticated, public;
