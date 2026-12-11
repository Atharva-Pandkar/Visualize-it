-- Cached public GitHub activity. Tables have no anon policies; the Edge Function uses the service role.
create table if not exists public.repository_activity_snapshots (
  full_name text primary key,
  commits jsonb not null default '[]'::jsonb,
  files jsonb not null default '[]'::jsonb,
  truncated boolean not null default false,
  fetched_at timestamptz not null default now()
);

create table if not exists public.repository_file_history (
  full_name text not null,
  path text not null,
  commits jsonb not null default '[]'::jsonb,
  fetched_at timestamptz not null default now(),
  primary key (full_name, path)
);

alter table public.repository_activity_snapshots enable row level security;
alter table public.repository_file_history enable row level security;
