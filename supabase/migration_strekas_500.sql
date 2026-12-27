-- ============================================================================
-- STREKA — Economy Migration Snippet (500 Starting Strekas)
-- Run this in the Supabase SQL Editor if you already ran an earlier schema.sql.
-- ============================================================================

alter table public.profiles
  alter column coins set default 500;

alter table public.player_inventory
  alter column strekas set default 500;
