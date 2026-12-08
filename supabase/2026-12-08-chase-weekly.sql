-- ShiftReady: chase people who haven't replied to a weekly (multi-day) shift.
-- Records when each person was last chased, so nobody is texted twice within 12 hours.
-- Run once in Supabase → SQL editor. Safe to run more than once.
alter table public.offers add column if not exists chased_at timestamptz;
