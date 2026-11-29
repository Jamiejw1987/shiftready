-- ShiftReady: digital sign-in sheets (replaces the paper "Agency Staff (Pre-Alerted) - Booking In/Out Sheet").
-- - The sheet fills in as people are booked. 2 hours before the shift, it's flagged "Pre-alert due": the office checks it and sends it.
-- - Workers sign in and out on the site supervisor's tablet (/site/signin): signature and time recorded. The supervisor can write on walk-ins.
-- - After the shift, the office checks the completed sheet and sends it (PDF + Excel), choosing who it goes to.
-- Nothing is ever sent to the client automatically. The client's usual emails are set per site on the site's Pools page.
-- Admins can get phone push alerts for every sign in / out and for who's missing 15 minutes after the start.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.

-- Per-site settings live on the pool (a pool is a site: client name + site postcode).
alter table public.pools add column if not exists signin_emails text;     -- comma-separated client addresses
alter table public.pools add column if not exists signin_name   text;     -- site name printed on the sheet, e.g. "DHL Segro Park"

-- Only shifts ticked "Include a sign-in sheet" (usually bigger sites) get one.
alter table public.shifts add column if not exists signin_sheet boolean not null default false;

-- One per shift: what was sent to the client and when.
create table if not exists public.signin_sheets (
  shift_id         uuid primary key references public.shifts (id) on delete cascade,
  prealert_sent_at timestamptz,
  prealert_to      text,
  final_sent_at    timestamptz,
  final_to         text,
  last_error       text,
  updated_at       timestamptz not null default now()
);

-- One per worker per shift: their sign in and sign out on the tablet. Someone added on site by hand has a name and no temp.
create table if not exists public.signin_entries (
  id          uuid primary key default gen_random_uuid(),
  shift_id    uuid not null references public.shifts (id) on delete cascade,
  temp_id     uuid references public.temps (id) on delete cascade,   -- blank for someone added on site by name
  name        text,                 -- added on site by the supervisor (not in ShiftReady / not booked)
  travel      text,                 -- walk / cycle / car / passenger / other
  vehicle     text,                 -- registration / make / model
  work_area   text,
  in_sig      text,                 -- PNG data URL
  in_at       timestamptz,
  in_by       uuid references public.site_supervisors (id) on delete set null,
  out_sig     text,
  out_at      timestamptz,
  out_by      uuid references public.site_supervisors (id) on delete set null,
  break_mins  integer check (break_mins between 0 and 240),
  added_by    uuid references public.site_supervisors (id) on delete set null,
  edited_by   uuid references public.profiles (id) on delete set null,   -- office corrected a time or break
  edited_at   timestamptz,
  updated_at  timestamptz not null default now(),
  unique (shift_id, temp_id),
  check (temp_id is not null or coalesce(btrim(name), '') <> '')
);
create index if not exists signin_entries_temp_idx on public.signin_entries (temp_id, in_at desc);

alter table public.signin_sheets enable row level security;
alter table public.signin_entries enable row level security;
drop policy if exists signin_sheets_staff on public.signin_sheets;
create policy signin_sheets_staff on public.signin_sheets for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists signin_entries_staff on public.signin_entries;
create policy signin_entries_staff on public.signin_entries for all to authenticated using (public.is_staff()) with check (public.is_staff());


-- Admin push notifications (phone): every sign in / out, and who's missing 15 minutes after a sheet shift starts.
-- Each admin turns it on per phone on the Alerts page. The push keys are made by the app and kept in app_secrets.
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  device      text,
  signins     boolean not null default true,   -- every sign in and sign out
  missing     boolean not null default true,   -- who's missing 15 minutes after the start
  created_at  timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;   -- app (service role) only
alter table public.signin_sheets add column if not exists missing_alert_at timestamptz;

-- Every 5 minutes: the "who's missing" alert for sheet shifts that started 15 minutes ago.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.unschedule(jobid) from cron.job where jobname = 'shiftready-signin';
select cron.schedule(
  'shiftready-signin',
  '*/5 * * * *',
  $$ select net.http_get(
       url := 'https://shiftready-tan.vercel.app/api/cron/signin',
       headers := jsonb_build_object('x-cron-key', (select value from public.app_secrets where name = 'cron_key'))
     ) $$
);
