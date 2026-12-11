-- PBI-11: catatan pengalaman per fasilitas tempat.
-- Berbeda dari review (place_reviews): tanpa rating, per fasilitas, dan satu pengguna
-- boleh menulis beberapa catatan untuk satu tempat.
-- Tabel ini hanya diakses backend lewat Prisma. Kepemilikan dan batas jumlah catatan
-- dicek di kode Express, jadi tidak ada grant untuk anon/authenticated.

create table if not exists public.place_experience_notes (
  id uuid primary key default gen_random_uuid(),
  place_id uuid not null references public.places(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  facility text not null
    check (facility in ('entrance', 'toilet', 'ramp_elevator', 'parking', 'tactile_path', 'other')),
  note text not null check (char_length(btrim(note)) between 10 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists place_experience_notes_place_idx
  on public.place_experience_notes (place_id, created_at desc);
create index if not exists place_experience_notes_user_idx
  on public.place_experience_notes (user_id, created_at desc);

alter table public.place_experience_notes enable row level security;

revoke all on public.place_experience_notes from public, anon, authenticated;
