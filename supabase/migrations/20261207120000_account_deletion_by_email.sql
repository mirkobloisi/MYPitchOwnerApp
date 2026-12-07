-- Account deletion from inside the app (required by Apple and Google),
-- confirmed by email.
--
-- 1. The owner or staff member presses Delete account. While MYPitch bookings or
--    payments are still open nothing happens; the app says what to do first.
-- 2. Otherwise a link is emailed to the sign-in address. Nothing changes yet.
-- 3. The page behind the link has a final button. The `close-account` edge
--    function then calls confirm_account_deletion and removes the photos.
--
-- For someone who cannot receive the email, an administrator can run, in the
-- SQL editor:  select public.close_account('<user id>');
-- (photos in storage are then removed by hand).
--
-- The default site address below is the LIVE one; TEST uses
-- https://test-owner.mypitchbookings.com.

create table public.account_deletion_requests (
  user_id uuid primary key,
  pitch_owner_id uuid,
  business_name text,
  token_hash text unique,
  -- Links from earlier emails of the same request keep working: mail apps stack
  -- the emails, and the older one is easily the one that gets opened.
  earlier_token_hashes text[] not null default '{}',
  requested_at timestamptz not null default now(),
  expires_at timestamptz not null,
  completed_at timestamptz
);

-- Only the functions below read or write it.
alter table public.account_deletion_requests enable row level security;
revoke all on public.account_deletion_requests from anon, authenticated;

-- What still stands in the way of closing an account.
create function public.account_deletion_state(p_user uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_owner uuid;
  v_booked integer := 0;
  v_open integer := 0;
  v_payments integer := 0;
  v_academies integer := 0;
  v_last timestamptz;
begin
  select id into v_owner from public.pitch_owners where user_id = p_user;

  if v_owner is not null then
    select count(*) filter (where m.status in ('fully_paid', 'confirmed')),
           count(*) filter (where m.status in ('open', 'almost_full')),
           max(m.ends_at)
      into v_booked, v_open, v_last
      from public.matches m
      join public.pitches p on p.id = m.pitch_id
     where p.pitch_owner_id = v_owner
       and m.status in ('open', 'almost_full', 'fully_paid', 'confirmed')
       and m.ends_at > now();

    select count(*) into v_payments
      from public.pitch_payouts y
      join public.pitches p on p.id = y.pitch_id
     where p.pitch_owner_id = v_owner
       and y.status in ('pending_confirmation', 'failed', 'clawback_pending');

    select count(*) into v_academies
      from academy.academies a where a.pitch_owner_id = v_owner;
  end if;

  return jsonb_build_object(
    'account_type', case when v_owner is null then 'staff' else 'owner' end,
    'booked_matches', v_booked,
    'open_matches', v_open,
    'last_match_at', v_last,
    'payments_processing', v_payments,
    'academies', v_academies,
    'eligible', v_booked + v_open + v_payments = 0
  );
end;
$$;

-- What the signed-in person is shown.
create function public.account_deletion_preview()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_email text;
  v_sent timestamptz;
begin
  if v_user is null then
    raise exception 'You must be signed in.';
  end if;

  select u.email into v_email from auth.users u where u.id = v_user;
  select requested_at into v_sent
    from public.account_deletion_requests
   where user_id = v_user and completed_at is null and expires_at > now();

  return public.account_deletion_state(v_user)
    || jsonb_build_object('email', v_email, 'link_sent_at', v_sent);
end;
$$;

create function public.request_account_deletion()
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_profile public.profiles%rowtype;
  v_owner public.pitch_owners%rowtype;
  v_state jsonb;
  v_email text;
  v_token text;
  v_site text := coalesce(nullif(current_setting('app.owner_site_url', true), ''), 'https://owner.mypitchbookings.com');
begin
  if v_user is null then
    raise exception 'You must be signed in.';
  end if;

  -- One email at a time, also when the button is pressed twice.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));

  select * into v_profile from public.profiles where id = v_user;
  select * into v_owner from public.pitch_owners where user_id = v_user;

  if v_profile.role = 'super_admin' then
    raise exception 'An administrator account cannot be deleted from the app.';
  end if;

  -- Player accounts follow the player app's own rules.
  if v_owner.id is null and v_profile.role is distinct from 'staff'
     and not exists (select 1 from public.owner_staff_memberships sm where sm.user_id = v_user) then
    raise exception 'This is not an Owner App account. Write to support@mypitchbookings.com to delete it.';
  end if;

  v_state := public.account_deletion_state(v_user);
  if not (v_state ->> 'eligible')::boolean then
    return public.account_deletion_preview();
  end if;

  if exists (select 1 from public.account_deletion_requests
              where user_id = v_user and completed_at is null
                and requested_at > now() - interval '1 minute') then
    return public.account_deletion_preview();
  end if;

  select u.email into v_email from auth.users u where u.id = v_user;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');

  insert into public.account_deletion_requests as r
    (user_id, pitch_owner_id, business_name, token_hash, requested_at, expires_at)
  values
    (v_user, v_owner.id, v_owner.business_name,
     encode(extensions.digest(v_token, 'sha256'), 'hex'), now(), now() + interval '24 hours')
  on conflict (user_id) do update
    set pitch_owner_id = excluded.pitch_owner_id,
        business_name = excluded.business_name,
        earlier_token_hashes = case
          when r.completed_at is null and r.expires_at > now() and r.token_hash is not null
            then (array_prepend(r.token_hash, r.earlier_token_hashes))[1:5]
          else '{}'
        end,
        token_hash = excluded.token_hash,
        requested_at = excluded.requested_at,
        expires_at = excluded.expires_at,
        completed_at = null;

  perform public.enqueue_email(v_email, 'deletion_confirm', jsonb_build_object(
    'name', coalesce(nullif(v_profile.full_name, ''), v_owner.contact_name),
    'account_type', v_state ->> 'account_type',
    'academies', (v_state ->> 'academies')::integer,
    'link', v_site || '/confirm-account-deletion?token=' || v_token
  ));

  return public.account_deletion_preview();
end;
$$;

-- Removes the sign-in and the personal details. Match, payment and terms records
-- stay, without the person's contact details. Returns the photos to remove.
create function public.close_account(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_profile public.profiles%rowtype;
  v_owner public.pitch_owners%rowtype;
  v_state jsonb;
  v_email text;
  v_name text;
  v_pitches text[] := '{}';
  v_academies uuid[] := '{}';
  v_files jsonb;
  -- No two profiles or academy members may share a name, so each closed account
  -- needs its own placeholder.
  v_closed_name text := 'Deleted account ' || left(replace(p_user::text, '-', ''), 12);
begin
  select * into v_profile from public.profiles where id = p_user;
  if v_profile.id is null or v_profile.role = 'super_admin' then
    raise exception 'This account cannot be closed.';
  end if;

  select * into v_owner from public.pitch_owners where user_id = p_user;
  if v_owner.id is not null then
    -- Holds back a booking that arrives while the account is being closed.
    perform 1 from public.pitches where pitch_owner_id = v_owner.id for update;
  end if;

  v_state := public.account_deletion_state(p_user);
  if not (v_state ->> 'eligible')::boolean then
    return v_state || jsonb_build_object('status', 'blocked');
  end if;

  select u.email into v_email from auth.users u where u.id = p_user;
  v_name := coalesce(nullif(v_profile.full_name, ''), v_owner.contact_name);

  if v_owner.id is not null then
    select coalesce(array_agg(id::text), '{}') into v_pitches from public.pitches where pitch_owner_id = v_owner.id;
    select coalesce(array_agg(id), '{}') into v_academies from academy.academies where pitch_owner_id = v_owner.id;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'name', o.name)), '[]'::jsonb)
    into v_files
    from storage.objects o
   where (o.bucket_id = 'avatars' and split_part(o.name, '/', 1) = p_user::text)
      or (o.bucket_id = 'academy-avatars' and split_part(o.name, '/', 1) in
            (select m.id::text from academy.members m where m.user_id = p_user))
      or (v_owner.id is not null and (
            (o.bucket_id in ('owner-logos', 'pitch-images')
              and split_part(o.name, '/', 1) in (v_owner.id::text, p_user::text))
         or (o.bucket_id = 'pitch-images'
              and (split_part(o.name, '/', 1) = any (v_pitches) or split_part(o.name, '/', 2) = any (v_pitches)))
         or (o.bucket_id = 'academy-images'
              and split_part(o.name, '/', 1) in (select unnest(v_academies)::text))
         or (o.bucket_id = 'academy-group-images' and split_part(o.name, '/', 1) in
              (select c.id::text from academy.conversations c where c.academy_id = any (v_academies)))
      ));

  -- The emails are queued before the address is erased.
  if coalesce(v_email, '') <> '' then
    perform public.enqueue_email(v_email, 'deletion_completed',
      jsonb_build_object('name', v_name, 'account_type', v_state ->> 'account_type'));
  end if;
  perform public.enqueue_email('support@mypitchbookings.com', 'deletion_report', jsonb_build_object(
    'email', v_email, 'name', v_name, 'business_name', v_owner.business_name,
    'account_type', v_state ->> 'account_type', 'academies', cardinality(v_academies)
  ));

  -- Whoever pressed the button, this is not an edit by the account holder:
  -- no "your details changed" emails.
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.jwt.claim.sub', '', true);

  if v_owner.id is not null then
    -- Enrolments first: their history trigger needs the academy to still exist.
    delete from academy.enrolments where academy_id = any (v_academies);
    delete from academy.academies where id = any (v_academies);
    delete from academy.coach_owner_access where pitch_owner_id = v_owner.id;
    delete from public.owner_staff_invites where pitch_owner_id = v_owner.id;
    delete from public.owner_staff_memberships where pitch_owner_id = v_owner.id;

    update public.pitches
       set status = 'archived', player_booking_paused = true,
           player_booking_pause_reason = 'Account closed', player_booking_paused_at = now(),
           image_urls = '{}', updated_at = now()
     where pitch_owner_id = v_owner.id;

    update public.pitch_owners
       set user_id = null, status = 'suspended', contact_name = null, email = null,
           phone = null, address = null, logo_url = null
     where id = v_owner.id;
  end if;

  delete from public.owner_staff_memberships where user_id = p_user;
  delete from academy.coach_owner_access where user_id = p_user;
  delete from academy.push_tokens where user_id = p_user;
  delete from public.known_devices where user_id = p_user;
  delete from public.device_alerts where user_id = p_user;

  update academy.members
     set full_name = v_closed_name, email = null, phone = null,
         avatar_url = null, date_of_birth = null
   where user_id = p_user;

  -- A locked photo refuses changes, so unlock first.
  update public.profiles set avatar_locked = false where id = p_user;
  update public.profiles
     set full_name = v_closed_name, email = null, phone = null, city = null,
         date_of_birth = null, avatar_url = null, gender = null,
         marketing_opt_in = false, is_disabled = true
   where id = p_user;

  -- The sign-in row is emptied, not removed: records elsewhere point to it.
  perform set_config('app.skip_password_email', '1', true);
  update auth.users
     set email = 'deleted-' || id || '@deleted.invalid',
         phone = null,
         encrypted_password = '',
         raw_user_meta_data = '{}'::jsonb,
         email_change = '',
         email_change_token_new = '',
         email_change_token_current = '',
         confirmation_token = '',
         recovery_token = '',
         banned_until = '2999-01-01',
         updated_at = now()
   where id = p_user;
  delete from auth.identities where user_id = p_user;
  delete from auth.sessions where user_id = p_user;
  delete from auth.one_time_tokens where user_id = p_user;
  delete from auth.mfa_factors where user_id = p_user;

  insert into public.account_deletion_requests as r
    (user_id, pitch_owner_id, business_name, token_hash, expires_at, completed_at)
  values (p_user, v_owner.id, v_owner.business_name, null, now(), now())
  on conflict (user_id) do update set token_hash = null, completed_at = now();

  return jsonb_build_object('status', 'closed', 'files', v_files);
end;
$$;

create function public.confirm_account_deletion(p_token text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_user uuid;
  v_hash text := encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
begin
  select user_id into v_user
    from public.account_deletion_requests
   where (token_hash = v_hash or v_hash = any (earlier_token_hashes))
     and completed_at is null
     and expires_at > now()
     for update;

  if v_user is null then
    return jsonb_build_object('status', 'invalid');
  end if;

  return public.close_account(v_user);
end;
$$;

revoke all on function public.account_deletion_state(uuid) from public, anon, authenticated;
revoke all on function public.close_account(uuid) from public, anon, authenticated, service_role;
revoke all on function public.confirm_account_deletion(text) from public, anon, authenticated;
grant execute on function public.confirm_account_deletion(text) to service_role;

revoke all on function public.account_deletion_preview() from public, anon;
revoke all on function public.request_account_deletion() from public, anon;
grant execute on function public.account_deletion_preview() to authenticated;
grant execute on function public.request_account_deletion() to authenticated;
