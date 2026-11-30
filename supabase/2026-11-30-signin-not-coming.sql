-- ShiftReady: take someone off a sign-in sheet as "not coming" (e.g. overbooked), from the site tablet or the office.
-- They stay booked in ShiftReady, but drop off the sheet the client gets, so the client never sees a list of no-shows.
-- Their file shows "Taken off at site" on that day. They can be put back.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.
alter table public.signin_entries add column if not exists removed_at      timestamptz;
alter table public.signin_entries add column if not exists removed_note    text;   -- e.g. "Taken off at site by Jamie Wood"
alter table public.signin_entries add column if not exists removed_by_site uuid references public.site_supervisors (id) on delete set null;
alter table public.signin_entries add column if not exists removed_by      uuid references public.profiles (id) on delete set null;
