-- ShiftReady: shift boards. Run once in Supabase SQL Editor. Safe to re-run.
--
-- A board is one short link that shows a set of shifts (e.g. "Coventry" or "Leeds depots"). The office
-- picks which shifts go on it and texts the link in one bulk text with {board} in the message. Each temp
-- gets their own short code in their link, so the board knows who they are without them typing anything.
-- Tapping "I want this one" puts them under Interested on that shift; nobody is booked until the office
-- rings them and confirms.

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
