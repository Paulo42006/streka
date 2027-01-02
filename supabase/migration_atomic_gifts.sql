-- ============================================================================
-- STREKA — Atomic PostgreSQL RPCs for Strekas Gifting (Send & Claim)
--   * Safe to re-run (idempotent CREATE OR REPLACE FUNCTION).
--   * Run in Supabase SQL Editor AFTER supabase/schema.sql and
--     supabase/migration_inbox_achievements.sql.
--   * Executes balance validation, row locking (FOR UPDATE), dual-table balance
--     update (player_inventory.strekas + profiles.coins), and inbox_gifts write
--     inside ONE atomic SQL transaction (no split-brain HTTP refund needed).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ATOMIC SEND GIFT RPC
-- ----------------------------------------------------------------------------
create or replace function public.send_streka_gift(
  p_sender_id uuid,
  p_recipient_id uuid,
  p_amount integer,
  p_message text default '',
  p_sender_name text default 'Operator',
  p_recipient_name text default 'Operator'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_utc_day text := to_char(now() at time zone 'utc', 'YYYY-MM-DD');
  v_clean_msg text;
  v_clean_sender_name text;
  v_clean_recipient_name text;
  v_prof_coins integer;
  v_prof_username text;
  v_inv_strekas integer;
  v_inv_exists boolean := false;
  v_recipient_username text;
  v_balance integer;
  v_sent_today integer;
  v_new_balance integer;
  v_gift public.inbox_gifts%rowtype;
begin
  -- If invoked via a user JWT (authenticated role), enforce caller identity
  if v_auth_uid is not null and v_auth_uid <> p_sender_id then
    raise exception 'FORBIDDEN:Sender identity mismatch.';
  end if;

  if p_sender_id is null or p_recipient_id is null then
    raise exception 'INVALID_INPUT:Sender and recipient IDs are required.';
  end if;

  if p_sender_id = p_recipient_id then
    raise exception 'SELF_GIFT:You cannot send a Strekas gift to yourself.';
  end if;

  if p_amount is null or p_amount < 10 then
    raise exception 'INVALID_AMOUNT:Minimum gift amount is 10 Strekas.';
  end if;

  if p_amount > 5000 then
    raise exception 'INVALID_AMOUNT:Maximum single gift is 5,000 Strekas.';
  end if;

  -- Verify recipient exists before debiting sender
  select username
    into v_recipient_username
    from public.profiles
   where id = p_recipient_id;

  if not found then
    raise exception 'RECIPIENT_NOT_FOUND:Recipient account not found.';
  end if;

  -- Lock sender profile & inventory rows in a consistent order to prevent concurrent double-spend
  select coins, username
    into v_prof_coins, v_prof_username
    from public.profiles
   where id = p_sender_id
     for update;

  if not found then
    raise exception 'SENDER_NOT_FOUND:Sender account not found.';
  end if;

  select strekas, true
    into v_inv_strekas, v_inv_exists
    from public.player_inventory
   where user_id = p_sender_id
     for update;

  -- Match client source of truth: player_inventory.strekas, falling back to profiles.coins
  v_balance := coalesce(v_inv_strekas, v_prof_coins);
  if v_balance is null or v_balance < 0 then
    raise exception 'BALANCE_UNAVAILABLE:Could not verify sender Strekas balance.';
  end if;

  -- Enforce 5,000 Strekas/UTC-day sender cap atomically under the sender lock
  select coalesce(sum(amount), 0)::integer
    into v_sent_today
    from public.inbox_gifts
   where sender_id = p_sender_id
     and utc_day = v_utc_day;

  if v_sent_today + p_amount > 5000 then
    raise exception 'DAILY_LIMIT_EXCEEDED:Daily gift limit (5,000 Strekas/day) exceeded. Remaining today: % Strekas.',
      greatest(0, 5000 - v_sent_today);
  end if;

  if v_balance < p_amount then
    raise exception 'INSUFFICIENT_BALANCE:Insufficient Strekas balance.';
  end if;

  v_new_balance := v_balance - p_amount;

  -- Update both profiles.coins and player_inventory.strekas so client & server never drift
  update public.profiles
     set coins = v_new_balance
   where id = p_sender_id;

  if v_inv_exists then
    update public.player_inventory
       set strekas = v_new_balance
     where user_id = p_sender_id;
  else
    insert into public.player_inventory (user_id, strekas)
    values (p_sender_id, v_new_balance)
    on conflict (user_id) do update
       set strekas = excluded.strekas;
  end if;

  v_clean_msg := left(trim(coalesce(p_message, '')), 140);
  v_clean_sender_name := left(coalesce(nullif(trim(coalesce(p_sender_name, '')), ''), v_prof_username, 'Operator'), 24);
  v_clean_recipient_name := left(coalesce(nullif(trim(coalesce(p_recipient_name, '')), ''), v_recipient_username, 'Operator'), 24);

  insert into public.inbox_gifts (
    sender_id,
    sender_name,
    recipient_id,
    recipient_name,
    amount,
    message,
    status,
    utc_day
  )
  values (
    p_sender_id,
    v_clean_sender_name,
    p_recipient_id,
    v_clean_recipient_name,
    p_amount,
    v_clean_msg,
    'pending',
    v_utc_day
  )
  returning * into v_gift;

  return jsonb_build_object(
    'gift', to_jsonb(v_gift),
    'sender_balance', v_new_balance,
    'daily_gift_sent_today', v_sent_today + p_amount,
    'daily_gift_remaining', greatest(0, 5000 - (v_sent_today + p_amount))
  );
end;
$$;

revoke all on function public.send_streka_gift(uuid, uuid, integer, text, text, text) from public, anon;
grant execute on function public.send_streka_gift(uuid, uuid, integer, text, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. ATOMIC CLAIM GIFT RPC
-- ----------------------------------------------------------------------------
create or replace function public.claim_streka_gift(
  p_gift_id uuid,
  p_recipient_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_uid uuid := auth.uid();
  v_gift public.inbox_gifts%rowtype;
  v_existing_recipient uuid;
  v_existing_status text;
  v_prof_coins integer;
  v_inv_strekas integer;
  v_inv_exists boolean := false;
  v_balance integer;
  v_new_balance integer;
begin
  -- If invoked via a user JWT (authenticated role), enforce caller identity
  if v_auth_uid is not null and v_auth_uid <> p_recipient_id then
    raise exception 'FORBIDDEN:Recipient identity mismatch.';
  end if;

  if p_gift_id is null or p_recipient_id is null then
    raise exception 'INVALID_INPUT:Gift ID and recipient ID are required.';
  end if;

  -- Atomically transition pending -> claimed (prevents duplicate claims)
  update public.inbox_gifts
     set status = 'claimed',
         claimed_at = now()
   where id = p_gift_id
     and recipient_id = p_recipient_id
     and status = 'pending'
  returning * into v_gift;

  if not found then
    select recipient_id, status
      into v_existing_recipient, v_existing_status
      from public.inbox_gifts
     where id = p_gift_id;

    if not found then
      raise exception 'GIFT_NOT_FOUND:Gift not found.';
    elsif v_existing_recipient <> p_recipient_id then
      raise exception 'GIFT_FORBIDDEN:You do not own this gift.';
    else
      raise exception 'GIFT_ALREADY_CLAIMED:Gift has already been claimed.';
    end if;
  end if;

  -- Lock recipient profile & inventory rows and credit balance in the same transaction
  select coins
    into v_prof_coins
    from public.profiles
   where id = p_recipient_id
     for update;

  if not found then
    raise exception 'RECIPIENT_NOT_FOUND:Recipient account not found.';
  end if;

  select strekas, true
    into v_inv_strekas, v_inv_exists
    from public.player_inventory
   where user_id = p_recipient_id
     for update;

  v_balance := coalesce(v_inv_strekas, v_prof_coins);
  if v_balance is null or v_balance < 0 then
    raise exception 'BALANCE_UNAVAILABLE:Could not verify recipient Strekas balance.';
  end if;

  v_new_balance := v_balance + v_gift.amount;

  update public.profiles
     set coins = v_new_balance
   where id = p_recipient_id;

  if v_inv_exists then
    update public.player_inventory
       set strekas = v_new_balance
     where user_id = p_recipient_id;
  else
    insert into public.player_inventory (user_id, strekas)
    values (p_recipient_id, v_new_balance)
    on conflict (user_id) do update
       set strekas = excluded.strekas;
  end if;

  return jsonb_build_object(
    'gift', to_jsonb(v_gift),
    'new_balance', v_new_balance
  );
end;
$$;

revoke all on function public.claim_streka_gift(uuid, uuid) from public, anon;
grant execute on function public.claim_streka_gift(uuid, uuid) to authenticated, service_role;
