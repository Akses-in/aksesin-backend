create table public.place_contributions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  category text not null,
  address text not null,
  latitude double precision not null,
  longitude double precision not null,
  notes text not null,
  photos jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  rejection_reason text,
  place_id uuid references public.places(id) on delete set null
);

create index place_contributions_user_idx on public.place_contributions (user_id, submitted_at desc);
create index place_contributions_queue_idx on public.place_contributions (status, submitted_at desc, id);

alter table public.place_contributions enable row level security;
revoke all on public.place_contributions from public, anon, authenticated;
grant select (id, user_id, name, category, address, notes, status, submitted_at, rejection_reason)
  on public.place_contributions to authenticated;
create policy place_contributions_read_own on public.place_contributions
  for select to authenticated using ((select auth.uid()) = user_id);
