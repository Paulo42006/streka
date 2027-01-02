-- ============================================================================
-- STREKA — Phase 1 Social Inbox (Gifts, Requests, Dev Updates) & Achievements
--   * Safe to re-run (idempotent DDL + policies).
--   * Run in Supabase SQL Editor after supabase/schema.sql.
--   * Server (streka-server) writes inbox/gift/update rows using
--     SUPABASE_SERVICE_ROLE_KEY so currency transfers & claim locks are atomic.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. INBOX GIFTS (Claimable Strekas Gifts — sender deducted upfront, recipient claims)
-- ----------------------------------------------------------------------------
create table if not exists public.inbox_gifts (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  sender_name text not null default 'Operator' check (char_length(sender_name) <= 24),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  recipient_name text not null default 'Operator' check (char_length(recipient_name) <= 24),
  amount integer not null check (amount between 10 and 5000),
  message text not null default '' check (char_length(message) <= 140),
  status text not null default 'pending' check (status in ('pending', 'claimed')),
  utc_day text not null default to_char(now() at time zone 'utc', 'YYYY-MM-DD'),
  created_at timestamptz not null default now(),
  claimed_at timestamptz null,
  constraint inbox_gifts_no_self check (sender_id <> recipient_id)
);

create index if not exists inbox_gifts_recipient_idx
  on public.inbox_gifts (recipient_id, status, created_at desc);

create index if not exists inbox_gifts_sender_day_idx
  on public.inbox_gifts (sender_id, utc_day);

alter table public.inbox_gifts enable row level security;

revoke all on table public.inbox_gifts from public, anon;
grant select on table public.inbox_gifts to authenticated;

drop policy if exists "inbox_gifts_select_own" on public.inbox_gifts;
create policy "inbox_gifts_select_own"
  on public.inbox_gifts for select
  to authenticated
  using (auth.uid() = recipient_id or auth.uid() = sender_id);
-- Intentionally NO client insert/update/delete policies:
-- all gift sends & atomic claims execute exclusively on streka-server.

-- ----------------------------------------------------------------------------
-- 2. INBOX REQUESTS (Friend / Room / Bunker Requests)
-- ----------------------------------------------------------------------------
create table if not exists public.inbox_requests (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid null references public.profiles(id) on delete cascade,
  sender_name text not null default 'Operator' check (char_length(sender_name) <= 24),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('friend', 'room', 'bunker')),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  responded_at timestamptz null
);

create index if not exists inbox_requests_recipient_idx
  on public.inbox_requests (recipient_id, status, created_at desc);

alter table public.inbox_requests enable row level security;

revoke all on table public.inbox_requests from public, anon;
grant select on table public.inbox_requests to authenticated;

drop policy if exists "inbox_requests_select_own" on public.inbox_requests;
create policy "inbox_requests_select_own"
  on public.inbox_requests for select
  to authenticated
  using (auth.uid() = recipient_id or auth.uid() = sender_id);

-- ----------------------------------------------------------------------------
-- 3. DEV UPDATES / PATCH NOTES (Publicly readable by all players including guests)
-- ----------------------------------------------------------------------------
create table if not exists public.dev_updates (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(trim(title)) between 2 and 80),
  body text not null check (char_length(trim(body)) between 4 and 1500),
  tag text not null default 'patch' check (tag in ('patch', 'event', 'balance', 'feature', 'notice')),
  author text not null default 'Streka Dev' check (char_length(author) <= 32),
  created_at timestamptz not null default now()
);

create index if not exists dev_updates_created_idx
  on public.dev_updates (created_at desc);

alter table public.dev_updates enable row level security;

revoke all on table public.dev_updates from public;
grant select on table public.dev_updates to anon, authenticated;

drop policy if exists "dev_updates_select_all" on public.dev_updates;
create policy "dev_updates_select_all"
  on public.dev_updates for select
  to anon, authenticated
  using (true);
-- Writes happen exclusively on streka-server via verifyAdminToken + service role.

-- ----------------------------------------------------------------------------
-- 4. PLAYER ACHIEVEMENTS (50 Career Achievements + 12 Bunker Trophy Unlocks)
-- ----------------------------------------------------------------------------
create table if not exists public.player_achievements (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  progress jsonb not null default '{}'::jsonb,
  unlocked jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_player_achievements_updated_at on public.player_achievements;
create trigger trg_player_achievements_updated_at
  before update on public.player_achievements
  for each row execute function public.touch_updated_at();

alter table public.player_achievements enable row level security;

revoke all on table public.player_achievements from public;
grant select on table public.player_achievements to anon, authenticated;
grant insert, update on table public.player_achievements to authenticated;

drop policy if exists "player_achievements_select_public" on public.player_achievements;
create policy "player_achievements_select_public"
  on public.player_achievements for select
  to anon, authenticated
  using (true);

drop policy if exists "player_achievements_insert_own" on public.player_achievements;
create policy "player_achievements_insert_own"
  on public.player_achievements for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "player_achievements_update_own" on public.player_achievements;
create policy "player_achievements_update_own"
  on public.player_achievements for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
