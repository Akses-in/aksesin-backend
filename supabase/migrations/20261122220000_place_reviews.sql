-- Migrasi: Review dan Rating Aksesibilitas pada Setiap Lokasi
-- Menambahkan tabel place_reviews untuk penilaian multi-aspek aksesibilitas, komentar, dan foto.

create table if not exists public.place_reviews (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  user_name text not null default 'Pengguna Aksesin',
  rating integer not null check (rating between 1 and 5),
  rating_wheelchair integer check (rating_wheelchair is null or rating_wheelchair between 1 and 5),
  rating_tactile_path integer check (rating_tactile_path is null or rating_tactile_path between 1 and 5),
  rating_ramp_elevator integer check (rating_ramp_elevator is null or rating_ramp_elevator between 1 and 5),
  rating_toilet integer check (rating_toilet is null or rating_toilet between 1 and 5),
  rating_entrance integer check (rating_entrance is null or rating_entrance between 1 and 5),
  rating_facilities integer check (rating_facilities is null or rating_facilities between 1 and 5),
  comment text not null check (char_length(comment) between 1 and 2000),
  photos text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint place_reviews_user_place_uniq unique (user_id, place_id)
);

create index if not exists place_reviews_place_idx on public.place_reviews (place_id, created_at desc);
create index if not exists place_reviews_user_idx on public.place_reviews (user_id, created_at desc);

-- Row Level Security (RLS)
alter table public.place_reviews enable row level security;
grant select on public.place_reviews to anon, authenticated;
grant insert, update, delete on public.place_reviews to authenticated;

drop policy if exists "Anyone can read place reviews" on public.place_reviews;
create policy "Anyone can read place reviews" on public.place_reviews
  for select using (true);

drop policy if exists "Users can insert own reviews" on public.place_reviews;
create policy "Users can insert own reviews" on public.place_reviews
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update own reviews" on public.place_reviews;
create policy "Users can update own reviews" on public.place_reviews
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete own reviews" on public.place_reviews;
create policy "Users can delete own reviews" on public.place_reviews
  for delete to authenticated
  using ((select auth.uid()) = user_id);
