-- ============================================================================
-- STREKA BUNKER — Phase 1 Persistence Migration
-- Creates `public.player_bunkers` and `public.bunker_interactions` (24h view/like cooldowns).
-- Safe to run multiple times (idempotent).
-- ============================================================================

create table if not exists public.player_bunkers (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  title text not null default '' check (char_length(title) <= 48),
  bio text not null default '' check (char_length(bio) <= 160),
  unlocked_floors integer[] not null default array[1]::integer[],
  theme_id text not null default 'theme_tactical_concrete',
  lighting_preset text not null default 'tactical_warm',
  backdrop_id text not null default 'underground',
  owned_items text[] not null default array['theme_tactical_concrete']::text[],
  objects jsonb not null default '[]'::jsonb
    check (jsonb_typeof(objects) = 'array' and jsonb_array_length(objects) <= 80),
  views integer not null default 0 check (views >= 0),
  likes integer not null default 0 check (likes >= 0 and likes <= views),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists player_bunkers_likes_idx
  on public.player_bunkers (likes desc, views desc);

-- Tracks per-(bunker_owner, visitor, kind) timestamps for strict 1-per-24h cooldown enforcement.
-- visitor_key format: 'user:<uuid>' or 'guest:<guestId>'
create table if not exists public.bunker_interactions (
  bunker_owner_id uuid not null references public.profiles(id) on delete cascade,
  visitor_key text not null check (char_length(visitor_key) between 4 and 96),
  kind text not null check (kind in ('view', 'like')),
  last_at timestamptz not null default now(),
  primary key (bunker_owner_id, visitor_key, kind)
);

create index if not exists bunker_interactions_owner_kind_idx
  on public.bunker_interactions (bunker_owner_id, kind, last_at desc);

create index if not exists bunker_interactions_last_at_idx
  on public.bunker_interactions (last_at);

-- Ensure updated_at trigger helper exists (defined in schema.sql, safe if run standalone)
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_player_bunkers_updated_at on public.player_bunkers;
create trigger trg_player_bunkers_updated_at
  before update on public.player_bunkers
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- ROW LEVEL SECURITY (RLS)
-- - Everyone (including guests via anon key) can read/preview any account's Bunker.
-- - All mutations (save, floor unlock, item purchase, 24h views/likes) go through
--   the streka-server API using the Supabase service role so Strekas, object caps,
--   and the `likes <= views` invariant cannot be spoofed client-side.
-- ----------------------------------------------------------------------------
alter table public.player_bunkers enable row level security;
alter table public.bunker_interactions enable row level security;

drop policy if exists "player_bunkers_select_all" on public.player_bunkers;
create policy "player_bunkers_select_all"
  on public.player_bunkers for select
  to anon, authenticated
  using (true);

-- No direct client insert/update/delete policies on player_bunkers or bunker_interactions:
-- service-role requests from server/bunkerRoutes.js bypass RLS cleanly.
