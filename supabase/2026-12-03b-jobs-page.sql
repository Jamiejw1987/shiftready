-- ShiftReady: public jobs page (/jobs-board). Run once in Supabase SQL Editor. Safe to re-run.
--
-- Tick "Show on the jobs page" on a job and it appears on ShiftReady's public jobs page, which Google for Jobs
-- can list for free. People apply with their name and mobile; they're added to ShiftReady, texted their
-- registration link straight away, and show under Sign-ups with a note saying which job they applied for.

alter table public.jobs add column if not exists published    boolean not null default false;
alter table public.jobs add column if not exists advert       text;      -- the job description people read
alter table public.jobs add column if not exists town         text;      -- e.g. Coventry (shown, and used by Google)
alter table public.jobs add column if not exists postcode     text;      -- e.g. CV3 4FR
alter table public.jobs add column if not exists show_client  boolean not null default false;  -- show the client's name publicly
alter table public.jobs add column if not exists closes_on    date;      -- stops showing after this day
alter table public.jobs add column if not exists published_at timestamptz;
create index if not exists jobs_published_idx on public.jobs (published, status);
