-- Speeds up the Temps page and shift sending.
-- Run once in Supabase → SQL editor. Safe to run more than once.

-- 1. Look up a temp's offers by person (was scanning the whole offers table).
create index if not exists offers_temp_idx on public.offers (temp_id, status);

-- 2. Each temp's history in one call, worked out inside the database
--    instead of sending every offer ever made to the app.
create or replace function public.temp_work_history(p_ids uuid[] default null)
returns table (temp_id uuid, worked int, offers int, replied boolean)
language sql stable security definer set search_path = public as $$
  select o.temp_id,
         count(*) filter (where o.status = 'accepted' and s.shift_date < (now() at time zone 'Europe/London')::date)::int,
         count(*)::int,
         bool_or(o.responded_at is not null or o.status in ('accepted','declined','interested','standby','noshow'))
  from public.offers o
  join public.shifts s on s.id = o.shift_id
  where public.is_staff() and (p_ids is null or o.temp_id = any(p_ids))
  group by o.temp_id
$$;
grant execute on function public.temp_work_history(uuid[]) to authenticated;
