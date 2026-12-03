-- ShiftReady: QR clock-in. Run once in Supabase SQL Editor. Safe to re-run.
--
-- Each site (pool) can have a QR poster. Workers scan it with their own phone to clock in and out: ShiftReady
-- knows them from the links we text them, takes a selfie and checks their location, and stamps the time on the
-- digital sign-in sheet. Anything unusual (not booked, off site, no location, by text, on someone else's phone)
-- is still recorded and waits for the office to check. Nothing changes for a site until its QR code is made.

alter table public.pools add column if not exists clock_code     text;                    -- the poster's code; null = QR clock-in off
alter table public.pools add column if not exists clock_label    text;                    -- site name printed under the QR code
alter table public.pools add column if not exists clock_radius_m integer not null default 300 check (clock_radius_m between 50 and 5000);
alter table public.pools add column if not exists clock_lat      double precision;        -- where the site is (from its shifts' postcode)
alter table public.pools add column if not exists clock_lng      double precision;
create unique index if not exists pools_clock_code_key on public.pools (clock_code) where clock_code is not null;

-- How each sign in / out happened, the selfie, the location check, and anything the office should look at.
alter table public.signin_entries add column if not exists in_via      text;              -- tablet | qr | text | mate | office
alter table public.signin_entries add column if not exists out_via     text;
alter table public.signin_entries add column if not exists in_photo    text;              -- path in the private "documents" bucket
alter table public.signin_entries add column if not exists out_photo   text;
alter table public.signin_entries add column if not exists in_dist_m   integer;           -- metres from the site when they scanned
alter table public.signin_entries add column if not exists out_dist_m  integer;
alter table public.signin_entries add column if not exists flag        text;              -- e.g. "Off site (1.2 km)", "No location", "By text"
alter table public.signin_entries add column if not exists flag_note   text;              -- e.g. "Signed in on Dan Smith's phone"
alter table public.signin_entries add column if not exists flag_cleared_at timestamptz;
alter table public.signin_entries add column if not exists flag_cleared_by uuid references public.profiles (id) on delete set null;

-- Here but not booked: an SSUK worker clocked in at a site with no booking there today. Kept until the office decides.
create table if not exists public.clock_pending (
  id          uuid primary key default gen_random_uuid(),
  pool_id     uuid references public.pools (id) on delete cascade,
  temp_id     uuid not null references public.temps (id) on delete cascade,
  kind        text not null check (kind in ('in', 'out')),
  at          timestamptz not null default now(),
  via         text not null default 'qr',
  photo       text,
  dist_m      integer,
  note        text,
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  shift_id    uuid references public.shifts (id) on delete set null,   -- the shift it was approved onto
  decided_by  uuid references public.profiles (id) on delete set null,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists clock_pending_open_idx on public.clock_pending (status, at desc);
alter table public.clock_pending enable row level security;
drop policy if exists clock_pending_staff on public.clock_pending;
create policy clock_pending_staff on public.clock_pending for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- Registration: does the worker have a smartphone (so the office knows who will text IN and OUT instead).
alter table public.temps add column if not exists has_smartphone boolean;
