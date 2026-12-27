-- ============================================================================
-- STREKA — Admin / God Mode Panel Migration
--   * player_sessions analytics table (insert/update own, SELECT admin only)
--   * player_bans table (enforced in RLS write policies + match-stat RPC)
--   * SECURITY DEFINER admin RPCs (raise exception unless caller is admin)
--
-- BEFORE RUNNING:
--   1. Find your UUID:   select id from public.profiles where username_lower = 'paulo42006';
--   2. Replace the single placeholder <MY_PAULO42006_UUID> below (inside streka_is_admin()).
--      The script intentionally fails to run while the placeholder is still present.
-- Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. ADMIN + BAN HELPERS
-- ----------------------------------------------------------------------------
create or replace function public.streka_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and auth.uid() = '<MY_PAULO42006_UUID>'::uuid;
$$;

revoke all on function public.streka_is_admin() from public;
grant execute on function public.streka_is_admin() to anon, authenticated;

create table if not exists public.player_bans (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  reason text not null default '',
  banned_at timestamptz not null default now(),
  banned_by uuid
);

alter table public.player_bans enable row level security;

-- Banned users may read their own ban row (so the client can show the reason); admin reads all.
drop policy if exists "player_bans_select_own_or_admin" on public.player_bans;
create policy "player_bans_select_own_or_admin"
  on public.player_bans for select
  to authenticated
  using (auth.uid() = user_id or public.streka_is_admin());
-- No insert/update/delete policies: writes happen ONLY through admin_set_ban (SECURITY DEFINER).

create or replace function public.streka_is_banned(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.player_bans where user_id = p_uid);
$$;

revoke all on function public.streka_is_banned(uuid) from public;
grant execute on function public.streka_is_banned(uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 1. BAN ENFORCEMENT ON OWNER WRITE POLICIES (economy / stats can't be written while banned)
-- ----------------------------------------------------------------------------
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id and not public.streka_is_banned(auth.uid()))
  with check (auth.uid() = id and not public.streka_is_banned(auth.uid()));

drop policy if exists "player_stats_insert_own" on public.player_stats;
create policy "player_stats_insert_own"
  on public.player_stats for insert
  to authenticated
  with check (auth.uid() = user_id and not public.streka_is_banned(auth.uid()));

drop policy if exists "player_stats_update_own" on public.player_stats;
create policy "player_stats_update_own"
  on public.player_stats for update
  to authenticated
  using (auth.uid() = user_id and not public.streka_is_banned(auth.uid()))
  with check (auth.uid() = user_id and not public.streka_is_banned(auth.uid()));

drop policy if exists "player_inventory_insert_own" on public.player_inventory;
create policy "player_inventory_insert_own"
  on public.player_inventory for insert
  to authenticated
  with check (auth.uid() = user_id and not public.streka_is_banned(auth.uid()));

drop policy if exists "player_inventory_update_own" on public.player_inventory;
create policy "player_inventory_update_own"
  on public.player_inventory for update
  to authenticated
  using (auth.uid() = user_id and not public.streka_is_banned(auth.uid()))
  with check (auth.uid() = user_id and not public.streka_is_banned(auth.uid()));

-- Re-create match stat RPC with a ban guard (body otherwise identical to schema.sql)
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
  if public.streka_is_banned(v_uid) then
    raise exception 'Account is banned';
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
-- 2. PLAYER SESSIONS (lightweight analytics)
-- ----------------------------------------------------------------------------
create table if not exists public.player_sessions (
  id uuid primary key,
  user_id uuid null references public.profiles(id) on delete set null,
  callsign text not null default '' check (char_length(callsign) <= 24),
  is_guest boolean not null default true,
  source text not null default 'web' check (source in ('itch', 'web')),
  mode text not null default '' check (char_length(mode) <= 16),
  map text not null default '' check (char_length(map) <= 24),
  kit text not null default '' check (char_length(kit) <= 24),
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  duration_seconds integer not null default 0 check (duration_seconds between 0 and 604800)
);

create index if not exists player_sessions_started_idx on public.player_sessions (started_at desc);
create index if not exists player_sessions_user_idx on public.player_sessions (user_id, last_seen_at desc);

alter table public.player_sessions enable row level security;

-- Insert: guests insert anonymous rows (user_id null); accounts may only insert rows tagged with their own uid.
drop policy if exists "player_sessions_insert_own" on public.player_sessions;
create policy "player_sessions_insert_own"
  on public.player_sessions for insert
  to anon, authenticated
  with check (
    (user_id is null and is_guest = true)
    or (user_id = auth.uid() and is_guest = false)
  );

-- Update: same ownership rule. Guest rows are addressed only by their random client-generated UUID
-- (there is NO public SELECT, so rows cannot be enumerated).
drop policy if exists "player_sessions_update_own" on public.player_sessions;
create policy "player_sessions_update_own"
  on public.player_sessions for update
  to anon, authenticated
  using (
    (user_id is null and is_guest = true)
    or user_id = auth.uid()
  )
  with check (
    (user_id is null and is_guest = true)
    or (user_id = auth.uid() and is_guest = false)
  );

-- SELECT: admin only.
drop policy if exists "player_sessions_select_admin" on public.player_sessions;
create policy "player_sessions_select_admin"
  on public.player_sessions for select
  to authenticated
  using (public.streka_is_admin());

-- ----------------------------------------------------------------------------
-- 3. ADMIN RPCs (SECURITY DEFINER + hard admin check)
-- ----------------------------------------------------------------------------
create or replace function public.streka_assert_admin()
returns void
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.streka_is_admin() then
    raise exception 'Forbidden: admin only' using errcode = '42501';
  end if;
end;
$$;

revoke all on function public.streka_assert_admin() from public;

-- 3.1 List / search players
drop function if exists public.admin_list_players(text);
create or replace function public.admin_list_players(search text)
returns table (
  user_id uuid,
  username text,
  level integer,
  xp integer,
  strekas integer,
  unlocked_skins text[],
  unlocked_kits text[],
  kills integer,
  deaths integer,
  wins integer,
  matches_played integer,
  last_seen timestamptz,
  banned boolean,
  ban_reason text,
  created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  perform public.streka_assert_admin();
  return query
  select
    p.id,
    p.username,
    p.level,
    p.xp,
    coalesce(i.strekas, p.coins),
    coalesce(i.unlocked_skins, array[]::text[]),
    coalesce(i.unlocked_kits, array[]::text[]),
    coalesce(s.kills, 0),
    coalesce(s.deaths, 0),
    coalesce(s.wins, 0),
    coalesce(s.matches_played, 0),
    (select max(ps.last_seen_at) from public.player_sessions ps where ps.user_id = p.id),
    (b.user_id is not null),
    coalesce(b.reason, ''),
    p.created_at
  from public.profiles p
  left join public.player_inventory i on i.user_id = p.id
  left join public.player_stats s on s.user_id = p.id
  left join public.player_bans b on b.user_id = p.id
  where coalesce(trim(search), '') = ''
     or p.username_lower like '%' || lower(trim(search)) || '%'
  order by p.updated_at desc
  limit 60;
end;
$$;

-- 3.2 Give / remove Strekas (keeps profiles.coins and player_inventory.strekas aligned)
create or replace function public.admin_give_currency(target_user_id uuid, amount integer)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_new integer;
begin
  perform public.streka_assert_admin();
  if amount is null or abs(amount) > 100000000 then
    raise exception 'Invalid amount';
  end if;

  insert into public.player_inventory (user_id)
  values (target_user_id)
  on conflict (user_id) do nothing;

  update public.player_inventory
     set strekas = greatest(0, strekas::bigint + amount)::integer,
         updated_at = now()
   where user_id = target_user_id
  returning strekas into v_new;

  update public.profiles
     set coins = v_new, updated_at = now()
   where id = target_user_id;

  return v_new;
end;
$$;

-- 3.3 Unlock one skin, or every skin from the client-provided catalog (DB has no skin catalog)
drop function if exists public.admin_unlock_skin(uuid, text, boolean);
create or replace function public.admin_unlock_skin(
  target_user_id uuid,
  skin_id text,
  unlock_all boolean,
  catalog text[] default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_counts jsonb;
  v_id text;
  v_total integer;
begin
  perform public.streka_assert_admin();
  v_ids := case
    when unlock_all then coalesce(
      nullif(catalog, array[]::text[]),
      array[
        'c_crimson','c_cobalt','c_toxic','c_ivory','c_slate','c_olive','c_amber',
        'c_cyan','c_coral','c_emerald','c_violet','c_gold','c_magenta','c_prism',
        'h_none','h_bandana','h_cap','h_beanie','h_headset','h_beret','h_ghostface',
        'h_helmet','h_blonde','h_troll','h_nvg','h_crown','h_trump',
        'v_none','v_shades','v_mono','v_visor','v_cyclops','v_goggles','v_rainbow',
        'w_default','w_olive','w_desert','w_charcoal','w_arctic','w_crimson',
        'w_cobalt','w_cyber','w_gold','w_emerald','w_prism'
      ]::text[]
    )
    else array[skin_id]
  end;
  if array_length(v_ids, 1) is null then
    raise exception 'No skin ids provided';
  end if;

  insert into public.player_inventory (user_id)
  values (target_user_id)
  on conflict (user_id) do nothing;

  select coalesce(skin_counts, '{}'::jsonb) into v_counts
    from public.player_inventory where user_id = target_user_id for update;

  foreach v_id in array v_ids loop
    if coalesce((v_counts ->> v_id)::integer, 0) < 1 then
      v_counts := jsonb_set(v_counts, array[v_id], to_jsonb(1), true);
    end if;
  end loop;

  update public.player_inventory
     set unlocked_skins = (
           select array_agg(distinct x) from unnest(unlocked_skins || v_ids) as x
         ),
         skin_counts = v_counts,
         updated_at = now()
   where user_id = target_user_id
  returning cardinality(unlocked_skins) into v_total;

  return v_total;
end;
$$;

-- 3.4 Unlock one kit, or every kit from the client-provided catalog
drop function if exists public.admin_unlock_kit(uuid, text, boolean);
create or replace function public.admin_unlock_kit(
  target_user_id uuid,
  kit_id text,
  unlock_all boolean,
  catalog text[] default null
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids text[];
  v_total integer;
begin
  perform public.streka_assert_admin();
  v_ids := case
    when unlock_all then coalesce(
      nullif(catalog, array[]::text[]),
      array['assault','flanker','vanguard','recon','demo','sniper','breacher']::text[]
    )
    else array[kit_id]
  end;
  if array_length(v_ids, 1) is null then
    raise exception 'No kit ids provided';
  end if;

  insert into public.player_inventory (user_id)
  values (target_user_id)
  on conflict (user_id) do nothing;

  update public.player_inventory
     set unlocked_kits = (
           select array_agg(distinct x) from unnest(unlocked_kits || v_ids) as x
         ),
         updated_at = now()
   where user_id = target_user_id
  returning cardinality(unlocked_kits) into v_total;

  return v_total;
end;
$$;

-- 3.5 Edit level / XP / kills / wins (NULL = keep current value)
create or replace function public.admin_update_stats(
  target_user_id uuid,
  level integer,
  xp integer,
  kills integer,
  wins integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.streka_assert_admin();

  update public.profiles p
     set level = greatest(1, coalesce(admin_update_stats.level, p.level)),
         xp = greatest(0, coalesce(admin_update_stats.xp, p.xp)),
         updated_at = now()
   where p.id = target_user_id;

  insert into public.player_stats (user_id)
  values (target_user_id)
  on conflict (user_id) do nothing;

  update public.player_stats s
     set kills = greatest(0, coalesce(admin_update_stats.kills, s.kills)),
         wins = greatest(0, coalesce(admin_update_stats.wins, s.wins)),
         updated_at = now()
   where s.user_id = target_user_id;
end;
$$;

-- 3.6 Ban / unban
create or replace function public.admin_set_ban(target_user_id uuid, banned boolean, reason text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.streka_assert_admin();
  if target_user_id = auth.uid() then
    raise exception 'Refusing to ban the admin account';
  end if;

  if banned then
    insert into public.player_bans (user_id, reason, banned_by)
    values (target_user_id, left(coalesce(reason, ''), 200), auth.uid())
    on conflict (user_id) do update
       set reason = excluded.reason, banned_at = now(), banned_by = excluded.banned_by;
  else
    delete from public.player_bans where user_id = target_user_id;
  end if;
  return banned;
end;
$$;

-- Lock down execution: only signed-in users can even call them (and the body re-checks admin).
revoke all on function public.admin_list_players(text) from public, anon;
revoke all on function public.admin_give_currency(uuid, integer) from public, anon;
revoke all on function public.admin_unlock_skin(uuid, text, boolean, text[]) from public, anon;
revoke all on function public.admin_unlock_kit(uuid, text, boolean, text[]) from public, anon;
revoke all on function public.admin_update_stats(uuid, integer, integer, integer, integer) from public, anon;
revoke all on function public.admin_set_ban(uuid, boolean, text) from public, anon;

grant execute on function public.admin_list_players(text) to authenticated;
grant execute on function public.admin_give_currency(uuid, integer) to authenticated;
grant execute on function public.admin_unlock_skin(uuid, text, boolean, text[]) to authenticated;
grant execute on function public.admin_unlock_kit(uuid, text, boolean, text[]) to authenticated;
grant execute on function public.admin_update_stats(uuid, integer, integer, integer, integer) to authenticated;
grant execute on function public.admin_set_ban(uuid, boolean, text) to authenticated;
