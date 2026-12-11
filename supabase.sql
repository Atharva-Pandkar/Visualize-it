-- Run once in Supabase dashboard > SQL Editor.
create table if not exists public.repos (
  id bigint generated always as identity primary key,
  full_name text not null unique check (full_name ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  url text,
  description text,
  stars int,
  file_count int not null check (file_count between 0 and 100000),
  tree jsonb not null check (jsonb_typeof(tree) = 'array' and octet_length(tree::text) <= 10000000),
  created_at timestamptz not null default now()
);

alter table public.repos enable row level security;

grant select, insert on public.repos to anon;
grant usage on sequence public.repos_id_seq to anon;
revoke update, delete on public.repos from anon, authenticated;
create policy "Public repository cache read" on public.repos for select to anon using (true);
create policy "Public repository cache insert" on public.repos for insert to anon
with check (url = 'https://github.com/' || full_name and jsonb_array_length(tree) = file_count);

-- Commit pin and optional analysis cache.
alter table public.repos add column if not exists commit_sha text;
alter table public.repos add column if not exists graph jsonb;

-- Private caches for the optional repository activity Edge Function.
create table if not exists public.repository_activity_snapshots (full_name text primary key, commits jsonb not null default '[]'::jsonb, files jsonb not null default '[]'::jsonb, truncated boolean not null default false, fetched_at timestamptz not null default now());
create table if not exists public.repository_file_history (full_name text not null, path text not null, commits jsonb not null default '[]'::jsonb, fetched_at timestamptz not null default now(), primary key(full_name,path));
alter table public.repository_activity_snapshots enable row level security;
alter table public.repository_file_history enable row level security;
