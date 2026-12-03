-- ShiftReady: "On site" tick on the shift page, for checking people off against the list as they arrive.
-- Run once in Supabase: SQL Editor > New query > paste > Run. Safe to re-run.
alter table public.offers add column if not exists on_site_at timestamptz;
alter table public.offers add column if not exists on_site_by uuid references public.profiles (id) on delete set null;
