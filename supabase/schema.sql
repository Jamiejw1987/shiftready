-- ShiftReady database schema
-- Run this once in Supabase: Dashboard > SQL Editor > New query > paste > Run.
-- Safe to re-run: it only creates things that don't exist yet and replaces functions/policies.

create extension if not exists pgcrypto;

-- ---------- Types ----------
do $$ begin
  create type public.user_role as enum ('admin', 'consultant');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.temp_status as enum ('pending', 'active', 'hold', 'out');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.offer_status as enum ('sent', 'accepted', 'declined', 'standby', 'alerts', 'noshow');
exception when duplicate_object then null; end $$;

-- ---------- Tables ----------

-- Consultants. One row per login (auth.users).
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null,
  email       text not null unique,
  role        public.user_role not null default 'consultant',
  mobile      text,                       -- optional: consultant gets a text when a temp accepts their shift
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Temps. Only compliant temps are added (KISREC remains the system of record for compliance).
create table if not exists public.temps (
  id            uuid primary key default gen_random_uuid(),
  first_name    text not null,
  last_name     text not null,
  mobile        text not null unique,     -- E.164, e.g. +447700900123
  postcode      text not null,
  lat           double precision,
  lng           double precision,
  job_types     text[] not null default '{}',
  status        public.temp_status not null default 'pending',
  optin_token   uuid not null unique default gen_random_uuid(),
  opted_in_at   timestamptz,
  opted_out_at  timestamptz,
  added_by      uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists temps_status_idx on public.temps (status);

create table if not exists public.shifts (
  id             uuid primary key default gen_random_uuid(),
  client         text not null,
  site           text not null,
  site_postcode  text not null,
  lat            double precision,
  lng            double precision,
  shift_date     date not null,
  start_time     time not null,
  end_time       time not null,
  job_type       text not null,
  duties         text[] not null default '{}',
  pay_rate       numeric(8,2) not null check (pay_rate >= 0),
  heads          integer not null check (heads > 0),
  radius_miles   numeric(5,1) not null check (radius_miles > 0),
  ppe            text[] not null default '{}',
  status         text not null default 'open' check (status in ('open', 'filled', 'cancelled')),
  sent_by        uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now()
);
create index if not exists shifts_date_idx on public.shifts (shift_date);

-- One offer per temp per shift. The token is the temp's private link.
create table if not exists public.offers (
  id              uuid primary key default gen_random_uuid(),
  shift_id        uuid not null references public.shifts (id) on delete cascade,
  temp_id         uuid not null references public.temps (id) on delete cascade,
  token           uuid not null unique default gen_random_uuid(),
  distance_miles  numeric(5,1),
  status          public.offer_status not null default 'sent',
  decline_reason  text,
  standby_at      timestamptz,
  ppe_confirmed   boolean not null default false,
  responded_at    timestamptz,
  reminded_at     timestamptz,
  created_at      timestamptz not null default now(),
  unique (shift_id, temp_id)
);
create index if not exists offers_shift_idx on public.offers (shift_id, status);

-- Every text in and out.
create table if not exists public.messages (
  id           uuid primary key default gen_random_uuid(),
  temp_id      uuid references public.temps (id) on delete set null,
  to_number    text,
  from_number  text,
  direction    text not null check (direction in ('out', 'in')),
  kind         text not null,             -- welcome, offer, bulk, reminder, promoted, reply, system
  body         text not null,
  segments     integer,
  provider_id  text,
  status       text,                      -- queued, sent, failed, dry-run, received
  error        text,
  sent_by      uuid references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists messages_temp_idx on public.messages (temp_id, created_at desc);

-- Who did what. actor is null for actions taken by temps or by the system.
create table if not exists public.audit_log (
  id          bigserial primary key,
  actor       uuid references public.profiles (id) on delete set null,
  action      text not null,
  detail      text,
  created_at  timestamptz not null default now()
);
create index if not exists audit_created_idx on public.audit_log (created_at desc);

-- ---------- Access helpers ----------
-- Staff = signed in, active profile, and passed two-factor (aal2).
create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active)
     and coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and p.role = 'admin')
     and coalesce(auth.jwt() ->> 'aal', '') = 'aal2';
$$;

-- ---------- Row level security ----------
alter table public.profiles  enable row level security;
alter table public.temps     enable row level security;
alter table public.shifts    enable row level security;
alter table public.offers    enable row level security;
alter table public.messages  enable row level security;
alter table public.audit_log enable row level security;

drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());
drop policy if exists profiles_admin_write on public.profiles;
create policy profiles_admin_write on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists temps_staff on public.temps;
create policy temps_staff on public.temps for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

drop policy if exists shifts_staff on public.shifts;
create policy shifts_staff on public.shifts for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

drop policy if exists offers_staff on public.offers;
create policy offers_staff on public.offers for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

drop policy if exists messages_staff on public.messages;
create policy messages_staff on public.messages for all to authenticated
  using (public.is_staff()) with check (public.is_staff());

drop policy if exists audit_insert on public.audit_log;
create policy audit_insert on public.audit_log for insert to authenticated
  with check (public.is_staff() and actor = auth.uid());
drop policy if exists audit_admin_read on public.audit_log;
create policy audit_admin_read on public.audit_log for select to authenticated
  using (public.is_admin());

-- ---------- Offer responses (called by the server for the temp's private link) ----------
-- Locks the shift row so two temps can never take the last place at the same time.
create or replace function public.respond_to_offer(p_token uuid, p_action text, p_reason text default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  o public.offers;
  s public.shifts;
  t public.temps;
  filled integer;
begin
  select * into o from public.offers where token = p_token;
  if not found then return 'not_found'; end if;
  select * into s from public.shifts where id = o.shift_id for update;
  select * into o from public.offers where id = o.id for update;
  select * into t from public.temps where id = o.temp_id;

  if s.status = 'cancelled' then return 'cancelled'; end if;
  if o.status = 'noshow' then return 'noshow'; end if;

  if p_action = 'accept' then
    if o.status = 'accepted' then return 'accepted'; end if;
    if t.status <> 'active' then return 'not_active'; end if;
    select count(*) into filled from public.offers where shift_id = s.id and status = 'accepted';
    if filled >= s.heads then return 'full'; end if;
    update public.offers set status = 'accepted', ppe_confirmed = true, responded_at = now(), standby_at = null where id = o.id;
    if filled + 1 >= s.heads then update public.shifts set status = 'filled' where id = s.id; end if;
    insert into public.audit_log (actor, action, detail)
      values (null, 'offer.accepted', t.first_name || ' ' || t.last_name || ' accepted ' || s.client || ' on ' || to_char(s.shift_date, 'Dy DD Mon'));
    return 'accepted';
  elsif p_action = 'decline' then
    if o.status = 'accepted' then return 'accepted'; end if;
    update public.offers set status = 'declined', decline_reason = left(p_reason, 60), responded_at = now(), standby_at = null where id = o.id;
    return 'declined';
  elsif p_action = 'standby' then
    if o.status = 'accepted' then return 'accepted'; end if;
    update public.offers set status = 'standby', standby_at = now(), responded_at = now() where id = o.id;
    return 'standby';
  elsif p_action = 'alerts' then
    if o.status = 'accepted' then return 'accepted'; end if;
    update public.offers set status = 'alerts', responded_at = now(), standby_at = null where id = o.id;
    return 'alerts';
  elsif p_action = 'reset' then
    update public.offers set status = 'sent', decline_reason = null, standby_at = null
      where id = o.id and status in ('declined', 'standby', 'alerts');
    return 'sent';
  end if;
  return 'invalid';
end $$;

revoke all on function public.respond_to_offer(uuid, text, text) from public, anon, authenticated;
grant execute on function public.respond_to_offer(uuid, text, text) to service_role;

-- Consultant marks a confirmed temp as a no-show. The first person on standby is promoted.
-- Returns the promoted offer id, or null if nobody was on standby.
create or replace function public.mark_no_show(p_offer_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  o public.offers;
  s public.shifts;
  nxt public.offers;
begin
  if not public.is_staff() then raise exception 'not allowed'; end if;
  select * into o from public.offers where id = p_offer_id;
  if not found or o.status <> 'accepted' then raise exception 'offer is not confirmed'; end if;
  select * into s from public.shifts where id = o.shift_id for update;
  update public.offers set status = 'noshow' where id = o.id;

  select * into nxt from public.offers
    where shift_id = s.id and status = 'standby'
    order by standby_at asc limit 1 for update;
  if found then
    update public.offers set status = 'accepted', responded_at = now(), standby_at = null where id = nxt.id;
    return nxt.id;
  end if;
  update public.shifts set status = 'open' where id = s.id and status = 'filled';
  return null;
end $$;

revoke all on function public.mark_no_show(uuid) from public, anon;
grant execute on function public.mark_no_show(uuid) to authenticated;

-- ---------- Tighter access rules (replace the broad staff policies above) ----------

-- Consultants can add and edit temps, but only admins can delete them (GDPR erasure).
drop policy if exists temps_staff on public.temps;
drop policy if exists temps_staff_read on public.temps;
drop policy if exists temps_staff_insert on public.temps;
drop policy if exists temps_staff_update on public.temps;
drop policy if exists temps_admin_delete on public.temps;
create policy temps_staff_read   on public.temps for select to authenticated using (public.is_staff());
create policy temps_staff_insert on public.temps for insert to authenticated with check (public.is_staff());
create policy temps_staff_update on public.temps for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy temps_admin_delete on public.temps for delete to authenticated using (public.is_admin());

-- The text log is a record: consultants can read and add to it, only admins can change or delete it.
drop policy if exists messages_staff on public.messages;
drop policy if exists messages_staff_read on public.messages;
drop policy if exists messages_staff_insert on public.messages;
drop policy if exists messages_admin_update on public.messages;
drop policy if exists messages_admin_delete on public.messages;
create policy messages_staff_read    on public.messages for select to authenticated using (public.is_staff());
create policy messages_staff_insert  on public.messages for insert to authenticated with check (public.is_staff());
create policy messages_admin_update  on public.messages for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy messages_admin_delete  on public.messages for delete to authenticated using (public.is_admin());

-- Shifts and offers can't be deleted outright (cancel instead), so the history stays intact.
drop policy if exists shifts_staff on public.shifts;
drop policy if exists shifts_staff_read on public.shifts;
drop policy if exists shifts_staff_insert on public.shifts;
drop policy if exists shifts_staff_update on public.shifts;
create policy shifts_staff_read   on public.shifts for select to authenticated using (public.is_staff());
create policy shifts_staff_insert on public.shifts for insert to authenticated with check (public.is_staff());
create policy shifts_staff_update on public.shifts for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists offers_staff on public.offers;
drop policy if exists offers_staff_read on public.offers;
drop policy if exists offers_staff_insert on public.offers;
drop policy if exists offers_staff_update on public.offers;
create policy offers_staff_read   on public.offers for select to authenticated using (public.is_staff());
create policy offers_staff_insert on public.offers for insert to authenticated with check (public.is_staff());
create policy offers_staff_update on public.offers for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- Helper functions don't need to be callable by people who aren't signed in.
revoke execute on function public.is_staff() from public, anon;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_staff() to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;

-- ---------- WhatsApp ----------

-- Whether each temp is reachable on WhatsApp: unknown until we try, then yes or no.
alter table public.temps add column if not exists wa_status text not null default 'unknown';
do $$ begin
  alter table public.temps add constraint temps_wa_status_check check (wa_status in ('unknown', 'yes', 'no'));
exception when duplicate_object then null; end $$;

-- Which channel each message used, which offer it was about (so a WhatsApp button tap finds the
-- right shift), and the text version to send if WhatsApp can't deliver it.
alter table public.messages add column if not exists channel text not null default 'sms';
alter table public.messages add column if not exists offer_id uuid references public.offers (id) on delete set null;
alter table public.messages add column if not exists fallback_body text;
alter table public.messages add column if not exists fell_back boolean not null default false;
create index if not exists messages_provider_idx on public.messages (provider_id);


-- ================= Registration (also in 2026-10-27-registration.sql) =================
-- ---------- New temp statuses ----------
-- invited = registration link sent, not filled in yet. review = filled in, waiting for a consultant to check.
alter type public.temp_status add value if not exists 'invited';
alter type public.temp_status add value if not exists 'review';

-- Invited candidates don't have a postcode until they register.
alter table public.temps alter column postcode drop not null;

alter table public.temps add column if not exists reg_token uuid not null default gen_random_uuid();
do $$ begin
  alter table public.temps add constraint temps_reg_token_key unique (reg_token);
exception when duplicate_object or duplicate_table then null; end $$;
alter table public.temps add column if not exists reg_requested_at timestamptz;   -- registration link sent
alter table public.temps add column if not exists registered_at timestamptz;      -- form submitted
alter table public.temps add column if not exists approved_at timestamptz;
alter table public.temps add column if not exists approved_by uuid references public.profiles (id) on delete set null;
-- Right to work
alter table public.temps add column if not exists rtw_route text;                 -- british_irish | share_code
alter table public.temps add column if not exists rtw_checked_at timestamptz;
alter table public.temps add column if not exists rtw_checked_by uuid references public.profiles (id) on delete set null;
alter table public.temps add column if not exists rtw_expires date;               -- null = no time limit
-- Set when the candidate declared a health matter or an unspent conviction: an admin must approve them.
alter table public.temps add column if not exists needs_admin_review boolean not null default false;
alter table public.temps add column if not exists bank_on_file boolean not null default false;
alter table public.temps add column if not exists bank_change_until timestamptz; -- staff-sent "change bank details" link is open until this time
do $$ begin
  alter table public.temps add constraint temps_rtw_route_check check (rtw_route in ('british_irish', 'share_code'));
exception when duplicate_object then null; end $$;

-- ---------- Registration details ----------
-- Columns ending _enc are encrypted by the app (AES-256-GCM) before they reach the database,
-- so they can't be read here, in backups or through the API without the app's key.
create table if not exists public.temp_profiles (
  temp_id            uuid primary key references public.temps (id) on delete cascade,
  dob                date,
  email              text,
  address1           text,
  address2           text,
  town               text,
  ni_enc             text,
  experience         text,
  transport          text,
  own_ppe            text[] not null default '{}',
  availability       text[] not null default '{}',
  share_code         text,
  nok_name           text,
  nok_relationship   text,
  nok_phone          text,
  health_enc         text,             -- { declared: boolean, details: string }
  convictions_enc    text,             -- { declared: boolean, details: string }
  wtr_opt_out        boolean,          -- true = opted out of the 48-hour average weekly limit
  wtr_changed_at     timestamptz,
  wtr_effective      date,             -- when the latest change takes effect (after notice if withdrawing)
  privacy_ack_at     timestamptz,
  messages_consent   boolean,
  signature_name     text,
  signed_at          timestamptz,
  signed_ip          text,
  bank_enc           text,             -- { name, sortCode, account }
  bank_last4         text,
  bank_added_at      timestamptz,
  submitted_at       timestamptz,
  updated_at         timestamptz not null default now()
);

-- Uploaded files (passport photos, right to work check results, licences). Files live in the private
-- "documents" storage bucket; this table records what each one is.
create table if not exists public.temp_documents (
  id           uuid primary key default gen_random_uuid(),
  temp_id      uuid not null references public.temps (id) on delete cascade,
  kind         text not null check (kind in ('passport', 'id', 'rtw_check', 'flt_licence', 'other')),
  path         text not null unique,
  filename     text,
  uploaded_by  uuid references public.profiles (id) on delete set null,   -- null = uploaded by the candidate
  created_at   timestamptz not null default now()
);
create index if not exists temp_documents_temp_idx on public.temp_documents (temp_id);

-- The wording candidates read and sign. Each change is a new version, so you can always see exactly
-- what someone agreed to.
create table if not exists public.app_documents (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('kid', 'terms', 'wtr', 'privacy')),
  version     integer not null,
  title       text not null,
  body        text not null,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (kind, version)
);

create table if not exists public.temp_signatures (
  id           uuid primary key default gen_random_uuid(),
  temp_id      uuid not null references public.temps (id) on delete cascade,
  document_id  uuid not null references public.app_documents (id),
  action       text not null default 'signed',   -- signed | wtr_opt_out | wtr_withdraw
  signed_name  text not null,
  signed_at    timestamptz not null default now(),
  ip           text
);
create index if not exists temp_signatures_temp_idx on public.temp_signatures (temp_id);

-- Standard 48-hour opt-out wording. Admins can change it on the Team > Documents page.
insert into public.app_documents (kind, version, title, body)
select 'wtr', 1, 'Opting out of the 48-hour week',
'Under the Working Time Regulations 1998, you should not work more than 48 hours a week on average (normally averaged over 17 weeks), unless you choose to opt out.

By opting out, you agree that the 48-hour average weekly limit will not apply to you while you work through Staff Selection UK.

Opting out is your choice. You will not be treated less favourably if you decide not to opt out.

You can cancel this opt-out at any time by giving us 7 days'' notice. You can do this from your ShiftReady link, or by telling the office.

Opting out does not affect your rights to rest breaks, daily and weekly rest, or paid holiday.'
where not exists (select 1 from public.app_documents where kind = 'wtr');

-- Starting drafts of the Key Information Document, terms and privacy notice. Admins can change them on Team > Documents.

insert into public.app_documents (kind, version, title, body)
select 'kid', 1, 'Key Information Document', $doc$KEY INFORMATION DOCUMENT

This document tells you the key information about your work through Staff Selection UK Ltd. It does not form part of your contract. Your terms of engagement set out the full terms.

Your name: {full_name}
Date issued: {date}

ABOUT YOUR EMPLOYMENT BUSINESS
Name: Staff Selection UK Ltd (company number 14238416)
Address: 2 Hawk Road, Dewsbury, WF12 7AY
Contact: info@staffselectionuk.com

TYPE OF CONTRACT
You will be engaged on a contract for services as a temporary agency worker. You are a worker, not an employee. We will offer you assignments with our clients from time to time. We don't have to offer you work, and you don't have to accept it.

START DATE AND LENGTH OF ASSIGNMENTS
You can start once your registration and right to work check are complete. Most assignments are individual shifts or short periods. Each shift offer tells you the date, times, place and expected length.

WHO WILL PAY YOU
Staff Selection UK Ltd pays you directly, through PAYE. No umbrella company or other intermediary is involved.

HOW OFTEN YOU WILL BE PAID
Weekly. You are paid every Friday, by 5pm, for the work you did in the previous week.

YOUR RATE OF PAY
Your rate of pay depends on the assignment and is shown on every shift offer before you accept it. It will never be less than the National Minimum Wage or National Living Wage for your age.

EXAMPLE OF PAY
This is an example only. Your actual pay and deductions depend on your rate, your hours and your tax code.
40 hours at £12.71 an hour = £508.40 gross pay for the week.
Income tax (tax code 1257L): £53.30
Employee National Insurance: £21.31
Pension (NEST, 4% of qualifying earnings after tax relief): £15.54
Net pay: £418.25

DEDUCTIONS WE MUST MAKE BY LAW
Income tax and employee National Insurance contributions. If you are enrolled in the workplace pension, your pension contributions.

OTHER DEDUCTIONS
None. We do not make any other deductions from your pay.

FEES
We will never charge you a fee for finding you work.

HOLIDAY
You are entitled to 5.6 weeks' paid holiday a year, including bank holidays, worked out in proportion to the hours you work. Holiday builds up at 12.07% of the hours you work in each pay period. You take holiday as paid time off, booked in advance with us. Holiday pay is calculated in line with the law, normally using your average weekly pay over the previous 52 weeks that you worked. The holiday year runs from 1 January to 31 December.

PENSION
If you are eligible, we will automatically enrol you in our workplace pension with NEST. We pay employer contributions on top of your pay. You can opt out if you wish.

OTHER BENEFITS
Statutory Sick Pay, if you qualify. After 12 weeks in the same role with the same client, you are entitled to the same basic pay and working conditions as if the client had hired you directly (Agency Workers Regulations 2010).

QUESTIONS OR COMPLAINTS
Email info@staffselectionuk.com. You can also contact the Employment Agency Standards Inspectorate at gov.uk/government/organisations/employment-agency-standards-inspectorate.$doc$
where not exists (select 1 from public.app_documents where kind = 'kid');

insert into public.app_documents (kind, version, title, body)
select 'terms', 1, 'Terms of engagement', $doc$TERMS OF ENGAGEMENT FOR TEMPORARY WORKERS

These terms are between Staff Selection UK Ltd (company number 14238416), 2 Hawk Road, Dewsbury, WF12 7AY ("we", "us") and {full_name} ("you"). They apply to every assignment you do through us. Issued: {date}.

1. YOUR STATUS
1.1 You are engaged on a contract for services. You are a worker, not an employee, and these terms do not create a contract of employment between you and us or between you and any client.
1.2 We act as an employment business under the Conduct of Employment Agencies and Employment Businesses Regulations 2003.
1.3 We will pay you for the work you do on assignments, whether or not the client pays us.

2. ASSIGNMENTS
2.1 We may offer you assignments with our clients from time to time. We are not obliged to offer you work and you are not obliged to accept it.
2.2 Each offer will tell you the client, place, date, times, type of work, any safety equipment you need, and your rate of pay. By accepting, you confirm you can attend and that you have any equipment listed.
2.3 There may be periods when no work is available. These terms continue between assignments until either of us ends them.

3. WHAT WE EXPECT FROM YOU
3.1 Arrive on time, follow the client's reasonable instructions, site rules and health and safety procedures, and wear the safety equipment required.
3.2 If you can't attend a shift you have accepted, or you will be late, tell us as soon as possible and before the shift starts.
3.3 Do not accept work directly from a client you were introduced to through us during an assignment without telling us first.
3.4 Keep confidential any information about the client's business that you learn on an assignment.
3.5 Tell us straight away about any accident, injury or near miss at work.
3.6 Tell us if your right to work in the UK, contact details or bank details change.

4. RIGHT TO WORK
4.1 You must have the right to work in the UK. We will check this before your first assignment and again before any time limit expires. We cannot offer you work if your right to work cannot be confirmed.

5. TIMESHEETS
5.1 Your hours are recorded by us or the client and confirmed by the client. Check your hours and tell us of any mistake as soon as you can.

6. PAY
6.1 Your hourly rate for each assignment is set out in the offer. It will never be less than the National Minimum Wage or National Living Wage for your age.
6.2 We pay you weekly, every Friday by 5pm, for the work you did in the previous week, by bank transfer to the account you give us.
6.3 We deduct income tax and National Insurance under PAYE, and pension contributions if you are enrolled. We make no other deductions unless the law requires it or you agree in writing.
6.4 We will give you a payslip each pay day.
6.5 We will never charge you a fee for finding you work.

7. HOLIDAY
7.1 You are entitled to 5.6 weeks' paid holiday in each holiday year (1 January to 31 December), worked out in proportion to the hours you work. Holiday builds up at 12.07% of the hours you work in each pay period.
7.2 To book holiday, tell us at least twice as many days in advance as the holiday you want to take. We may refuse a request with notice where there is a good business reason.
7.3 Holiday pay is calculated in line with the Working Time Regulations 1998, normally using your average weekly pay over the previous 52 weeks you worked.
7.4 Holiday must be taken in the holiday year in which it builds up, except where the law allows it to be carried over. When these terms end, we will pay you for any holiday you have built up but not taken.

8. WORKING TIME AND REST
8.1 You must not work more than an average of 48 hours a week unless you have chosen to opt out in writing. You can cancel an opt-out at any time with 7 days' notice.
8.2 You are entitled to rest breaks, daily and weekly rest in line with the Working Time Regulations 1998.

9. SICKNESS
9.1 If you are ill and can't attend a shift, tell us before the shift starts. You may be entitled to Statutory Sick Pay if you meet the qualifying conditions.

10. PENSION
10.1 If you are eligible, we will automatically enrol you in our workplace pension with NEST and pay employer contributions. You can opt out.

11. AGENCY WORKERS REGULATIONS
11.1 After 12 continuous calendar weeks in the same role with the same client, you are entitled to the same basic working and employment conditions as if the client had recruited you directly, including pay. From day one you are entitled to use the client's shared facilities and to be told about relevant job vacancies.

12. ENDING AN ASSIGNMENT OR THESE TERMS
12.1 Either you or we can end an assignment at any time without notice. We will pay you for all hours worked.
12.2 We may end an assignment straight away if you seriously break these terms or the client's rules, or if the client no longer needs you.
12.3 Either of us can end these terms at any time by telling the other.

13. YOUR DATA
13.1 We use your personal information as explained in our privacy notice.

14. QUESTIONS AND COMPLAINTS
14.1 Email info@staffselectionuk.com. We will respond as soon as we can.

15. GENERAL
15.1 These terms, with each assignment offer, are the whole agreement between us. We may update these terms by telling you in writing, and the new version will apply to assignments you accept after that.
15.2 These terms are governed by the law of England and Wales.$doc$
where not exists (select 1 from public.app_documents where kind = 'terms');

insert into public.app_documents (kind, version, title, body)
select 'privacy', 1, 'Privacy notice', $doc$PRIVACY NOTICE FOR TEMPORARY WORKERS

Staff Selection UK Ltd (company number 14238416), 2 Hawk Road, Dewsbury, WF12 7AY, is the controller of your personal data. Contact us about your data at info@staffselectionuk.com.

WHAT WE COLLECT
- Your name, mobile number, email, address, date of birth and National Insurance number.
- The work you can do, your experience, availability, transport and safety equipment.
- Your nationality and right to work information: your share code and check result, or a copy of your passport.
- Licences and certificates you give us, such as an FLT licence.
- Your emergency contact's name, relationship and phone number. Please tell them you have given us their details.
- Health information you choose to tell us, so we can keep you safe at work and make adjustments.
- Whether you have unspent criminal convictions, and any details you give.
- Your choice about the 48-hour working week, and your signatures on our documents.
- Your bank details, once you are booked onto a shift.
- Shifts offered, accepted, declined and attended, and the messages we exchange with you.

WHY WE USE IT, AND OUR LEGAL BASIS
- To find you work and run your engagement with us (our contract with you).
- To check your right to work, pay you, deduct tax and National Insurance, enrol you in a pension, keep working time records and meet other legal duties (legal obligation).
- To keep you and others safe at work, and contact your emergency contact if needed (legal obligation and legitimate interests; vital interests in an emergency).
- Health information: to meet our health and safety and employment law duties (UK GDPR Article 9(2)(b) and Data Protection Act 2018, Schedule 1, paragraph 1).
- Criminal convictions information: to assess suitability for work, under Data Protection Act 2018, Schedule 1, with an appropriate policy document in place.
- To send you shift offers by text and WhatsApp (your consent, which you can withdraw at any time by replying STOP).

WHO SEES IT
- Our consultants. Health, convictions and bank details are restricted to our admin team, and every view is recorded.
- Clients you work for: your name and what they need to know for the shift. We don't share your health, convictions or bank details with clients without your agreement, unless the law requires it.
- HMRC, NEST (our pension provider), and others where the law requires.
- Companies that run our systems for us: Supabase (secure database and file storage), Vercel (website hosting), Twilio (text messages) and Meta (WhatsApp). Some of these may process data outside the UK, protected by UK-approved safeguards such as the UK International Data Transfer Addendum or the UK-US Data Bridge.

HOW WE PROTECT IT
Your most sensitive details (National Insurance number, health, convictions and bank details) are encrypted. Documents are stored privately and opened only through short-lived secure links. Staff accounts use two-factor sign-in.

HOW LONG WE KEEP IT
- Right to work records: while you work with us and for 2 years after.
- Pay, tax and pension records: 6 years after the end of the tax year they relate to.
- Working time records: at least 2 years.
- Other records: 2 years after you last worked with us or last contacted us, then deleted.

YOUR RIGHTS
You can ask to see, correct or delete your data, ask us to restrict or stop using it, or ask for a copy to take elsewhere. Some data we must keep by law. Email info@staffselectionuk.com.
If you are unhappy with how we use your data, you can complain to the Information Commissioner's Office at ico.org.uk or on 0303 123 1113.

Last updated: October 2026.$doc$
where not exists (select 1 from public.app_documents where kind = 'privacy');

-- ---------- Access rules ----------
alter table public.temp_profiles   enable row level security;
alter table public.temp_documents  enable row level security;
alter table public.app_documents   enable row level security;
alter table public.temp_signatures enable row level security;

drop policy if exists temp_profiles_staff_read on public.temp_profiles;
drop policy if exists temp_profiles_staff_update on public.temp_profiles;
create policy temp_profiles_staff_read   on public.temp_profiles for select to authenticated using (public.is_staff());
create policy temp_profiles_staff_update on public.temp_profiles for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists temp_documents_staff_read on public.temp_documents;
drop policy if exists temp_documents_staff_insert on public.temp_documents;
drop policy if exists temp_documents_admin_delete on public.temp_documents;
create policy temp_documents_staff_read   on public.temp_documents for select to authenticated using (public.is_staff());
create policy temp_documents_staff_insert on public.temp_documents for insert to authenticated with check (public.is_staff());
create policy temp_documents_admin_delete on public.temp_documents for delete to authenticated using (public.is_admin());

drop policy if exists app_documents_staff_read on public.app_documents;
drop policy if exists app_documents_admin_insert on public.app_documents;
create policy app_documents_staff_read   on public.app_documents for select to authenticated using (public.is_staff());
create policy app_documents_admin_insert on public.app_documents for insert to authenticated with check (public.is_admin());

drop policy if exists temp_signatures_staff_read on public.temp_signatures;
create policy temp_signatures_staff_read on public.temp_signatures for select to authenticated using (public.is_staff());

-- ---------- Private file storage ----------
-- No storage policies are added on purpose: nobody can read or upload directly. The app hands out
-- short-lived signed links instead, after checking who is asking.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 15728640,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'])
on conflict (id) do nothing;

-- ShiftReady: allow "proof of NI number" uploads. Run once in Supabase SQL Editor. Safe to re-run.
alter table public.temp_documents drop constraint if exists temp_documents_kind_check;
alter table public.temp_documents add constraint temp_documents_kind_check
  check (kind in ('passport', 'id', 'rtw_check', 'ni_proof', 'flt_licence', 'other'));

-- ================= Requests (also in 2026-10-27-requests.sql) =================
-- Who handles payroll requests (ticked on the Team page). They get a text for every new request.
alter table public.profiles add column if not exists payroll boolean not null default false;

create table if not exists public.temp_requests (
  id             uuid primary key default gen_random_uuid(),
  temp_id        uuid not null references public.temps (id) on delete cascade,
  kind           text not null check (kind in ('holiday', 'p45')),
  status         text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'done')),
  start_date     date,              -- holiday
  end_date       date,              -- holiday
  days           numeric(4,1),      -- holiday: working days requested
  last_day       date,              -- P45: last day worked
  delivery       text check (delivery in ('email', 'post')),   -- P45
  send_to        text,              -- P45: email or address given with the request
  note           text,
  response_note  text,
  handled_by     uuid references public.profiles (id) on delete set null,
  handled_at     timestamptz,
  created_at     timestamptz not null default now()
);
alter table public.temp_requests add column if not exists send_to text;
create index if not exists temp_requests_status_idx on public.temp_requests (status, created_at desc);
create index if not exists temp_requests_temp_idx on public.temp_requests (temp_id, created_at desc);

alter table public.temp_requests enable row level security;
drop policy if exists temp_requests_staff_read on public.temp_requests;
drop policy if exists temp_requests_staff_update on public.temp_requests;
create policy temp_requests_staff_read   on public.temp_requests for select to authenticated using (public.is_staff());
create policy temp_requests_staff_update on public.temp_requests for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- ================= Check-ins (also in 2026-10-27-checkins.sql) =================
-- What happened with each booked temp's check-in.
alter table public.offers add column if not exists checkin_sent_at timestamptz;
alter table public.offers add column if not exists checkin_reply text;          -- yes | no
alter table public.offers add column if not exists checkin_replied_at timestamptz;
alter table public.offers add column if not exists checkin_alerted_at timestamptz;  -- consultant told about no reply

-- A private key the database uses to call ShiftReady's check-in job. Nobody can read this table through the API.
create table if not exists public.app_secrets (name text primary key, value text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;
insert into public.app_secrets (name, value) values ('cron_key', encode(gen_random_bytes(24), 'hex'))
on conflict (name) do nothing;

-- Every 10 minutes, ask ShiftReady to send any check-ins that are due.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.unschedule(jobid) from cron.job where jobname = 'shiftready-checkins';
select cron.schedule(
  'shiftready-checkins',
  '*/10 * * * *',
  $$ select net.http_get(
       url := 'https://shiftready-tan.vercel.app/api/cron/checkins',
       headers := jsonb_build_object('x-cron-key', (select value from public.app_secrets where name = 'cron_key'))
     ) $$
);

-- ShiftReady: nationality on registration. Run once in Supabase SQL Editor. Safe to re-run.
alter table public.temp_profiles add column if not exists nationality text;

-- ShiftReady: weekly shifts. One offer covers several days; temps say which days they can do, consultants book from a week grid.
-- Run once in Supabase SQL Editor. Safe to re-run.
alter table public.shifts add column if not exists series_id uuid;
create index if not exists shifts_series_idx on public.shifts (series_id);
alter table public.offers add column if not exists available boolean;        -- temp's answer for that day (null = not answered)
alter table public.offers add column if not exists available_at timestamptz;

-- ShiftReady: ask temps to confirm when a consultant books them on. Run once in Supabase SQL Editor. Safe to re-run.
alter table public.offers add column if not exists awaiting_confirm boolean not null default false;
alter table public.offers add column if not exists confirm_asked_at timestamptz;

-- ================= Job board applications (also in 2026-11-02-applications.sql) =================
-- Every application a job board pushes to ShiftReady, and what we did with it.
create table if not exists public.job_applications (
  id uuid primary key default gen_random_uuid(),
  source text not null,                       -- cv-library
  external_id text,                           -- the board's own candidate/application id
  job_ref text,
  job_title text,
  first_name text,
  last_name text,
  email text,
  mobile text,                                -- +44 format when it was a valid UK mobile
  phone_raw text,
  postcode text,
  town text,
  cv_path text,                               -- in the private "documents" bucket
  cv_name text,
  temp_id uuid references public.temps(id) on delete set null,
  outcome text not null default 'saved',      -- texted | already_registered | resent | no_mobile | opted_out | not_sent | failed
  detail text,
  payload jsonb,                              -- what the board sent (without the CV file), for troubleshooting
  created_at timestamptz not null default now()
);
create index if not exists job_applications_created on public.job_applications (created_at desc);
create unique index if not exists job_applications_dedupe on public.job_applications (source, external_id, job_ref) where external_id is not null;
alter table public.job_applications enable row level security;
drop policy if exists job_applications_staff on public.job_applications;
create policy job_applications_staff on public.job_applications for select using (public.is_staff());

-- Settings staff can read and admins can change (the text applicants get).
create table if not exists public.app_settings (key text primary key, value text not null, updated_at timestamptz not null default now(), updated_by uuid);
alter table public.app_settings enable row level security;
drop policy if exists app_settings_read on public.app_settings;
create policy app_settings_read on public.app_settings for select using (public.is_staff());
drop policy if exists app_settings_write on public.app_settings;
create policy app_settings_write on public.app_settings for all using (public.is_admin()) with check (public.is_admin());

-- The private key that goes in the address you give CV-Library.
insert into public.app_secrets (name, value) values ('apply_key', encode(gen_random_bytes(18), 'hex'))
on conflict (name) do nothing;

-- Let CVs in Word and text formats be stored as well as PDFs and photos.
update storage.buckets
set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/rtf', 'text/plain']
where id = 'documents';

-- ================= Client portal (also in 2026-11-03-client-portal.sql) =================

-- ---------- Offers: temps can only say they're interested in a client-requested shift ----------
alter type public.offer_status add value if not exists 'interested';

-- ---------- Clients ----------
create table if not exists public.clients (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  cutoff_hours  integer not null default 12 check (cutoff_hours between 0 and 168),  -- later than this before start = urgent, and can't cancel online
  is_test       boolean not null default false,                                       -- demo clients: left out of reports
  active        boolean not null default true,
  created_by    uuid references public.profiles (id) on delete set null,
  created_at    timestamptz not null default now()
);
create unique index if not exists clients_name_key on public.clients (lower(name));

create table if not exists public.client_sites (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete cascade,
  name        text not null,                 -- what the client calls it, e.g. "Bradford"
  address     text not null,
  postcode    text not null,
  lat         double precision,
  lng         double precision,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists client_sites_client_idx on public.client_sites (client_id);

-- People at the client who can sign in. One row per person; their sign-in is an auth.users row with no staff profile.
create table if not exists public.client_users (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients (id) on delete cascade,
  auth_user_id   uuid unique references auth.users (id) on delete set null,
  email          text not null,
  full_name      text,
  mobile         text,
  job_title      text,
  all_sites      boolean not null default true,     -- false = only the sites in client_user_sites
  status         text not null default 'invited' check (status in ('invited', 'active', 'removed')),
  invited_by     uuid references public.profiles (id) on delete set null,
  invited_at     timestamptz not null default now(),
  joined_at      timestamptz,
  last_login_at  timestamptz,
  removed_at     timestamptz,
  created_at     timestamptz not null default now()
);
create unique index if not exists client_users_email_key on public.client_users (lower(email));
create index if not exists client_users_client_idx on public.client_users (client_id);

create table if not exists public.client_user_sites (
  client_user_id  uuid not null references public.client_users (id) on delete cascade,
  site_id         uuid not null references public.client_sites (id) on delete cascade,
  primary key (client_user_id, site_id)
);

-- Saved shifts a client can repeat (e.g. every Friday 14:00-22:00, 5 people).
create table if not exists public.client_templates (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete cascade,
  site_id     uuid not null references public.client_sites (id) on delete cascade,
  name        text not null,
  start_time  time not null,
  end_time    time not null,
  role        text not null,
  headcount   integer not null check (headcount between 1 and 200),
  notes       text,
  created_by  uuid references public.client_users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists client_templates_client_idx on public.client_templates (client_id);

-- A shift a client has asked for. Staff Selection turns it into a shift and books people.
create table if not exists public.client_requests (
  id                 uuid primary key default gen_random_uuid(),
  client_id          uuid not null references public.clients (id) on delete cascade,
  site_id            uuid not null references public.client_sites (id),
  created_by         uuid references public.client_users (id) on delete set null,
  request_date       date not null,
  start_time         time not null,
  end_time           time not null,
  role               text not null,
  headcount          integer not null check (headcount between 1 and 200),
  notes              text,
  status             text not null default 'submitted' check (status in ('submitted', 'acknowledged', 'cancelled')),
  is_urgent          boolean not null default false,
  template_id        uuid references public.client_templates (id) on delete set null,
  acknowledged_by    uuid references public.profiles (id) on delete set null,
  acknowledged_at    timestamptz,
  cancelled_at       timestamptz,
  cancelled_by_client boolean,
  cancel_reason      text,
  filled_notified_at timestamptz,               -- when the client was emailed that it's fully booked
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists client_requests_client_idx on public.client_requests (client_id, request_date);
create index if not exists client_requests_status_idx on public.client_requests (status, created_at desc);

-- Shifts made from a client request: who the client is, which site, and that the office confirms every booking.
alter table public.shifts add column if not exists client_id uuid references public.clients (id) on delete set null;
alter table public.shifts add column if not exists site_id uuid references public.client_sites (id) on delete set null;
alter table public.shifts add column if not exists request_id uuid references public.client_requests (id) on delete set null;
alter table public.shifts add column if not exists confirm_first boolean not null default false;
create index if not exists shifts_request_idx on public.shifts (request_id);
create index if not exists shifts_site_idx on public.shifts (site_id, shift_date);

-- Attendance and rating the client gives each booked temp.
create table if not exists public.client_feedback (
  offer_id        uuid primary key references public.offers (id) on delete cascade,
  client_id       uuid not null references public.clients (id) on delete cascade,
  temp_id         uuid not null references public.temps (id) on delete cascade,
  request_id      uuid references public.client_requests (id) on delete set null,
  attended        boolean,                       -- true = attended, false = no-show
  marked_by       uuid references public.client_users (id) on delete set null,
  marked_at       timestamptz,
  stars           smallint check (stars between 1 and 5),
  return_to_site  boolean,                       -- only asked for 1 or 2 stars
  comment         text,
  rated_by        uuid references public.client_users (id) on delete set null,
  rated_at        timestamptz,
  updated_at      timestamptz not null default now()
);
create index if not exists client_feedback_temp_idx on public.client_feedback (temp_id, client_id);

-- A client said they don't want someone back. Applies to that client's shifts only.
create table if not exists public.client_blocks (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete cascade,
  temp_id     uuid not null references public.temps (id) on delete cascade,
  offer_id    uuid references public.offers (id) on delete set null,
  reason      text,
  created_by  uuid references public.client_users (id) on delete set null,
  created_at  timestamptz not null default now(),
  lifted_at   timestamptz,
  lifted_by   uuid references public.profiles (id) on delete set null,
  lift_note   text
);
create unique index if not exists client_blocks_live_key on public.client_blocks (client_id, temp_id) where lifted_at is null;

-- In-app alerts for the office (new client requests, edits, cancellations, blocks).
create table if not exists public.staff_notifications (
  id          bigserial primary key,
  kind        text not null,
  title       text not null,
  body        text,
  link        text,
  urgent      boolean not null default false,
  client_id   uuid references public.clients (id) on delete cascade,
  request_id  uuid references public.client_requests (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists staff_notifications_created_idx on public.staff_notifications (created_at desc);

alter table public.profiles add column if not exists notif_seen_at timestamptz;
alter table public.profiles add column if not exists client_email_alerts boolean not null default true;  -- each person can mute
alter table public.profiles add column if not exists client_sms_alerts boolean not null default true;    -- admins switch on/off

-- ---------- Audit trail: who at the client did it, and what changed ----------
alter table public.audit_log add column if not exists client_user_id uuid references public.client_users (id) on delete set null;
alter table public.audit_log add column if not exists client_id uuid references public.clients (id) on delete set null;
alter table public.audit_log add column if not exists entity text;
alter table public.audit_log add column if not exists entity_id uuid;
alter table public.audit_log add column if not exists before jsonb;
alter table public.audit_log add column if not exists after jsonb;
create index if not exists audit_client_idx on public.audit_log (client_id, created_at desc);
create index if not exists audit_entity_idx on public.audit_log (entity_id);

-- ---------- Who is signed in at a client ----------
create or replace function public.portal_client_id()
returns uuid language sql stable security definer set search_path = public as $$
  select cu.client_id from public.client_users cu join public.clients c on c.id = cu.client_id
  where cu.auth_user_id = auth.uid() and cu.status in ('invited', 'active') and c.active
  limit 1;
$$;

create or replace function public.portal_site_ok(p_site uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.client_users cu
    join public.clients c on c.id = cu.client_id and c.active
    join public.client_sites s on s.client_id = cu.client_id and s.id = p_site
    where cu.auth_user_id = auth.uid() and cu.status in ('invited', 'active')
      and (cu.all_sites or exists (select 1 from public.client_user_sites x where x.client_user_id = cu.id and x.site_id = p_site))
  );
$$;

revoke execute on function public.portal_client_id() from public, anon;
revoke execute on function public.portal_site_ok(uuid) from public, anon;
grant execute on function public.portal_client_id() to authenticated, service_role;
grant execute on function public.portal_site_ok(uuid) to authenticated, service_role;

-- ---------- Access rules ----------
alter table public.clients             enable row level security;
alter table public.client_sites        enable row level security;
alter table public.client_users        enable row level security;
alter table public.client_user_sites   enable row level security;
alter table public.client_templates    enable row level security;
alter table public.client_requests     enable row level security;
alter table public.client_feedback     enable row level security;
alter table public.client_blocks       enable row level security;
alter table public.staff_notifications enable row level security;

-- Staff: read and write everything here (deletes go through the server).
do $$
declare t text;
begin
  foreach t in array array['clients', 'client_sites', 'client_users', 'client_user_sites', 'client_templates', 'client_requests', 'client_feedback', 'client_blocks', 'staff_notifications'] loop
    execute format('drop policy if exists %I on public.%I', t || '_staff_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_staff_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_staff_update', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_staff())', t || '_staff_read', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_staff())', t || '_staff_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_staff()) with check (public.is_staff())', t || '_staff_update', t);
  end loop;
end $$;

-- Client users: read only their own company's records, and only the sites they look after.
-- They can't write directly: every change goes through ShiftReady, which checks it and records it.
drop policy if exists clients_portal_read on public.clients;
create policy clients_portal_read on public.clients for select to authenticated using (id = public.portal_client_id());
drop policy if exists client_sites_portal_read on public.client_sites;
create policy client_sites_portal_read on public.client_sites for select to authenticated using (public.portal_site_ok(id));
drop policy if exists client_users_portal_read on public.client_users;
create policy client_users_portal_read on public.client_users for select to authenticated using (auth_user_id = auth.uid());
drop policy if exists client_user_sites_portal_read on public.client_user_sites;
create policy client_user_sites_portal_read on public.client_user_sites for select to authenticated
  using (exists (select 1 from public.client_users cu where cu.id = client_user_id and cu.auth_user_id = auth.uid()));
drop policy if exists client_templates_portal_read on public.client_templates;
create policy client_templates_portal_read on public.client_templates for select to authenticated using (public.portal_site_ok(site_id));
drop policy if exists client_requests_portal_read on public.client_requests;
create policy client_requests_portal_read on public.client_requests for select to authenticated using (public.portal_site_ok(site_id));
drop policy if exists client_feedback_portal_read on public.client_feedback;
create policy client_feedback_portal_read on public.client_feedback for select to authenticated using (client_id = public.portal_client_id());

-- ---------- The only way a client sees temps: name, induction flag and their own feedback ----------
-- Staff can call it too (for "View as client"). Never returns mobile, email, address or anything else.
create or replace function public.portal_people(p_request_ids uuid[])
returns table (
  request_id uuid, offer_id uuid, first_name text, last_name text, been_before boolean,
  no_show_by_office boolean, attended boolean, stars smallint, return_to_site boolean, comment text
)
language sql stable security definer set search_path = public as $$
  select r.id, o.id, t.first_name, t.last_name,
    exists (
      select 1 from public.offers po
      join public.shifts ps on ps.id = po.shift_id
      left join public.client_feedback pf on pf.offer_id = po.id
      where po.temp_id = o.temp_id and po.status = 'accepted' and po.id <> o.id
        and ps.site_id = r.site_id and ps.status <> 'cancelled' and ps.shift_date < s.shift_date
        and coalesce(pf.attended, true)
    ),
    o.status = 'noshow',
    f.attended, f.stars, f.return_to_site, f.comment
  from public.client_requests r
  join public.shifts s on s.request_id = r.id and s.status <> 'cancelled'
  join public.offers o on o.shift_id = s.id and o.status in ('accepted', 'noshow')
  join public.temps t on t.id = o.temp_id
  left join public.client_feedback f on f.offer_id = o.id
  where r.id = any (p_request_ids)
    and (public.is_staff() or public.portal_site_ok(r.site_id))
  order by t.first_name, t.last_name;
$$;
revoke execute on function public.portal_people(uuid[]) from public, anon;
grant execute on function public.portal_people(uuid[]) to authenticated, service_role;

-- ---------- Offer replies: interest only on client-requested shifts ----------
-- On a shift with confirm_first, a temp saying YES (or asking for standby) is recorded as "interested".
-- Nobody is booked until someone in the office confirms them.
create or replace function public.respond_to_offer(p_token uuid, p_action text, p_reason text default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  o public.offers;
  s public.shifts;
  t public.temps;
  filled integer;
begin
  select * into o from public.offers where token = p_token;
  if not found then return 'not_found'; end if;
  select * into s from public.shifts where id = o.shift_id for update;
  select * into o from public.offers where id = o.id for update;
  select * into t from public.temps where id = o.temp_id;

  if s.status = 'cancelled' then return 'cancelled'; end if;
  if o.status = 'noshow' then return 'noshow'; end if;

  if s.confirm_first and p_action in ('accept', 'standby') then
    if o.status = 'accepted' then return 'accepted'; end if;
    if o.status = 'interested' then return 'interested'; end if;
    if t.status <> 'active' then return 'not_active'; end if;
    if exists (select 1 from public.client_blocks b where b.client_id = s.client_id and b.temp_id = t.id and b.lifted_at is null) then
      return 'closed';
    end if;
    update public.offers set status = 'interested', ppe_confirmed = true, responded_at = now(), standby_at = null where id = o.id;
    insert into public.audit_log (actor, action, detail, client_id, entity, entity_id)
      values (null, 'offer.interested', t.first_name || ' ' || t.last_name || ' said they can do ' || s.client || ' on ' || to_char(s.shift_date, 'Dy DD Mon'),
              s.client_id, 'shift', s.id);
    return 'interested';
  end if;

  if p_action = 'accept' then
    if o.status = 'accepted' then return 'accepted'; end if;
    if t.status <> 'active' then return 'not_active'; end if;
    select count(*) into filled from public.offers where shift_id = s.id and status = 'accepted';
    if filled >= s.heads then return 'full'; end if;
    update public.offers set status = 'accepted', ppe_confirmed = true, responded_at = now(), standby_at = null where id = o.id;
    if filled + 1 >= s.heads then update public.shifts set status = 'filled' where id = s.id; end if;
    insert into public.audit_log (actor, action, detail)
      values (null, 'offer.accepted', t.first_name || ' ' || t.last_name || ' accepted ' || s.client || ' on ' || to_char(s.shift_date, 'Dy DD Mon'));
    return 'accepted';
  elsif p_action = 'decline' then
    if o.status = 'accepted' then return 'accepted'; end if;
    update public.offers set status = 'declined', decline_reason = left(p_reason, 60), responded_at = now(), standby_at = null where id = o.id;
    return 'declined';
  elsif p_action = 'standby' then
    if o.status = 'accepted' then return 'accepted'; end if;
    update public.offers set status = 'standby', standby_at = now(), responded_at = now() where id = o.id;
    return 'standby';
  elsif p_action = 'alerts' then
    if o.status = 'accepted' then return 'accepted'; end if;
    update public.offers set status = 'alerts', responded_at = now(), standby_at = null where id = o.id;
    return 'alerts';
  elsif p_action = 'reset' then
    update public.offers set status = 'sent', decline_reason = null, standby_at = null
      where id = o.id and status in ('declined', 'standby', 'alerts', 'interested');
    return 'sent';
  end if;
  return 'invalid';
end $$;

revoke all on function public.respond_to_offer(uuid, text, text) from public, anon, authenticated;
grant execute on function public.respond_to_offer(uuid, text, text) to service_role;

-- ================= Clients see confirmed temps only (also in 2026-11-03-client-confirmed.sql) =================
create or replace function public.portal_people(p_request_ids uuid[])
returns table (
  request_id uuid, offer_id uuid, first_name text, last_name text, been_before boolean,
  no_show_by_office boolean, attended boolean, stars smallint, return_to_site boolean, comment text
)
language sql stable security definer set search_path = public as $$
  select r.id, o.id, t.first_name, t.last_name,
    exists (
      select 1 from public.offers po
      join public.shifts ps on ps.id = po.shift_id
      left join public.client_feedback pf on pf.offer_id = po.id
      where po.temp_id = o.temp_id and po.status = 'accepted' and po.id <> o.id
        and ps.site_id = r.site_id and ps.status <> 'cancelled' and ps.shift_date < s.shift_date
        and coalesce(pf.attended, true)
    ),
    o.status = 'noshow',
    f.attended, f.stars, f.return_to_site, f.comment
  from public.client_requests r
  join public.shifts s on s.request_id = r.id and s.status <> 'cancelled'
  join public.offers o on o.shift_id = s.id and o.status in ('accepted', 'noshow')
    and not o.awaiting_confirm
  join public.temps t on t.id = o.temp_id
  left join public.client_feedback f on f.offer_id = o.id
  where r.id = any (p_request_ids)
    and (public.is_staff() or public.portal_site_ok(r.site_id))
  order by t.first_name, t.last_name;
$$;
revoke execute on function public.portal_people(uuid[]) from public, anon;
grant execute on function public.portal_people(uuid[]) to authenticated, service_role;

-- ================= Client logos (also in 2026-11-03-client-logo.sql) =================
alter table public.clients add column if not exists logo text;

-- 2026-11-05: driving licence details (see supabase/2026-11-05-driving.sql)
-- Safe to run more than once.

alter table public.temp_profiles
  add column if not exists driving_licence_no    text,
  add column if not exists driving_categories    text[] not null default '{}',
  add column if not exists driving_points        integer,
  add column if not exists driving_check_code    text,
  add column if not exists driving_check_code_at timestamptz,
  add column if not exists licence_checked_at    timestamptz,
  add column if not exists licence_checked_by    uuid references public.profiles (id) on delete set null,
  add column if not exists licence_check_notes   text;

-- Photos of driving licences.
alter table public.temp_documents drop constraint if exists temp_documents_kind_check;
alter table public.temp_documents add constraint temp_documents_kind_check
  check (kind in ('passport', 'id', 'rtw_check', 'ni_proof', 'flt_licence', 'driving_licence', 'other'));

-- People the consultant unticked when sending a shift: "Send to more temps" leaves them unticked (13 Nov 2026).
alter table public.shifts add column if not exists left_out uuid[] not null default '{}';

-- ================= Ongoing workers, no messages, silent imports (also in 2026-11-16-ongoing-workers.sql) =================

-- 1. No messages: when ticked, ShiftReady sends this worker nothing at all (texts, WhatsApp or email),
--    whoever presses the button and whatever the message. Each blocked message is still recorded as "suppressed".
--    Reason: 'ongoing' (working at a client week in week out), 'imported' (brought in from another system), 'manual'.
alter table public.temps add column if not exists no_comms        boolean not null default false;
alter table public.temps add column if not exists no_comms_reason text;
alter table public.temps add column if not exists no_comms_at     timestamptz;
alter table public.temps add column if not exists no_comms_by     uuid references public.profiles (id) on delete set null;
create index if not exists temps_no_comms_idx on public.temps (no_comms) where no_comms;

-- 2. Imported records: where they came from and their ID in the old system.
alter table public.temps add column if not exists imported_at   timestamptz;
alter table public.temps add column if not exists import_source text;
alter table public.temps add column if not exists external_ref  text;
create index if not exists temps_external_ref_idx on public.temps (external_ref) where external_ref is not null;

-- 3. Ongoing assignments: a worker working at a client week in week out, with or without an end date.
--    Still working there = end_date is blank (or in the future).
create table if not exists public.client_workers (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients (id) on delete cascade,
  site_id     uuid references public.client_sites (id) on delete set null,
  temp_id     uuid not null references public.temps (id) on delete cascade,
  job_title   text,
  start_date  date not null default current_date,
  end_date    date,
  notes       text,
  added_by    uuid references public.profiles (id) on delete set null,
  ended_by    uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  check (end_date is null or end_date >= start_date)
);
create index if not exists client_workers_client_idx on public.client_workers (client_id);
create index if not exists client_workers_temp_idx on public.client_workers (temp_id);
-- One open assignment per worker per client.
create unique index if not exists client_workers_open_key on public.client_workers (client_id, temp_id) where end_date is null;

alter table public.client_workers enable row level security;
drop policy if exists client_workers_staff_read on public.client_workers;
drop policy if exists client_workers_staff_insert on public.client_workers;
drop policy if exists client_workers_staff_update on public.client_workers;
create policy client_workers_staff_read   on public.client_workers for select to authenticated using (public.is_staff());
create policy client_workers_staff_insert on public.client_workers for insert to authenticated with check (public.is_staff());
create policy client_workers_staff_update on public.client_workers for update to authenticated using (public.is_staff()) with check (public.is_staff());

-- ===== Client induction packs and site supervisor logins (17 Nov 2026, also in 2026-11-17-inductions.sql) =====
-- How it fits together
--   induction_packs      one per client induction (e.g. "DHL / EVRi agency induction")
--   induction_docs       the client's own PDFs in the pack, in order (files live in the private "documents" bucket)
--   temp_inductions      a pack sent to one temp: their private link, the details printed on the form, and progress
--   induction_marks      every tick, initial and signature the temp gives, page by page, with time, IP and device
--   site_supervisors     limited logins for the person running day one on site: they only upload the signed sheet

-- ---------- Packs ----------
create table if not exists public.induction_packs (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  client_id       uuid references public.clients (id) on delete set null,
  default_site    text,                      -- printed on the form, e.g. "Coventry Hub"
  default_scope   text,                      -- e.g. "Warehouse Operative"
  default_arrival text,                      -- e.g. "18:00"
  agency_name     text not null default 'Staff Selection UK Ltd',
  active          boolean not null default true,
  created_by      uuid references public.profiles (id) on delete set null,
  created_at      timestamptz not null default now()
);

create table if not exists public.induction_docs (
  id           uuid primary key default gen_random_uuid(),
  pack_id      uuid not null references public.induction_packs (id) on delete cascade,
  position     integer not null default 0,
  title        text not null,
  path         text not null,                -- original PDF, untouched
  page_count   integer not null check (page_count > 0),
  page_sizes   jsonb not null default '[]',  -- [[width, height], ...] in PDF points
  page_images  text[] not null default '{}', -- one picture per page, shown to the temp
  template     text,                         -- known client form with printed fields, e.g. 'evri_hse_v12'
  in_app       boolean not null default true,  -- the temp reads and signs it in ShiftReady
  sign_mode    text not null default 'document' check (sign_mode in ('document', 'every_page')),
  site_pages   integer[] not null default '{}', -- pages printed for the day-one paper sign-off
  archived_at  timestamptz,                  -- taken out of the pack; kept so signed packs still open
  created_at   timestamptz not null default now()
);
create index if not exists induction_docs_pack_idx on public.induction_docs (pack_id, position);

-- ---------- Sent to a temp ----------
create table if not exists public.temp_inductions (
  id             uuid primary key default gen_random_uuid(),
  temp_id        uuid not null references public.temps (id) on delete cascade,
  pack_id        uuid not null references public.induction_packs (id),
  doc_ids        uuid[] not null,            -- the pack exactly as it was when sent
  token          uuid not null unique default gen_random_uuid(),
  answers        jsonb not null default '{}', -- site, scope, start date, arrival time, safety footwear
  sent_by        uuid references public.profiles (id) on delete set null,
  sent_at        timestamptz not null default now(),
  started_at     timestamptz,
  signed_at      timestamptz,                -- temp finished every page and signature
  signed_ip      text,
  checked_at     timestamptz,                -- office checked the signatures: OK to go to site
  checked_by     uuid references public.profiles (id) on delete set null,
  site_signed_at timestamptz,                -- photo of the signed day-one sheet uploaded
  site_by_staff  uuid references public.profiles (id) on delete set null,
  site_by_supervisor uuid,                   -- references site_supervisors (added below)
  cancelled_at   timestamptz,
  created_at     timestamptz not null default now()
);
create index if not exists temp_inductions_temp_idx on public.temp_inductions (temp_id);

create table if not exists public.induction_marks (
  id            uuid primary key default gen_random_uuid(),
  induction_id  uuid not null references public.temp_inductions (id) on delete cascade,
  doc_id        uuid not null references public.induction_docs (id),
  page          integer not null,            -- 1-based page; 0 = signature for the whole document
  read_ok       boolean not null default false,
  understood_ok boolean not null default false,
  signature     text,                        -- finger-drawn signature or initials (PNG data URL)
  signed_name   text,
  at            timestamptz not null default now(),
  ip            text,
  user_agent    text,
  unique (induction_id, doc_id, page)
);

-- ---------- Site supervisor logins ----------
create table if not exists public.site_supervisors (
  id             uuid primary key default gen_random_uuid(),
  username       text not null,
  full_name      text not null,
  password_hash  text not null,               -- scrypt, set by the app
  client_id      uuid references public.clients (id) on delete set null,  -- only this client's shifts (blank = all)
  active         boolean not null default true,
  session_version integer not null default 1, -- bumped to sign them out everywhere
  last_login_at  timestamptz,
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now()
);
create unique index if not exists site_supervisors_username_key on public.site_supervisors (lower(username));
do $$ begin
  alter table public.temp_inductions add constraint temp_inductions_supervisor_fk
    foreign key (site_by_supervisor) references public.site_supervisors (id) on delete set null;
exception when duplicate_object then null; end $$;

-- The photo of the signed paper sheet is kept with the temp's other documents.
alter table public.temp_documents add column if not exists induction_id uuid references public.temp_inductions (id) on delete set null;
alter table public.temp_documents drop constraint if exists temp_documents_kind_check;
alter table public.temp_documents add constraint temp_documents_kind_check
  check (kind in ('passport', 'id', 'rtw_check', 'ni_proof', 'flt_licence', 'driving_licence', 'other', 'induction_site'));

-- ---------- Security: office staff only. Temps and supervisors go through the app's server. ----------
alter table public.induction_packs  enable row level security;
alter table public.induction_docs   enable row level security;
alter table public.temp_inductions  enable row level security;
alter table public.induction_marks  enable row level security;
alter table public.site_supervisors enable row level security;

drop policy if exists induction_packs_staff on public.induction_packs;
create policy induction_packs_staff on public.induction_packs for select to authenticated using (public.is_staff());
drop policy if exists induction_packs_admin on public.induction_packs;
create policy induction_packs_admin on public.induction_packs for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists induction_docs_staff on public.induction_docs;
create policy induction_docs_staff on public.induction_docs for select to authenticated using (public.is_staff());
drop policy if exists induction_docs_admin on public.induction_docs;
create policy induction_docs_admin on public.induction_docs for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists temp_inductions_staff_read on public.temp_inductions;
create policy temp_inductions_staff_read on public.temp_inductions for select to authenticated using (public.is_staff());
drop policy if exists temp_inductions_staff_insert on public.temp_inductions;
create policy temp_inductions_staff_insert on public.temp_inductions for insert to authenticated with check (public.is_staff());
drop policy if exists temp_inductions_staff_update on public.temp_inductions;
create policy temp_inductions_staff_update on public.temp_inductions for update to authenticated using (public.is_staff()) with check (public.is_staff());

drop policy if exists induction_marks_staff_read on public.induction_marks;
create policy induction_marks_staff_read on public.induction_marks for select to authenticated using (public.is_staff());

-- Supervisors' password hashes are never readable through the API: admins manage them through the app's server.
drop policy if exists site_supervisors_none on public.site_supervisors;

-- ===== Hidden pages in client induction documents (17 Nov 2026, also in 2026-11-17b-hidden-pages.sql) =====
alter table public.induction_docs add column if not exists hidden_pages integer[] not null default '{}';

-- ===== Manual handling assessment in the app (17 Nov 2026, also in 2026-11-17c-mh-assessment.sql) =====
create table if not exists public.induction_assessments (
  id            uuid primary key default gen_random_uuid(),
  induction_id  uuid not null references public.temp_inductions (id) on delete cascade,
  kind          text not null default 'mh_practical',
  answers       jsonb not null,               -- { itemId: true (Yes) | false (No) }
  location      text,
  trainer_name  text not null,
  coaching      text,                         -- sections where corrective coaching was given
  candidate_sig text not null,                -- PNG data URL
  trainer_sig   text not null,
  by_staff      uuid references public.profiles (id) on delete set null,
  by_supervisor uuid references public.site_supervisors (id) on delete set null,
  ip            text,
  at            timestamptz not null default now()
);
create index if not exists induction_assessments_ind_idx on public.induction_assessments (induction_id);
alter table public.induction_assessments enable row level security;
drop policy if exists induction_assessments_staff_read on public.induction_assessments;
create policy induction_assessments_staff_read on public.induction_assessments for select to authenticated using (public.is_staff());

alter table public.temp_documents drop constraint if exists temp_documents_kind_check;
alter table public.temp_documents add constraint temp_documents_kind_check
  check (kind in ('passport', 'id', 'rtw_check', 'ni_proof', 'flt_licence', 'driving_licence', 'other', 'induction_site', 'mh_assessment'));

-- ===== Jobs board (23 Nov 2026, also in 2026-11-23-jobs.sql) =====
create table if not exists public.jobs (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid references public.clients (id) on delete set null,
  client_name    text not null,
  role           text not null,                 -- what they need, e.g. "Warehouse Operative"
  heads          integer not null default 1 check (heads > 0),
  pay_rate       numeric(8,2),                  -- £ per hour to the temp
  charge_rate    numeric(8,2),                  -- £ per hour to the client (admins only see this)
  shift_pattern  text,                          -- e.g. "Nights 18:30-03:00, Mon-Fri"
  start_date     date,
  location       text,                          -- site or postcode
  requirements   text,                          -- e.g. "FLT counterbalance, own safety boots"
  notes          text,
  status         text not null default 'open' check (status in ('open', 'filled', 'closed')),
  created_by     uuid references public.profiles (id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  filled_at      timestamptz
);
create index if not exists jobs_status_idx on public.jobs (status, start_date);

create table if not exists public.job_candidates (
  id        uuid primary key default gen_random_uuid(),
  job_id    uuid not null references public.jobs (id) on delete cascade,
  temp_id   uuid not null references public.temps (id) on delete cascade,
  status    text not null default 'proposed' check (status in ('proposed', 'confirmed', 'started', 'dropped')),
  note      text,
  added_by  uuid references public.profiles (id) on delete set null,
  added_at  timestamptz not null default now(),
  unique (job_id, temp_id)
);
create index if not exists job_candidates_job_idx on public.job_candidates (job_id);

alter table public.jobs enable row level security;
alter table public.job_candidates enable row level security;
drop policy if exists jobs_staff on public.jobs;
create policy jobs_staff on public.jobs for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists job_candidates_staff on public.job_candidates;
create policy job_candidates_staff on public.job_candidates for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- ================= Pools (also in 2026-11-23b-pools.sql) =================

create table if not exists public.pools (
  id             uuid primary key default gen_random_uuid(),
  client         text not null,
  site           text not null,
  site_postcode  text not null,
  client_id      uuid references public.clients (id) on delete set null,
  site_id        uuid references public.client_sites (id) on delete set null,
  client_key     text generated always as (lower(regexp_replace(btrim(client), '\s+', ' ', 'g'))) stored,
  postcode_key   text generated always as (upper(replace(site_postcode, ' ', ''))) stored,
  created_at     timestamptz not null default now()
);
create unique index if not exists pools_site_key on public.pools (client_key, postcode_key);

create table if not exists public.pool_members (
  id          uuid primary key default gen_random_uuid(),
  pool_id     uuid not null references public.pools (id) on delete cascade,
  temp_id     uuid not null references public.temps (id) on delete cascade,
  days        smallint[] not null default '{}',   -- days they want to work: 1 = Mon ... 7 = Sun
  source      text not null default 'shift' check (source in ('shift', 'manual')),
  last_shift  date,                                -- their latest booked shift at this site
  added_at    timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (pool_id, temp_id)
);
create index if not exists pool_members_pool_idx on public.pool_members (pool_id);
create index if not exists pool_members_temp_idx on public.pool_members (temp_id);

alter table public.pools enable row level security;
alter table public.pool_members enable row level security;
drop policy if exists pools_staff on public.pools;
create policy pools_staff on public.pools for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists pool_members_staff on public.pool_members;
create policy pool_members_staff on public.pool_members for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- Puts a booked temp into the pool for that shift's site. Runs on every booking, whichever screen or text made it.
-- Never stops a booking: if anything goes wrong here the booking still goes through.
create or replace function public.pools_on_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare s record; p uuid;
begin
  if new.status <> 'accepted' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'accepted' then return new; end if;
  begin
    select client, site, site_postcode, client_id, site_id, shift_date into s from public.shifts where id = new.shift_id;
    if not found or coalesce(btrim(s.client), '') = '' or coalesce(btrim(s.site_postcode), '') = '' then return new; end if;
    insert into public.pools (client, site, site_postcode, client_id, site_id)
      values (btrim(s.client), btrim(s.site), s.site_postcode, s.client_id, s.site_id)
      on conflict (client_key, postcode_key) do update
        set client_id = coalesce(public.pools.client_id, excluded.client_id), site_id = coalesce(public.pools.site_id, excluded.site_id)
      returning id into p;
    insert into public.pool_members (pool_id, temp_id, source, last_shift) values (p, new.temp_id, 'shift', s.shift_date)
      on conflict (pool_id, temp_id) do update
        set last_shift = greatest(public.pool_members.last_shift, excluded.last_shift);
  exception when others then
    raise warning 'pools_on_booking: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists offers_pools on public.offers;
create trigger offers_pools after insert or update of status on public.offers
  for each row execute function public.pools_on_booking();

-- Fill the pools from everyone already booked on a shift.
insert into public.pools (client, site, site_postcode, client_id, site_id)
select distinct on (lower(regexp_replace(btrim(s.client), '\s+', ' ', 'g')), upper(replace(s.site_postcode, ' ', '')))
       btrim(s.client), btrim(s.site), s.site_postcode, s.client_id, s.site_id
from public.offers o join public.shifts s on s.id = o.shift_id
where o.status = 'accepted' and btrim(s.client) <> '' and btrim(s.site_postcode) <> ''
order by lower(regexp_replace(btrim(s.client), '\s+', ' ', 'g')), upper(replace(s.site_postcode, ' ', '')), s.shift_date desc
on conflict (client_key, postcode_key) do nothing;

insert into public.pool_members (pool_id, temp_id, source, last_shift)
select p.id, o.temp_id, 'shift', max(s.shift_date)
from public.offers o
join public.shifts s on s.id = o.shift_id
join public.pools p on p.client_key = lower(regexp_replace(btrim(s.client), '\s+', ' ', 'g')) and p.postcode_key = upper(replace(s.site_postcode, ' ', ''))
where o.status = 'accepted'
group by p.id, o.temp_id
on conflict (pool_id, temp_id) do update set last_shift = greatest(public.pool_members.last_shift, excluded.last_shift);

-- ================= One shift a day guard (also in 2026-11-24-one-shift-a-day-guard.sql) =================

create or replace function public.one_shift_a_day()
returns trigger language plpgsql security definer set search_path = public as $$
declare d date; other text;
begin
  if new.status not in ('accepted', 'interested') then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('accepted', 'interested') and old.shift_id = new.shift_id then return new; end if;
  -- One at a time per temp, so two accepts at the same moment can't both get through.
  perform pg_advisory_xact_lock(hashtext('one_shift_a_day:' || new.temp_id::text));
  select shift_date into d from public.shifts where id = new.shift_id;
  if d is null then return new; end if;
  select s.client into other
    from public.offers o join public.shifts s on s.id = o.shift_id
   where o.temp_id = new.temp_id and o.id <> new.id and o.shift_id <> new.shift_id
     and o.status in ('accepted', 'interested') and s.status <> 'cancelled' and s.shift_date = d
   limit 1;
  if other is not null then
    raise exception 'This temp already has a shift on % (%). One shift a day.', to_char(d, 'DD Mon'), other using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists offers_one_shift_a_day on public.offers;
create trigger offers_one_shift_a_day before insert or update of status, shift_id on public.offers
  for each row execute function public.one_shift_a_day();

-- ================= Phone confirms (also in 2026-11-25-phone-confirm.sql) =================
alter table public.offers add column if not exists phone_confirmed_at timestamptz;
alter table public.offers add column if not exists phone_confirmed_by uuid references public.profiles (id) on delete set null;

-- ================= Weekly pool availability + reg link notes (also in 2026-11-26-weekly-availability-and-reg-notes.sql) =================

-- 1. Notes on registration links: who it's for ("Coventry tonight, Jamie", "Recent Indeed applications").
alter table public.temps add column if not exists reg_note text;

-- 2. Weekly availability. Every Friday 8am everyone in a pool is texted a link to tick the days they want shifts
--    the following week (Mon-Sun). Their ticks are worker_days. The office can add days (office_on) or take days off
--    (office_off) after a call; office changes win. Days they can do = (worker_days + office_on) - office_off.
create table if not exists public.pool_week (
  id           uuid primary key default gen_random_uuid(),
  pool_id      uuid not null references public.pools (id) on delete cascade,
  temp_id      uuid not null references public.temps (id) on delete cascade,
  week_start   date not null,                        -- the Monday
  worker_days  smallint[] not null default '{}',     -- 1 = Mon ... 7 = Sun, ticked by the worker
  office_on    smallint[] not null default '{}',     -- added by the office
  office_off   smallint[] not null default '{}',     -- taken off by the office
  office_by    uuid references public.profiles (id) on delete set null,
  office_at    timestamptz,
  updated_at   timestamptz not null default now(),
  unique (pool_id, temp_id, week_start)
);
create index if not exists pool_week_pool_idx on public.pool_week (pool_id, week_start);

-- One text per worker per week (covers every pool they're in), with their own link.
create table if not exists public.pool_week_asks (
  id           uuid primary key default gen_random_uuid(),
  temp_id      uuid not null references public.temps (id) on delete cascade,
  week_start   date not null,
  token        uuid not null unique default gen_random_uuid(),
  sent_at      timestamptz,
  reminded_at  timestamptz,
  replied_at   timestamptz,
  created_at   timestamptz not null default now(),
  unique (temp_id, week_start)
);

alter table public.pool_week enable row level security;
alter table public.pool_week_asks enable row level security;
drop policy if exists pool_week_staff on public.pool_week;
create policy pool_week_staff on public.pool_week for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists pool_week_asks_staff on public.pool_week_asks;
create policy pool_week_asks_staff on public.pool_week_asks for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- Runs every 15 minutes; the app decides what's due (Friday 8am texts, Saturday 12pm reminders).
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
select cron.unschedule(jobid) from cron.job where jobname = 'shiftready-availability';
select cron.schedule(
  'shiftready-availability',
  '*/15 * * * *',
  $$ select net.http_get(
       url := 'https://shiftready-tan.vercel.app/api/cron/availability',
       headers := jsonb_build_object('x-cron-key', (select value from public.app_secrets where name = 'cron_key'))
     ) $$
);

-- ================= Merge pools (also in 2026-11-27-merge-pools.sql) =================

-- The old pool stays as a hidden pointer, so a new booking with that spelling still finds the right pool.
alter table public.pools add column if not exists merged_into uuid references public.pools (id) on delete set null;

create or replace function public.pools_on_booking()
returns trigger language plpgsql security definer set search_path = public as $$
declare s record; p uuid;
begin
  if new.status <> 'accepted' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'accepted' then return new; end if;
  begin
    select client, site, site_postcode, client_id, site_id, shift_date into s from public.shifts where id = new.shift_id;
    if not found or coalesce(btrim(s.client), '') = '' or coalesce(btrim(s.site_postcode), '') = '' then return new; end if;
    insert into public.pools (client, site, site_postcode, client_id, site_id)
      values (btrim(s.client), btrim(s.site), s.site_postcode, s.client_id, s.site_id)
      on conflict (client_key, postcode_key) do update
        set client_id = coalesce(public.pools.client_id, excluded.client_id), site_id = coalesce(public.pools.site_id, excluded.site_id)
      returning id into p;
    -- Merged away? Use the pool it was merged into.
    select coalesce(merged_into, id) into p from public.pools where id = p;
    insert into public.pool_members (pool_id, temp_id, source, last_shift) values (p, new.temp_id, 'shift', s.shift_date)
      on conflict (pool_id, temp_id) do update
        set last_shift = greatest(public.pool_members.last_shift, excluded.last_shift);
  exception when others then
    raise warning 'pools_on_booking: %', sqlerrm;
  end;
  return new;
end $$;

-- Moves everyone from one pool into another, in one go. People in both keep everything: their days are combined.
create or replace function public.merge_pools(p_from uuid, p_into uuid)
returns json language plpgsql security definer set search_path = public as $$
declare moved int; joined int;
begin
  if not public.is_staff() then raise exception 'Not allowed'; end if;
  if p_from = p_into then raise exception 'Pick a different pool to merge into.'; end if;
  if not exists (select 1 from public.pools where id = p_from and merged_into is null) then raise exception 'That pool has already been merged.'; end if;
  if not exists (select 1 from public.pools where id = p_into and merged_into is null) then raise exception 'The pool to merge into isn''t available.'; end if;

  -- People in both pools: combine their usual days, keep their latest shift there.
  update public.pool_members t
     set days = array(select distinct d from unnest(t.days || f.days) d order by d),
         last_shift = greatest(t.last_shift, f.last_shift), updated_at = now()
    from public.pool_members f
   where f.pool_id = p_from and t.pool_id = p_into and t.temp_id = f.temp_id;
  get diagnostics joined = row_count;
  delete from public.pool_members f using public.pool_members t
   where f.pool_id = p_from and t.pool_id = p_into and t.temp_id = f.temp_id;
  update public.pool_members set pool_id = p_into where pool_id = p_from;
  get diagnostics moved = row_count;

  -- Weekly answers: combine for anyone with answers in both, move the rest.
  update public.pool_week t
     set worker_days = array(select distinct d from unnest(t.worker_days || f.worker_days) d order by d),
         office_on   = array(select distinct d from unnest(t.office_on || f.office_on) d order by d),
         office_off  = array(select distinct d from unnest(t.office_off || f.office_off) d
                              where d <> all (t.office_on || f.office_on) order by d),
         updated_at = now()
    from public.pool_week f
   where f.pool_id = p_from and t.pool_id = p_into and t.temp_id = f.temp_id and t.week_start = f.week_start;
  delete from public.pool_week f using public.pool_week t
   where f.pool_id = p_from and t.pool_id = p_into and t.temp_id = f.temp_id and t.week_start = f.week_start;
  update public.pool_week set pool_id = p_into where pool_id = p_from;

  -- Keep the old pool as a hidden pointer (and repoint anything merged into it before).
  update public.pools set merged_into = p_into where id = p_from or merged_into = p_from;
  update public.pools t set client_id = coalesce(t.client_id, f.client_id), site_id = coalesce(t.site_id, f.site_id)
    from public.pools f where t.id = p_into and f.id = p_from;
  return json_build_object('moved', moved, 'joined', joined);
end $$;
grant execute on function public.merge_pools(uuid, uuid) to authenticated;

-- ================= Registration days into pools (also in 2026-11-27b-reg-days-to-pools.sql) =================

-- Registration days (Mon..Sun on their profile) as 1 = Mon ... 7 = Sun.
create or replace function public.reg_days(p_temp uuid)
returns smallint[] language sql stable security definer set search_path = public as $$
  select coalesce(array(
    select distinct array_position(array['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], x)::smallint d
      from public.temp_profiles p, unnest(p.availability) x
     where p.temp_id = p_temp and x = any (array['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])
     order by d), '{}')
$$;

-- New pool members start with their registration days (unless days were already set).
create or replace function public.pool_members_reg_days()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(array_length(new.days, 1), 0) = 0 then
    begin new.days := public.reg_days(new.temp_id); exception when others then null; end;
  end if;
  return new;
end $$;
drop trigger if exists pool_members_reg_days on public.pool_members;
create trigger pool_members_reg_days before insert on public.pool_members
  for each row execute function public.pool_members_reg_days();

-- Anyone already in a pool with no usual days ticked: use what they said when they registered.
update public.pool_members m set days = public.reg_days(m.temp_id), updated_at = now()
 where coalesce(array_length(m.days, 1), 0) = 0 and coalesce(array_length(public.reg_days(m.temp_id), 1), 0) > 0;

-- ================= Registration days: new sign-ups only (also in 2026-11-27c-reg-days-new-only.sql) =================
-- Registration days count only for sign-ups submitted on the new form (from 27 Nov 2026, 11:10).
create or replace function public.reg_days(p_temp uuid)
returns smallint[] language sql stable security definer set search_path = public as $$
  select coalesce(array(
    select distinct array_position(array['Mon','Tue','Wed','Thu','Fri','Sat','Sun'], x)::smallint d
      from public.temp_profiles p, unnest(p.availability) x
     where p.temp_id = p_temp and p.submitted_at >= timestamptz '2026-11-27 11:10:00+00'
       and x = any (array['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])
     order by d), '{}')
$$;


-- ================= Sign-in sheets (also in 2026-11-29-signin-sheets.sql) =================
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

-- ================= Sign-in sheets: not coming (also in 2026-11-30-signin-not-coming.sql) =================
alter table public.signin_entries add column if not exists removed_at      timestamptz;
alter table public.signin_entries add column if not exists removed_note    text;   -- e.g. "Taken off at site by Jamie Wood"
alter table public.signin_entries add column if not exists removed_by_site uuid references public.site_supervisors (id) on delete set null;
alter table public.signin_entries add column if not exists removed_by      uuid references public.profiles (id) on delete set null;

-- ================= Shift boards (also in 2026-12-03-shift-boards.sql) =================
create table if not exists public.boards (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null,                       -- the board's own short name, e.g. "coventry"
  title       text not null,                       -- shown at the top, e.g. "Shifts in the Coventry area"
  intro       text,                                -- optional line under the title
  active      boolean not null default true,
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint boards_slug_ok check (slug ~ '^[a-z0-9][a-z0-9-]{1,30}$')
);
create unique index if not exists boards_slug_key on public.boards (slug);

create table if not exists public.board_shifts (
  board_id  uuid not null references public.boards (id) on delete cascade,
  shift_id  uuid not null references public.shifts (id) on delete cascade,
  position  integer not null default 0,
  added_at  timestamptz not null default now(),
  primary key (board_id, shift_id)
);
create index if not exists board_shifts_shift_idx on public.board_shifts (shift_id);

-- One short code per temp per board: /v/<code> opens that board as that temp.
create table if not exists public.board_links (
  code        text primary key,
  board_id    uuid not null references public.boards (id) on delete cascade,
  temp_id     uuid not null references public.temps (id) on delete cascade,
  created_at  timestamptz not null default now(),
  opened_at   timestamptz,                         -- first time they opened it
  unique (board_id, temp_id)
);
create index if not exists board_links_temp_idx on public.board_links (temp_id);

-- Which board a temp said they were interested from (shown to the office).
alter table public.offers add column if not exists via_board uuid references public.boards (id) on delete set null;

alter table public.boards enable row level security;
alter table public.board_shifts enable row level security;
alter table public.board_links enable row level security;
drop policy if exists boards_staff on public.boards;
create policy boards_staff on public.boards for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists board_shifts_staff on public.board_shifts;
create policy board_shifts_staff on public.board_shifts for all to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists board_links_staff on public.board_links;
create policy board_links_staff on public.board_links for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- Reminders: how many times each temp has been texted this board's link, and whether they've had a reminder since.
alter table public.board_links add column if not exists sent_count   integer not null default 0;
alter table public.board_links add column if not exists last_sent_at timestamptz;
alter table public.board_links add column if not exists reminded_at  timestamptz;

-- Stamps a send (or a reminder) on everyone's link in one go.
create or replace function public.board_links_sent(p_board uuid, p_temps uuid[], p_reminder boolean default false)
returns void language sql security definer set search_path = public as $$
  update public.board_links
     set sent_count = sent_count + 1,
         last_sent_at = case when p_reminder then last_sent_at else now() end,
         reminded_at = case when p_reminder then now() else null end
   where board_id = p_board and temp_id = any (p_temps);
$$;
revoke execute on function public.board_links_sent(uuid, uuid[], boolean) from public, anon, authenticated;
grant execute on function public.board_links_sent(uuid, uuid[], boolean) to service_role;

-- ================= Public jobs page (also in 2026-12-03b-jobs-page.sql) =================
alter table public.jobs add column if not exists published    boolean not null default false;
alter table public.jobs add column if not exists advert       text;      -- the job description people read
alter table public.jobs add column if not exists town         text;      -- e.g. Coventry (shown, and used by Google)
alter table public.jobs add column if not exists postcode     text;      -- e.g. CV3 4FR
alter table public.jobs add column if not exists show_client  boolean not null default false;  -- show the client's name publicly
alter table public.jobs add column if not exists closes_on    date;      -- stops showing after this day
alter table public.jobs add column if not exists published_at timestamptz;
create index if not exists jobs_published_idx on public.jobs (published, status);

-- ================= QR clock-in (also in 2026-12-03c-qr-clock.sql) =================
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

-- "On site" tick on the shift page (2026-12-03d-on-site.sql).
alter table public.offers add column if not exists on_site_at timestamptz;
alter table public.offers add column if not exists on_site_by uuid references public.profiles (id) on delete set null;

-- Chase non-repliers on weekly shifts (2026-12-08-chase-weekly.sql).
alter table public.offers add column if not exists chased_at timestamptz;

-- Phone alert for replies to multi-day shifts (2026-12-08b-weekly-reply-alerts.sql).
alter table public.push_subscriptions add column if not exists weekly boolean not null default true;
