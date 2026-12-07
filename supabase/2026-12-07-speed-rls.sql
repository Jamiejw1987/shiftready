-- Makes every page faster (Temps, Shifts, Planner, Live board, counts in the top bar...).
-- Run once in Supabase → SQL editor. Safe to run more than once.
--
-- Why: the access rules on nearly every table say "only staff can see this" by calling
-- is_staff() / is_admin() / auth.uid(). Written plainly, Postgres runs that check once
-- for EVERY ROW it reads, and each check looks up the profiles table again. With
-- thousands of temps and offers that is thousands of extra lookups per page.
-- Wrapping the call as (select is_staff()) makes Postgres work it out once per query
-- and reuse the answer. Same rules, same security, just checked once instead of per row.
-- (This is Supabase's own recommended fix: "Call functions with select" in their RLS performance guide.)

do $$
declare
  p record;
  q text;
  c text;
  wrap constant text[] := array['is_staff', 'is_admin', 'auth\.uid'];
  f text;
  cmd text;
begin
  for p in
    select schemaname, tablename, policyname, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual, '') ~ '(is_staff|is_admin|auth\.uid)\(\)'
        or coalesce(with_check, '') ~ '(is_staff|is_admin|auth\.uid)\(\)')
  loop
    q := p.qual;
    c := p.with_check;
    foreach f in array wrap loop
      -- Only wrap calls that are not already wrapped ("SELECT is_staff() AS is_staff").
      if q is not null then
        q := regexp_replace(q, '(?<!SELECT )((public\.)?' || f || '\(\))', '(select \1)', 'g');
      end if;
      if c is not null then
        c := regexp_replace(c, '(?<!SELECT )((public\.)?' || f || '\(\))', '(select \1)', 'g');
      end if;
    end loop;

    if q is distinct from p.qual or c is distinct from p.with_check then
      cmd := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
      if q is not null then cmd := cmd || format(' using (%s)', q); end if;
      if c is not null then cmd := cmd || format(' with check (%s)', c); end if;
      execute cmd;
    end if;
  end loop;
end $$;

-- Indexes for the counts shown in the top bar on every page.
create index if not exists temps_status_idx on public.temps (status);
create index if not exists temp_requests_status_idx on public.temp_requests (status);
create index if not exists staff_notifications_created_idx on public.staff_notifications (created_at);
create index if not exists shifts_date_idx on public.shifts (shift_date);
create index if not exists offers_shift_idx on public.offers (shift_id);

-- Check: this should now list no policies (anything listed is still checked per row).
select tablename, policyname
from pg_policies
where schemaname = 'public'
  and (coalesce(qual, '') ~ '(?<!SELECT )(is_staff|is_admin|auth\.uid)\(\)'
    or coalesce(with_check, '') ~ '(?<!SELECT )(is_staff|is_admin|auth\.uid)\(\)');
