-- ShiftReady: phone alert when a temp replies to a multi-day (weekly) shift.
-- Adds an on/off switch per device on the Alerts page (on by default). Safe to run more than once.
alter table public.push_subscriptions add column if not exists weekly boolean not null default true;
