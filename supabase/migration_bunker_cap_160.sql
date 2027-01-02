-- ============================================================================
-- STREKA BUNKER — Phase 2.1 Placed-Object Cap Upgrade (80 -> 160)
-- Allows multi-level custom bunker layouts (catwalks, stairs, ramps, ladders,
-- furniture, trophies, and range kits) while staying smoothly at 60 FPS.
-- Safe to re-run (idempotent). Run in Supabase SQL Editor after migration_bunker.sql.
-- ============================================================================

do $$
declare
  v_conname text;
begin
  -- Drop any existing check constraint on player_bunkers.objects referencing jsonb_array_length
  for v_conname in
    select conname
      from pg_constraint
     where conrelid = 'public.player_bunkers'::regclass
       and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%objects%'
  loop
    execute format('alter table public.player_bunkers drop constraint if exists %I', v_conname);
  end loop;
end;
$$;

alter table public.player_bunkers
  add constraint player_bunkers_objects_cap_160
  check (jsonb_typeof(objects) = 'array' and jsonb_array_length(objects) <= 160);
