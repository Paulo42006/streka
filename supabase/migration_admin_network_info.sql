-- ============================================================================
-- STREKA — Admin-Only Persistent Network Telemetry (Accounts + Guests)
--   * Stores ONLY the latest known IP, country, country_code, city, last_seen_at
--     for registered accounts ('user:<uuid>') and guests ('guest:<callsign_lower>').
--   * Strictly protected with RLS: ONLY verified Admin (public.streka_is_admin())
--     can SELECT; regular clients & anon keys have ZERO read or write access.
--   * Server (streka-server) writes via SUPABASE_SERVICE_ROLE_KEY.
--
-- PREREQUISITE:
--   Run supabase/migration_admin_panel.sql first so public.streka_is_admin()
--   and public.streka_assert_admin() already exist.
-- Safe to re-run.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ADMIN-ONLY TABLE: public.player_network_info
-- ----------------------------------------------------------------------------
create table if not exists public.player_network_info (
  identity_key text primary key check (char_length(identity_key) between 1 and 80),
  user_id uuid null references public.profiles(id) on delete cascade,
  callsign text not null default '' check (char_length(callsign) <= 24),
  is_guest boolean not null default true,
  last_ip text not null default '' check (char_length(last_ip) <= 64),
  last_country text not null default '' check (char_length(last_country) <= 64),
  last_country_code text not null default '' check (char_length(last_country_code) <= 8),
  last_city text not null default '' check (char_length(last_city) <= 64),
  last_seen_at timestamptz not null default now()
);

create index if not exists player_network_info_user_idx
  on public.player_network_info (user_id);

create index if not exists player_network_info_callsign_lower_idx
  on public.player_network_info (lower(callsign));

alter table public.player_network_info enable row level security;

-- Revoke all direct privileges from public/anon; authenticated can only hit SELECT filtered by RLS.
revoke all on table public.player_network_info from public, anon;
grant select on table public.player_network_info to authenticated;

drop policy if exists "player_network_info_select_admin_only" on public.player_network_info;
create policy "player_network_info_select_admin_only"
  on public.player_network_info for select
  to authenticated
  using (public.streka_is_admin());
-- Intentionally NO insert/update/delete policies for anon or authenticated:
-- writes happen strictly from streka-server using SUPABASE_SERVICE_ROLE_KEY.

-- ----------------------------------------------------------------------------
-- 2. UPDATE admin_list_players(search) TO INCLUDE LAST NETWORK INFO
-- ----------------------------------------------------------------------------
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
  created_at timestamptz,
  last_ip text,
  last_country text,
  last_country_code text,
  last_city text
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
    greatest(
      (select max(ps.last_seen_at) from public.player_sessions ps where ps.user_id = p.id),
      n.last_seen_at
    ),
    (b.user_id is not null),
    coalesce(b.reason, ''),
    p.created_at,
    coalesce(n.last_ip, ''),
    coalesce(n.last_country, ''),
    coalesce(n.last_country_code, ''),
    coalesce(n.last_city, '')
  from public.profiles p
  left join public.player_inventory i on i.user_id = p.id
  left join public.player_stats s on s.user_id = p.id
  left join public.player_bans b on b.user_id = p.id
  left join public.player_network_info n on n.identity_key = ('user:' || p.id::text)
  where coalesce(trim(search), '') = ''
     or p.username_lower like '%' || lower(trim(search)) || '%'
  order by p.updated_at desc
  limit 60;
end;
$$;

revoke all on function public.admin_list_players(text) from public;
grant execute on function public.admin_list_players(text) to authenticated;

-- ----------------------------------------------------------------------------
-- 3. ADMIN-ONLY LOOKUP RPC FOR ProfileModal "Dev Info" (ACCOUNTS + GUESTS)
-- ----------------------------------------------------------------------------
drop function if exists public.admin_get_network_info(uuid, text);
create or replace function public.admin_get_network_info(
  p_user_id uuid default null,
  p_callsign text default null
)
returns table (
  identity_key text,
  user_id uuid,
  callsign text,
  is_guest boolean,
  last_ip text,
  last_country text,
  last_country_code text,
  last_city text,
  last_seen_at timestamptz
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_clean text := lower(trim(coalesce(p_callsign, '')));
begin
  perform public.streka_assert_admin();
  return query
  select
    n.identity_key,
    n.user_id,
    n.callsign,
    n.is_guest,
    n.last_ip,
    n.last_country,
    n.last_country_code,
    n.last_city,
    n.last_seen_at
  from public.player_network_info n
  where (p_user_id is not null and (n.user_id = p_user_id or n.identity_key = ('user:' || p_user_id::text)))
     or (v_clean <> '' and lower(n.callsign) = v_clean)
  order by
    case when p_user_id is not null and n.user_id = p_user_id then 0 else 1 end,
    n.last_seen_at desc
  limit 1;
end;
$$;

revoke all on function public.admin_get_network_info(uuid, text) from public;
grant execute on function public.admin_get_network_info(uuid, text) to authenticated;
