-- Run once in Supabase dashboard > SQL Editor.
create table if not exists public.repos (
  id bigint generated always as identity primary key,
  full_name text not null unique,
  url text,
  description text,
  stars int,
  file_count int not null,
  tree jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.repos enable row level security;

create policy "public read" on public.repos for select to anon using (true);
create policy "public insert" on public.repos for insert to anon with check (true);
create policy "public update" on public.repos for update to anon using (true) with check (true);

-- Fixed commit that the cached tree and graph belong to.
alter table public.repos add column if not exists commit_sha text;
-- Layered view cache: classes, functions, objects and imports per file.
alter table public.repos add column if not exists graph jsonb;
