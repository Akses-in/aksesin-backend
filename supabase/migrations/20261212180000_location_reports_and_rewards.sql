-- Migration: Location Report & Reward System
-- Tables: reports, report_images, report_status_history, point_transactions, notifications

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  place_id uuid not null references public.places(id) on delete cascade,
  place_name text not null check (char_length(place_name) between 1 and 255),
  category text not null check (
    category in (
      'scam',
      'inaccurate_info',
      'closed',
      'mismatch_facilities',
      'poor_service',
      'suspicious',
      'other'
    )
  ),
  reason text not null check (char_length(reason) between 10 and 2000),
  status text not null default 'pending' check (
    status in ('pending', 'approved', 'rejected', 'revision_required')
  ),
  admin_id uuid references auth.users(id) on delete set null,
  admin_note text not null default '' check (char_length(admin_note) <= 1000),
  points_awarded integer not null default 0 check (points_awarded >= 0),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists reports_user_idx on public.reports (user_id, created_at desc);
create index if not exists reports_place_idx on public.reports (place_id, created_at desc);
create index if not exists reports_status_idx on public.reports (status, created_at desc);

create table if not exists public.report_images (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  file_name text not null default 'evidence.jpg' check (char_length(file_name) between 1 and 255),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png')),
  file_size integer not null check (file_size between 1 and 2097152),
  image_data text not null,
  created_at timestamptz not null default now()
);

create index if not exists report_images_report_idx on public.report_images (report_id, created_at asc);

create table if not exists public.report_status_history (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.reports(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  actor_name text not null default '' check (char_length(actor_name) <= 120),
  actor_role text not null check (actor_role in ('user', 'admin', 'system')),
  previous_status text check (
    previous_status is null
    or previous_status in ('pending', 'approved', 'rejected', 'revision_required')
  ),
  new_status text not null check (
    new_status in ('pending', 'approved', 'rejected', 'revision_required')
  ),
  note text not null default '' check (char_length(note) <= 1000),
  created_at timestamptz not null default now()
);

create index if not exists report_status_history_report_idx on public.report_status_history (report_id, created_at asc);

create table if not exists public.point_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  report_id uuid not null references public.reports(id) on delete cascade,
  base_points integer not null default 0 check (base_points >= 0),
  bonus_points integer not null default 0 check (bonus_points >= 0),
  total_points integer not null check (total_points >= 0),
  description text not null check (char_length(description) between 1 and 300),
  created_at timestamptz not null default now(),
  constraint point_transactions_report_uniq unique (report_id)
);

create index if not exists point_transactions_user_idx on public.point_transactions (user_id, created_at desc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null check (
    type in (
      'report_submitted',
      'report_approved',
      'report_rejected',
      'report_revision_required',
      'points_awarded'
    )
  ),
  title text not null check (char_length(title) between 1 and 160),
  message text not null check (char_length(message) between 1 and 1000),
  report_id uuid references public.reports(id) on delete cascade,
  deep_link text not null default '/laporan-saya',
  is_read boolean not null default false,
  created_at timestamptz not null default now(),
  read_at timestamptz
);

create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);

-- Row Level Security (RLS)
alter table public.reports enable row level security;
alter table public.report_images enable row level security;
alter table public.report_status_history enable row level security;
alter table public.point_transactions enable row level security;
alter table public.notifications enable row level security;

revoke all on public.reports from public, anon, authenticated;
revoke all on public.report_images from public, anon, authenticated;
revoke all on public.report_status_history from public, anon, authenticated;
revoke all on public.point_transactions from public, anon, authenticated;
revoke all on public.notifications from public, anon, authenticated;

grant select on public.reports to authenticated;
grant select on public.report_images to authenticated;
grant select on public.report_status_history to authenticated;
grant select on public.point_transactions to authenticated;
grant select, update on public.notifications to authenticated;

drop policy if exists "Users can read own reports" on public.reports;
create policy "Users can read own reports" on public.reports
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users can read own report images" on public.report_images;
create policy "Users can read own report images" on public.report_images
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users can read own report status history" on public.report_status_history;
create policy "Users can read own report status history" on public.report_status_history
  for select to authenticated using (
    exists (
      select 1 from public.reports r
      where r.id = report_status_history.report_id
        and r.user_id = (select auth.uid())
    )
  );

drop policy if exists "Users can read own point transactions" on public.point_transactions;
create policy "Users can read own point transactions" on public.point_transactions
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users can read own notifications" on public.notifications;
create policy "Users can read own notifications" on public.notifications
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users can update own notifications" on public.notifications;
create policy "Users can update own notifications" on public.notifications
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
