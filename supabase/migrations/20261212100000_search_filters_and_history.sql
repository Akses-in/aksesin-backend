-- PBI-07 & PBI-08: filter pencarian favorit dan riwayat pencarian pengguna.
-- Tabel privat ini diakses melalui backend Express (Prisma) dengan pemeriksaan
-- token Supabase Auth dan kepemilikan user_id di server. RLS berbasis pemilik
-- tetap diaktifkan sebagai pertahanan berlapis dan akses langsung anon/authenticated dicabut.

create index if not exists places_category_lower_idx
  on public.places (lower(category));

create index if not exists places_accessibility_attrs_gin_idx
  on public.places using gin (accessibility_attributes);

create table if not exists public.saved_search_filters (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 80),
  query text not null default '' check (char_length(query) <= 100),
  category text check (
    category is null or category in (
      'kesehatan',
      'pendidikan',
      'transportasi',
      'perbelanjaan',
      'taman',
      'layanan publik',
      'keuangan',
      'wisata dan budaya',
      'tempat ibadah',
      'lainnya'
    )
  ),
  features text[] not null default '{}' check (
    cardinality(features) <= 6
    and array_position(features, null) is null
    and features <@ array[
      'wheelchair',
      'toilets:wheelchair',
      'ramp',
      'elevator',
      'tactile_paving',
      'capacity:disabled'
    ]::text[]
  ),
  accessibility_status text check (
    accessibility_status is null
    or accessibility_status in ('accessible', 'partial', 'unknown')
  ),
  sort_by text not null default 'relevance' check (
    sort_by in ('relevance', 'distance', 'status')
  ),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint saved_search_filters_criteria_check check (
    btrim(query) <> ''
    or category is not null
    or cardinality(features) > 0
    or accessibility_status is not null
  )
);

create index if not exists saved_search_filters_user_updated_idx
  on public.saved_search_filters (user_id, updated_at desc);

create unique index if not exists saved_search_filters_user_name_uniq_idx
  on public.saved_search_filters (user_id, lower(btrim(name)));

alter table public.saved_search_filters enable row level security;
revoke all on public.saved_search_filters from public, anon, authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'saved_search_filters'
      and policyname = 'Manage own saved search filters'
  ) then
    create policy "Manage own saved search filters"
      on public.saved_search_filters
      for all
      to authenticated
      using ((select auth.uid()) = user_id)
      with check ((select auth.uid()) = user_id);
  end if;
end $$;

create table if not exists public.search_histories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  query text not null default '' check (char_length(query) <= 100),
  category text check (
    category is null or category in (
      'kesehatan',
      'pendidikan',
      'transportasi',
      'perbelanjaan',
      'taman',
      'layanan publik',
      'keuangan',
      'wisata dan budaya',
      'tempat ibadah',
      'lainnya'
    )
  ),
  features text[] not null default '{}' check (
    cardinality(features) <= 6
    and array_position(features, null) is null
    and features <@ array[
      'wheelchair',
      'toilets:wheelchair',
      'ramp',
      'elevator',
      'tactile_paving',
      'capacity:disabled'
    ]::text[]
  ),
  accessibility_status text check (
    accessibility_status is null
    or accessibility_status in ('accessible', 'partial', 'unknown')
  ),
  sort_by text not null default 'relevance' check (
    sort_by in ('relevance', 'distance', 'status')
  ),
  result_count integer not null default 0 check (result_count >= 0),
  searched_at timestamptz not null default now(),
  constraint search_histories_criteria_check check (
    btrim(query) <> ''
    or category is not null
    or cardinality(features) > 0
    or accessibility_status is not null
  )
);

create index if not exists search_histories_user_searched_idx
  on public.search_histories (user_id, searched_at desc);

-- Kompatibilitas idempoten jika tabel search_histories lama sudah ada dengan skema keyword/facilities/status.
alter table public.search_histories
  add column if not exists query text not null default '',
  add column if not exists features text[] not null default '{}',
  add column if not exists accessibility_status text,
  add column if not exists sort_by text not null default 'relevance',
  add column if not exists result_count integer not null default 0;

do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'search_histories' and column_name = 'keyword'
  ) then
    alter table public.search_histories alter column keyword set default '';
    alter table public.search_histories alter column category drop not null;
    alter table public.search_histories alter column category set default null;
    update public.search_histories
    set query = coalesce(nullif(btrim(query), ''), keyword)
    where btrim(query) = '' and btrim(keyword) <> '';
    update public.search_histories
    set category = null
    where category is not null and btrim(category) = '';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'search_histories' and column_name = 'facilities'
  ) then
    alter table public.search_histories alter column facilities set default '{}';
  end if;

  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'search_histories' and column_name = 'status'
  ) then
    alter table public.search_histories alter column status set default '';
    update public.search_histories
    set accessibility_status = status
    where accessibility_status is null and status in ('accessible', 'partial', 'unknown');
  end if;
end $$;

alter table public.search_histories enable row level security;
revoke all on public.search_histories from public, anon, authenticated;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'search_histories'
      and policyname = 'Manage own search histories'
  ) then
    create policy "Manage own search histories"
      on public.search_histories
      for all
      to authenticated
      using ((select auth.uid()) = user_id)
      with check ((select auth.uid()) = user_id);
  end if;
end $$;
