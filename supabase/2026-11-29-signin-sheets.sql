-- ShiftReady: digital sign-in sheets (replaces the paper "Agency Staff (Pre-Alerted) - Booking In/Out Sheet").
-- - 2 hours before a shift starts, the client gets the pre-alert sheet with everyone booked on it (PDF + Excel).
-- - Workers sign in and out on the site supervisor's tablet (/site/signin): signature and time recorded.
-- - When everyone who signed in has signed out, the completed sheet goes to the client (PDF + Excel).
-- Who gets it is set per site on the site's Pools page. Nothing is sent for a site until it's switched on there.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.

-- Per-site settings live on the pool (a pool is a site: client name + site postcode).
alter table public.pools add column if not exists signin_on     boolean not null default false;
alter table public.pools add column if not exists signin_emails text;     -- comma-separated client addresses
alter table public.pools add column if not exists signin_name   text;     -- site name printed on the sheet, e.g. "DHL Segro Park"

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

-- Every 10 minutes: send pre-alerts due (2 hours before start) and completed sheets.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.unschedule(jobid) from cron.job where jobname = 'shiftready-signin';
select cron.schedule(
  'shiftready-signin',
  '*/10 * * * *',
  $$ select net.http_get(
       url := 'https://shiftready-tan.vercel.app/api/cron/signin',
       headers := jsonb_build_object('x-cron-key', (select value from public.app_secrets where name = 'cron_key'))
     ) $$
);
