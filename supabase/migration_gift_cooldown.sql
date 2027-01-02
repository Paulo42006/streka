-- ============================================================================
-- STREKA — Gift Anti-Spam Cooldown & Burst Guard for send_streka_gift RPC
--   * Safe to re-run (idempotent CREATE OR REPLACE FUNCTION).
--   * Preserves the EXACT signature, parameter names, types, return format,
--     SECURITY DEFINER, and GRANT rules from supabase/migration_atomic_gifts.sql.
--   * Enforces under the sender's FOR UPDATE row lock:
--       1) Min 5 seconds between gifts per sender   (GIFT_COOLDOWN -> HTTP 429)
--       2) Max 5 gifts per rolling 60 seconds       (GIFT_RATE_LIMIT -> HTTP 429)
--   * Run in Supabase SQL Editor AFTER supabase/migration_atomic_gifts.sql.
-- ============================================================================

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
  v_last_gift_at timestamptz;
  v_recent_60s_count integer;
  v_wait_sec integer;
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

  -- Lock sender profile & inventory rows in a consistent order to prevent concurrent double-spend & burst bypass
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

  -- Anti-spam burst check under the sender row lock (immune to parallel requests & server restarts)
  select max(created_at),
         count(*) filter (where created_at >= now() - interval '60 seconds')::integer
    into v_last_gift_at, v_recent_60s_count
    from public.inbox_gifts
   where sender_id = p_sender_id
     and created_at >= now() - interval '60 seconds';

  if v_last_gift_at is not null and (now() - v_last_gift_at) < interval '5 seconds' then
    v_wait_sec := greatest(1, ceil(5 - extract(epoch from (now() - v_last_gift_at)))::integer);
    raise exception 'GIFT_COOLDOWN:Please wait %s before sending another gift.', v_wait_sec;
  end if;

  if coalesce(v_recent_60s_count, 0) >= 5 then
    raise exception 'GIFT_RATE_LIMIT:Too many gifts sent recently (max 5 per minute). Please wait a moment.';
  end if;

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
