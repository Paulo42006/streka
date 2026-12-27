-- ============================================================================
-- STREKA — Supabase SQL Schema (Accounts, Profiles, Stats, Inventory, Friends & DMs)
-- Run this entire script once in the Supabase SQL Editor.
--
-- IMPORTANT AUTH SETTING (Zero Email Friction):
--   In Supabase Dashboard -> Authentication -> Providers -> Email:
--   Turn OFF "Confirm email" so username + password sign-ups log in immediately.
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. PROFILES
-- ----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (
    char_length(username) between 3 and 16
    and username ~ '^[A-Za-z0-9_-]+$'
  ),
  username_lower text generated always as (lower(username)) stored unique,
  level integer not null default 1 check (level >= 1),
  xp integer not null default 0 check (xp >= 0),
  coins integer not null default 250 check (coins >= 0),
  equipped jsonb not null default '{"color":"#ff3b47","head":"bandana","visor":"none","weapon":"default"}'::jsonb,
  selected_kit text not null default 'assault',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists profiles_username_lower_idx on public.profiles (username_lower);

-- ----------------------------------------------------------------------------
-- 2. PLAYER STATS
-- ----------------------------------------------------------------------------
create table if not exists public.player_stats (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  matches_played integer not null default 0 check (matches_played >= 0),
  wins integer not null default 0 check (wins >= 0),
  kills integer not null default 0 check (kills >= 0),
  deaths integer not null default 0 check (deaths >= 0),
  headshots integer not null default 0 check (headshots >= 0),
  nukes_called integer not null default 0 check (nukes_called >= 0),
  time_played_seconds integer not null default 0 check (time_played_seconds >= 0),
  kit_usage jsonb not null default '{"assault":0,"flanker":0,"sniper":0,"breacher":0}'::jsonb,
  favorite_kit text not null default 'assault',
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 3. PLAYER INVENTORY & STREKAS (Currency, Unlocked Kits/Skins & Black Market)
-- ----------------------------------------------------------------------------
create table if not exists public.player_inventory (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  strekas integer not null default 250 check (strekas >= 0),
  unlocked_kits text[] not null default array['assault','flanker']::text[],
  unlocked_skins text[] not null default array[
    'c_crimson','c_cobalt','c_amber','c_lime','c_violet','c_white',
    'h_none','h_bandana','v_none','w_default'
  ]::text[],
  skin_counts jsonb not null default '{
    "c_crimson":1,"c_cobalt":1,"c_amber":1,"c_lime":1,"c_violet":1,"c_white":1,
    "h_none":1,"h_bandana":1,"v_none":1,"w_default":1
  }'::jsonb,
  player_listings jsonb not null default '[]'::jsonb,
  market_history jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- 4. FRIENDSHIPS
-- ----------------------------------------------------------------------------
create table if not exists public.friendships (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  addressee_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint friendships_no_self check (requester_id <> addressee_id)
);

create unique index if not exists friendships_pair_unique_idx
  on public.friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id));

create index if not exists friendships_requester_idx on public.friendships (requester_id, status);
create index if not exists friendships_addressee_idx on public.friendships (addressee_id, status);

-- ----------------------------------------------------------------------------
-- 5. PRIVATE MESSAGES (1-on-1 DMs between accepted friends)
-- ----------------------------------------------------------------------------
create table if not exists public.private_messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid not null references public.profiles(id) on delete cascade,
  receiver_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(trim(body)) between 1 and 500),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  constraint private_messages_no_self check (sender_id <> receiver_id)
);

create index if not exists private_messages_thread_idx
  on public.private_messages (least(sender_id, receiver_id), greatest(sender_id, receiver_id), created_at asc);

create index if not exists private_messages_unread_idx
  on public.private_messages (receiver_id, read_at);

-- ----------------------------------------------------------------------------
-- 6. UPDATED_AT TRIGGER & AUTO-PROVISION ON SIGNUP
-- ----------------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_player_stats_updated_at on public.player_stats;
create trigger trg_player_stats_updated_at
  before update on public.player_stats
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_player_inventory_updated_at on public.player_inventory;
create trigger trg_player_inventory_updated_at
  before update on public.player_inventory
  for each row execute function public.touch_updated_at();

drop trigger if exists trg_friendships_updated_at on public.friendships;
create trigger trg_friendships_updated_at
  before update on public.friendships
  for each row execute function public.touch_updated_at();

create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_raw text;
  v_username text;
begin
  v_raw := regexp_replace(coalesce(new.raw_user_meta_data->>'username', ''), '[^A-Za-z0-9_-]', '', 'g');
  if char_length(v_raw) < 3 then
    v_username := 'Op_' || substr(replace(new.id::text, '-', ''), 1, 8);
  else
    v_username := left(v_raw, 16);
  end if;

  -- Fallback suffix if collision ever occurs concurrently
  if exists (select 1 from public.profiles where username_lower = lower(v_username)) then
    v_username := left(v_username, 11) || '_' || substr(replace(new.id::text, '-', ''), 1, 4);
  end if;

  insert into public.profiles (id, username)
  values (new.id, v_username)
  on conflict (id) do nothing;

  insert into public.player_stats (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  insert into public.player_inventory (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- ----------------------------------------------------------------------------
-- 7. RPC HELPERS (Username availability & Atomic Online Match Stat Persistence)
-- ----------------------------------------------------------------------------
create or replace function public.is_username_available(p_username text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not exists (
    select 1 from public.profiles where username_lower = lower(trim(p_username))
  );
$$;

grant execute on function public.is_username_available(text) to anon, authenticated;

create or replace function public.record_online_match_stats(
  p_kills integer,
  p_deaths integer,
  p_headshots integer,
  p_nukes integer,
  p_time_seconds integer,
  p_kit text,
  p_won boolean,
  p_level integer,
  p_xp integer,
  p_coins integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_usage jsonb;
  v_kit_count integer;
  v_fav text;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  insert into public.player_stats (user_id)
  values (v_uid)
  on conflict (user_id) do nothing;

  select coalesce(kit_usage, '{"assault":0,"flanker":0,"sniper":0,"breacher":0}'::jsonb)
    into v_usage
    from public.player_stats
   where user_id = v_uid
     for update;

  v_kit_count := coalesce((v_usage ->> p_kit)::integer, 0) + 1;
  v_usage := jsonb_set(v_usage, array[p_kit], to_jsonb(v_kit_count), true);

  select key
    into v_fav
    from jsonb_each_text(v_usage)
   order by (value::integer) desc, key asc
   limit 1;

  update public.player_stats
     set matches_played      = matches_played + 1,
         wins                = wins + (case when p_won then 1 else 0 end),
         kills               = kills + greatest(0, coalesce(p_kills, 0)),
         deaths              = deaths + greatest(0, coalesce(p_deaths, 0)),
         headshots           = headshots + greatest(0, coalesce(p_headshots, 0)),
         nukes_called        = nukes_called + greatest(0, coalesce(p_nukes, 0)),
         time_played_seconds = time_played_seconds + greatest(0, coalesce(p_time_seconds, 0)),
         kit_usage           = v_usage,
         favorite_kit        = coalesce(v_fav, p_kit, 'assault'),
         updated_at          = now()
   where user_id = v_uid;

  update public.profiles
     set level        = greatest(level, coalesce(p_level, 1)),
         xp           = greatest(0, coalesce(p_xp, 0)),
         coins        = greatest(0, coalesce(p_coins, 0)),
         selected_kit = coalesce(p_kit, selected_kit),
         updated_at   = now()
   where id = v_uid;

  insert into public.player_inventory (user_id, strekas)
  values (v_uid, greatest(0, coalesce(p_coins, 0)))
  on conflict (user_id) do update
     set strekas    = greatest(0, coalesce(p_coins, 0)),
         updated_at = now();
end;
$$;

grant execute on function public.record_online_match_stats(
  integer, integer, integer, integer, integer, text, boolean, integer, integer, integer
) to authenticated;

-- ----------------------------------------------------------------------------
-- 8. ROW LEVEL SECURITY (RLS)
-- ----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.player_stats enable row level security;
alter table public.player_inventory enable row level security;
alter table public.friendships enable row level security;
alter table public.private_messages enable row level security;

-- Profiles: readable by everyone (friend search / leaderboards), editable by owner
drop policy if exists "profiles_select_all" on public.profiles;
create policy "profiles_select_all"
  on public.profiles for select
  to anon, authenticated
  using (true);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Player Stats: readable by authenticated users, editable by owner
drop policy if exists "player_stats_select_auth" on public.player_stats;
create policy "player_stats_select_auth"
  on public.player_stats for select
  to authenticated
  using (true);

drop policy if exists "player_stats_insert_own" on public.player_stats;
create policy "player_stats_insert_own"
  on public.player_stats for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "player_stats_update_own" on public.player_stats;
create policy "player_stats_update_own"
  on public.player_stats for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Player Inventory: strictly private to owner
drop policy if exists "player_inventory_select_own" on public.player_inventory;
create policy "player_inventory_select_own"
  on public.player_inventory for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "player_inventory_insert_own" on public.player_inventory;
create policy "player_inventory_insert_own"
  on public.player_inventory for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "player_inventory_update_own" on public.player_inventory;
create policy "player_inventory_update_own"
  on public.player_inventory for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Friendships: visible & manageable by either participant
drop policy if exists "friendships_select_participants" on public.friendships;
create policy "friendships_select_participants"
  on public.friendships for select
  to authenticated
  using (auth.uid() = requester_id or auth.uid() = addressee_id);

drop policy if exists "friendships_insert_requester" on public.friendships;
create policy "friendships_insert_requester"
  on public.friendships for insert
  to authenticated
  with check (auth.uid() = requester_id and status = 'pending');

drop policy if exists "friendships_update_participants" on public.friendships;
create policy "friendships_update_participants"
  on public.friendships for update
  to authenticated
  using (auth.uid() = addressee_id or auth.uid() = requester_id)
  with check (auth.uid() = addressee_id or auth.uid() = requester_id);

drop policy if exists "friendships_delete_participants" on public.friendships;
create policy "friendships_delete_participants"
  on public.friendships for delete
  to authenticated
  using (auth.uid() = requester_id or auth.uid() = addressee_id);

-- Private Messages: only between accepted friends
drop policy if exists "private_messages_select_participants" on public.private_messages;
create policy "private_messages_select_participants"
  on public.private_messages for select
  to authenticated
  using (auth.uid() = sender_id or auth.uid() = receiver_id);

drop policy if exists "private_messages_insert_friends_only" on public.private_messages;
create policy "private_messages_insert_friends_only"
  on public.private_messages for insert
  to authenticated
  with check (
    auth.uid() = sender_id
    and exists (
      select 1
        from public.friendships f
       where f.status = 'accepted'
         and (
           (f.requester_id = sender_id and f.addressee_id = receiver_id)
           or (f.requester_id = receiver_id and f.addressee_id = sender_id)
         )
    )
  );

drop policy if exists "private_messages_mark_read" on public.private_messages;
create policy "private_messages_mark_read"
  on public.private_messages for update
  to authenticated
  using (auth.uid() = receiver_id)
  with check (auth.uid() = receiver_id);

-- ----------------------------------------------------------------------------
-- 9. SUPABASE REALTIME PUBLICATION
-- ----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'friendships'
    ) then
      alter publication supabase_realtime add table public.friendships;
    end if;
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'private_messages'
    ) then
      alter publication supabase_realtime add table public.private_messages;
    end if;
  end if;
end;
$$;
