-- ============================================================================
-- STREKA — Granular Admin Skins & Kits Manager RPCs
-- Requires `supabase/migration_admin_panel.sql` (`streka_assert_admin()`).
-- Safe to re-run in the Supabase SQL Editor.
-- ============================================================================

-- 1. Set exact unlocked skins list for a player (grant AND revoke cleanly)
create or replace function public.admin_set_skins(
  target_user_id uuid,
  skin_ids text[]
)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[];
  v_old_counts jsonb;
  v_new_counts jsonb := '{}'::jsonb;
  v_id text;
  v_cnt integer;
begin
  perform public.streka_assert_admin();

  select coalesce(array_agg(distinct trim(x)), array[]::text[])
    into v_clean
    from unnest(coalesce(skin_ids, array[]::text[])) as x
   where char_length(trim(x)) > 0;

  insert into public.player_inventory (user_id)
  values (target_user_id)
  on conflict (user_id) do nothing;

  select coalesce(skin_counts, '{}'::jsonb)
    into v_old_counts
    from public.player_inventory
   where user_id = target_user_id
     for update;

  -- Keep existing duplicate counts for retained skins, set 1 for newly granted skins, drop revoked skins
  foreach v_id in array v_clean loop
    v_cnt := greatest(1, coalesce((v_old_counts ->> v_id)::integer, 1));
    v_new_counts := jsonb_set(v_new_counts, array[v_id], to_jsonb(v_cnt), true);
  end loop;

  update public.player_inventory
     set unlocked_skins = v_clean,
         skin_counts    = v_new_counts,
         updated_at     = now()
   where user_id = target_user_id;

  return v_clean;
end;
$$;

-- 2. Set exact unlocked kits list for a player (grant AND revoke cleanly)
create or replace function public.admin_set_kits(
  target_user_id uuid,
  kit_ids text[]
)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_clean text[];
  v_fallback_kit text;
begin
  perform public.streka_assert_admin();

  select coalesce(array_agg(distinct case when trim(x) = 'demo' then 'breacher' else trim(x) end), array[]::text[])
    into v_clean
    from unnest(coalesce(kit_ids, array[]::text[])) as x
   where trim(x) in ('assault', 'flanker', 'marksman', 'heavy', 'vanguard', 'recon', 'sniper', 'breacher', 'demo');

  insert into public.player_inventory (user_id)
  values (target_user_id)
  on conflict (user_id) do nothing;

  update public.player_inventory
     set unlocked_kits = v_clean,
         updated_at    = now()
   where user_id = target_user_id;

  -- If the player's currently equipped kit was revoked, fall back cleanly to their first available kit (or 'assault')
  v_fallback_kit := coalesce(v_clean[1], 'assault');
  update public.profiles
     set selected_kit = case
           when selected_kit = any(v_clean) then selected_kit
           else v_fallback_kit
         end,
         updated_at = now()
   where id = target_user_id;

  return v_clean;
end;
$$;

revoke all on function public.admin_set_skins(uuid, text[]) from public, anon;
revoke all on function public.admin_set_kits(uuid, text[]) from public, anon;

grant execute on function public.admin_set_skins(uuid, text[]) to authenticated;
grant execute on function public.admin_set_kits(uuid, text[]) to authenticated;
