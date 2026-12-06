-- Academy trainings: one-off or repeated every N weeks, booking the pitch like a
-- match does, announced to parents one week before each training, with the same
-- reminder choices as matches.
--
-- Design:
--  * Every training is its own academy.sessions row (kind = 'training'). That
--    gives each date its own confirmations, reminders, edits and deletion, and
--    the existing pitch-busy functions already see it (recurrence = 'none').
--  * academy.training_series remembers the repeat rule and the details of an
--    open-ended series, so a nightly job can keep adding weeks.
--  * Parents see every training in their calendar at once, but the notice (and
--    push) goes out when the training is a week away, or at once when it was
--    scheduled less than a week ahead.

create or replace function pg_temp.patch_function(target regprocedure, find text, replacement text)
returns void language plpgsql as $patch$
declare def text := pg_get_functiondef(target);
begin
  if position(find in def) = 0 then
    raise exception 'Patch fragment not found in %: %', target, find;
  end if;
  execute replace(def, find, replacement);
end $patch$;

-- ---------------------------------------------------------------------------
-- 1. Columns, series table, wider reminder choices
-- ---------------------------------------------------------------------------
alter table academy.sessions
  add column if not exists series_id uuid,
  add column if not exists requires_confirmation boolean not null default true,
  add column if not exists announced_at timestamptz;

create index if not exists sessions_series_idx on academy.sessions (series_id, starts_at) where series_id is not null;
create index if not exists sessions_unannounced_training_idx on academy.sessions (starts_at)
  where kind = 'training' and announced_at is null and not is_cancelled;

create table if not exists academy.training_series (
  id uuid primary key,
  academy_id uuid not null references academy.academies(id) on delete cascade,
  every_weeks smallint not null check (every_weeks between 1 and 8),
  open_ended boolean not null default false,
  until date,
  -- Start of the next training still to be created, and how long each lasts.
  next_start timestamptz not null,
  duration interval not null,
  pitch_id uuid references public.pitches(id) on delete set null,
  location_name text,
  maps_url text,
  title text,
  notes text,
  requires_confirmation boolean not null default true,
  player_ids uuid[] not null default '{}',
  coach_ids uuid[] not null default '{}',
  reminder_offsets integer[] not null default '{}',
  created_at timestamptz not null default now(),
  check (open_ended or until is not null)
);
alter table academy.training_series enable row level security;
revoke all on academy.training_series from anon, authenticated;
grant all on academy.training_series to service_role;

-- Reminder times: the training/match list is 0, 1h, 2h, 1 day, 2-5 days. The
-- older shorter offsets stay valid so existing matches keep their reminders.
alter table academy.match_reminders drop constraint if exists match_reminders_offset_minutes_check;
alter table academy.match_reminders add constraint match_reminders_offset_minutes_check
  check (offset_minutes in (7200, 5760, 4320, 2880, 1440, 300, 240, 180, 120, 60, 30, 20, 10, 0));

select pg_temp.patch_function(
  'academy.save_match(uuid,uuid,timestamptz,timestamptz,uuid,text,text,text,uuid,text,text,uuid[],uuid[],integer[])'::regprocedure,
  'if cardinality(v_offsets) > 2 then raise exception ''A match can have up to two reminders.''; end if;',
  'if cardinality(v_offsets) > 3 then raise exception ''A match can have up to three reminders.''; end if;');
select pg_temp.patch_function(
  'academy.save_match(uuid,uuid,timestamptz,timestamptz,uuid,text,text,text,uuid,text,text,uuid[],uuid[],integer[])'::regprocedure,
  'v_offset not in (2880, 1440, 300, 240, 180, 120, 60, 30, 20, 10, 0)',
  'v_offset not in (7200, 5760, 4320, 2880, 1440, 300, 240, 180, 120, 60, 30, 20, 10, 0)');

-- ---------------------------------------------------------------------------
-- 2. Notices: one text for matches and trainings, the right preference category
-- ---------------------------------------------------------------------------
create or replace function academy.match_notice_body(p_session uuid)
returns text language sql stable security definer set search_path to '' as $$
  select case when s.kind = 'training' then
      coalesce(nullif(btrim(s.title), ''), 'Training')
      || E'\nDate: ' || to_char(s.starts_at at time zone 'Asia/Nicosia', 'Dy DD Mon YYYY, HH24:MI')
      || '–' || to_char(s.ends_at at time zone 'Asia/Nicosia', 'HH24:MI')
      || coalesce(E'\nPlace: ' || nullif(btrim(s.location_name), ''), '')
      || coalesce(E'\n' || nullif(btrim(s.maps_url), ''), '')
      || coalesce(E'\nNotes: ' || nullif(btrim(s.notes), ''), '')
      || case when s.requires_confirmation then E'\nPlease confirm if you can come.' else '' end
    else
      a.name || ' vs ' || coalesce(s.opponent, 'TBC')
      || E'\nDate: ' || to_char(s.starts_at at time zone 'Asia/Nicosia', 'Dy DD Mon YYYY, HH24:MI')
      || coalesce(E'\nPlace: ' || nullif(btrim(s.location_name), ''), '')
      || coalesce(E'\n' || nullif(btrim(s.maps_url), ''), '')
      || coalesce(E'\nKit colour: ' || nullif(btrim(s.kit_color), ''), '')
      || coalesce(E'\nNotes: ' || nullif(btrim(s.notes), ''), '')
    end
  from academy.sessions s join academy.academies a on a.id = s.academy_id
  where s.id = p_session;
$$;
revoke all on function academy.match_notice_body(uuid) from public, anon, authenticated;

select pg_temp.patch_function(
  'academy.notify_match_people(uuid,uuid[],text,text,text)'::regprocedure,
  'academy.wants_notice(r.id, ''matches'')',
  'academy.wants_notice(r.id, case when s.kind = ''training'' then ''trainings'' else ''matches'' end)');

-- A notice that must outlive its session (a deleted training): no session link,
-- because notifications.session_id cascades on delete.
create or replace function academy.notify_people_plain(
  p_academy uuid, p_members uuid[], p_type text, p_title text, p_body text, p_category text
) returns integer language plpgsql security definer set search_path to '' as $$
declare sent integer;
begin
  insert into academy.notifications (member_id, academy_id, session_id, type, title, body)
  select r.id, p_academy, null, p_type, p_title, p_body
  from (
    select m.id from academy.members m where m.id = any(p_members)
    union select m.guardian_id from academy.members m where m.id = any(p_members) and m.member_kind = 'player' and m.guardian_id is not null
    union select m.guardian_id_2 from academy.members m where m.id = any(p_members) and m.member_kind = 'player' and m.guardian_id_2 is not null
  ) r
  where academy.wants_notice(r.id, p_category);
  get diagnostics sent = row_count;
  return sent;
end $$;
revoke all on function academy.notify_people_plain(uuid, uuid[], text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Reminders for matches and trainings
-- ---------------------------------------------------------------------------
create or replace function academy.deliver_due_match_reminders()
returns integer language plpgsql security definer set search_path to '' as $$
declare due record; people uuid[]; total integer := 0; lead text; noun text;
begin
  for due in
    select r.session_id, r.offset_minutes, s.starts_at, s.kind
    from academy.match_reminders r
    join academy.sessions s on s.id = r.session_id
    where r.sent_at is null and not s.is_cancelled
      and s.starts_at - make_interval(mins => r.offset_minutes) <= now()
    for update of r skip locked
  loop
    -- Far too late to be useful (for instance after an outage): drop it.
    if now() > due.starts_at - make_interval(mins => due.offset_minutes) + interval '15 minutes' then
      update academy.match_reminders set sent_at = now(), skipped = true
      where session_id = due.session_id and offset_minutes = due.offset_minutes;
      continue;
    end if;

    noun := case when due.kind = 'training' then 'Training' else 'Match' end;
    lead := case due.offset_minutes
      when 7200 then 'in 5 days' when 5760 then 'in 4 days' when 4320 then 'in 3 days'
      when 2880 then 'in 2 days' when 1440 then 'tomorrow' when 300 then 'in 5 hours'
      when 240 then 'in 4 hours' when 180 then 'in 3 hours' when 120 then 'in 2 hours'
      when 60 then 'in 1 hour' when 30 then 'in 30 minutes' when 20 then 'in 20 minutes'
      when 10 then 'in 10 minutes' else 'now' end;

    select coalesce(array_agg(a.member_id), '{}'::uuid[]) into people
    from academy.session_attendees a
    where a.session_id = due.session_id and a.response <> 'not_going';

    total := total + academy.notify_match_people(due.session_id, people, 'match_reminder',
      case when due.offset_minutes = 0 then noun || ' starting now' else noun || ' reminder: ' || lead end,
      academy.match_notice_body(due.session_id));

    update academy.match_reminders set sent_at = now()
    where session_id = due.session_id and offset_minutes = due.offset_minutes;
  end loop;
  return total;
end $$;
revoke all on function academy.deliver_due_match_reminders() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Helpers
-- ---------------------------------------------------------------------------
create or replace function academy.pitch_free_internal(
  p_pitch uuid, p_start timestamptz, p_end timestamptz, p_exclude uuid default null
) returns boolean language sql stable security definer set search_path to '' as $$
  select not exists (
      select 1 from public.matches m where m.pitch_id = p_pitch and m.status <> 'cancelled'
        and m.starts_at < p_end and m.ends_at > p_start
    ) and not exists (
      select 1 from public.pitch_blocks b where b.pitch_id = p_pitch
        and b.start_time < p_end and b.end_time > p_start
    ) and not public.academy_session_overlaps(p_pitch, p_start, p_end, p_exclude);
$$;
revoke all on function academy.pitch_free_internal(uuid, timestamptz, timestamptz, uuid) from public, anon, authenticated;

-- The next date in a series, in the centre's local time so a 18:00 training
-- stays at 18:00 when the clocks change.
create or replace function academy.next_series_start(p_start timestamptz, p_every integer)
returns timestamptz language sql immutable set search_path to '' as $$
  select ((p_start at time zone 'Asia/Nicosia') + p_every * interval '1 week') at time zone 'Asia/Nicosia';
$$;
revoke all on function academy.next_series_start(timestamptz, integer) from public, anon, authenticated;

-- Creates the trainings of a series that are still missing, up to its horizon:
-- the end date, or half a year ahead for an open-ended series. A week whose
-- pitch is already taken is skipped (and not retried).
create or replace function academy.generate_training_occurrences(p_series uuid)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  s academy.training_series%rowtype;
  v_start timestamptz;
  v_end timestamptz;
  v_horizon date;
  v_count integer := 0;
  v_created integer := 0;
  v_notified integer := 0;
  v_skipped jsonb := '[]'::jsonb;
  v_first uuid;
  v_id uuid;
begin
  select * into s from academy.training_series t where t.id = p_series for update;
  if not found then return jsonb_build_object('created', 0, 'skipped', v_skipped, 'notified', 0, 'first_id', null); end if;

  perform pg_catalog.set_config('academy.suppress_session_notifications', 'on', true);
  v_horizon := case when s.open_ended then (now() at time zone 'Asia/Nicosia')::date + 182 else s.until end;

  loop
    v_start := s.next_start;
    exit when (v_start at time zone 'Asia/Nicosia')::date > v_horizon or v_count >= 160;
    v_end := v_start + s.duration;
    v_count := v_count + 1;

    if s.pitch_id is not null and not academy.pitch_free_internal(s.pitch_id, v_start, v_end) then
      v_skipped := v_skipped || to_jsonb(v_start);
    else
      insert into academy.sessions (academy_id, kind, title, starts_at, ends_at, pitch_id, location_name, maps_url,
        notes, recurrence, series_id, requires_confirmation)
      values (s.academy_id, 'training', s.title, v_start, v_end, s.pitch_id, s.location_name, s.maps_url,
        s.notes, 'none', s.id, s.requires_confirmation)
      returning id into v_id;
      v_created := v_created + 1;
      if v_first is null then v_first := v_id; end if;

      insert into academy.session_attendees (session_id, member_id, response)
      select v_id, x.id, 'invited' from unnest(s.player_ids || s.coach_ids) as x(id)
      on conflict (session_id, member_id) do nothing;

      insert into academy.match_reminders (session_id, offset_minutes)
      select v_id, o from unnest(s.reminder_offsets) as o
      where v_start - make_interval(mins => o) > now()
      on conflict do nothing;

      -- Scheduled less than a week ahead: tell people now. Later ones wait for the daily sweep.
      if v_start > now() and v_start - interval '7 days' <= now() then
        v_notified := v_notified + academy.notify_match_people(v_id, s.player_ids || s.coach_ids, 'session',
          'New training scheduled', academy.match_notice_body(v_id));
        update academy.sessions set announced_at = now() where id = v_id;
      end if;
    end if;

    s.next_start := academy.next_series_start(v_start, s.every_weeks);
  end loop;

  update academy.training_series set next_start = s.next_start where id = s.id;
  return jsonb_build_object('created', v_created, 'skipped', v_skipped, 'notified', v_notified, 'first_id', v_first);
end $$;
revoke all on function academy.generate_training_occurrences(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Create and edit a training
-- ---------------------------------------------------------------------------
create or replace function academy.save_training(
  p_session_id uuid,
  p_academy_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_pitch_id uuid default null,
  p_location_name text default null,
  p_maps_url text default null,
  p_title text default null,
  p_notes text default null,
  p_player_ids uuid[] default '{}',
  p_coach_ids uuid[] default '{}',
  p_requires_confirmation boolean default true,
  p_reminder_offsets integer[] default '{}',
  p_repeat_every_weeks integer default null,
  p_repeat_until date default null,
  p_open_ended boolean default false,
  p_apply_to text default 'this'
) returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  tz constant text := 'Asia/Nicosia';
  existing academy.sessions%rowtype;
  t academy.sessions%rowtype;
  v_is_new boolean := p_session_id is null;
  v_academy uuid := p_academy_id;
  v_owner uuid;
  v_title text := coalesce(nullif(btrim(coalesce(p_title, '')), ''), 'Training');
  v_location text := nullif(btrim(coalesce(p_location_name, '')), '');
  v_maps text := nullif(btrim(coalesce(p_maps_url, '')), '');
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_players uuid[];
  v_coaches uuid[];
  v_all uuid[];
  v_offsets integer[];
  v_offset integer;
  v_series uuid;
  v_every integer;
  v_occurrences integer;
  v_result jsonb;
  v_notified integer := 0;
  v_skipped jsonb := '[]'::jsonb;
  v_delta integer;
  v_tod time;
  v_dur interval;
  v_new_start timestamptz;
  v_new_end timestamptz;
  v_time_changed boolean;
  v_details_changed boolean;
  v_before uuid[];
  v_added uuid[];
begin
  if auth.uid() is null then raise exception 'Sign in to schedule a training.'; end if;
  if p_apply_to not in ('this', 'following') then raise exception 'Choose which trainings to change.'; end if;

  if not v_is_new then
    select s.* into existing from academy.sessions s where s.id = p_session_id for update;
    if not found or existing.kind <> 'training' or not academy.owns_academy(existing.academy_id) then
      raise exception 'Training not found.';
    end if;
    if existing.is_cancelled then raise exception 'This training was cancelled.'; end if;
    v_academy := existing.academy_id;
  elsif v_academy is null or not academy.owns_academy(v_academy) then
    raise exception 'You can only schedule trainings for your own academy.';
  end if;

  select a.pitch_owner_id into v_owner from academy.academies a where a.id = v_academy;

  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at or p_ends_at - p_starts_at > interval '12 hours' then
    raise exception 'The end time must be after the start time.';
  end if;
  if (v_is_new or p_starts_at <> existing.starts_at or p_ends_at <> existing.ends_at) and p_starts_at <= now() then
    raise exception 'The training has to start in the future.';
  end if;
  if char_length(v_title) > 140 or char_length(coalesce(v_notes, '')) > 1000 then
    raise exception 'One of the texts is too long.';
  end if;

  if p_pitch_id is not null then
    select p.name, nullif(btrim(p.maps_url), '') into v_location, v_maps
    from public.pitches p where p.id = p_pitch_id and p.pitch_owner_id = v_owner;
    if not found then raise exception 'Choose one of your own pitches.'; end if;
  elsif v_maps is not null and v_maps !~* '^https?://(maps\.app\.goo\.gl|goo\.gl/maps|maps\.google\.[a-z.]+|([a-z0-9-]+\.)?google\.[a-z.]+/maps)(/|\?|$)' then
    raise exception 'Enter a valid Google Maps link.';
  end if;

  select coalesce(array_agg(distinct x.id), '{}'::uuid[]) into v_players from unnest(coalesce(p_player_ids, '{}'::uuid[])) as x(id);
  select coalesce(array_agg(distinct x.id), '{}'::uuid[]) into v_coaches from unnest(coalesce(p_coach_ids, '{}'::uuid[])) as x(id);
  if (
    select count(*) from academy.enrolments e join academy.members m on m.id = e.member_id
    where e.academy_id = v_academy and e.status = 'approved' and m.member_kind = 'player' and e.member_id = any(v_players)
  ) <> cardinality(v_players) then
    raise exception 'Every selected player must belong to this academy.';
  end if;
  if (
    select count(*) from academy.members m
    where m.id = any(v_coaches) and m.is_coach and (
      exists (select 1 from public.owner_staff_memberships s where s.user_id = m.user_id and s.pitch_owner_id = v_owner and s.is_coach and s.status = 'active')
      or exists (select 1 from academy.enrolments e where e.member_id = m.id and e.academy_id = v_academy and e.status = 'approved')
    )
  ) <> cardinality(v_coaches) then
    raise exception 'Every selected coach must be one of your active coaches.';
  end if;
  v_all := v_players || v_coaches;

  select coalesce(array_agg(distinct x.v order by x.v desc), '{}'::integer[]) into v_offsets
  from unnest(coalesce(p_reminder_offsets, '{}'::integer[])) as x(v);
  if cardinality(v_offsets) > 3 then raise exception 'A training can have up to three reminders.'; end if;
  foreach v_offset in array v_offsets loop
    if v_offset is null or v_offset not in (7200, 5760, 4320, 2880, 1440, 300, 240, 180, 120, 60, 30, 20, 10, 0) then
      raise exception 'Choose one of the listed reminder times.';
    end if;
  end loop;

  -- A pitch that is not free at the first date stops the whole request.
  if p_pitch_id is not null and (v_is_new or p_starts_at <> existing.starts_at or p_ends_at <> existing.ends_at
       or p_pitch_id is distinct from existing.pitch_id)
     and not academy.pitch_free_internal(p_pitch_id, p_starts_at, p_ends_at, case when v_is_new then null else existing.id end) then
    raise exception 'This pitch is already booked at that time.';
  end if;

  perform pg_catalog.set_config('academy.suppress_session_notifications', 'on', true);

  -- -------------------------------------------------------------- create
  if v_is_new then
    v_every := coalesce(p_repeat_every_weeks, 1);
    if v_every not between 1 and 8 then raise exception 'Repeat every 1 to 8 weeks.'; end if;
    if p_repeat_every_weeks is null then
      p_repeat_until := (p_starts_at at time zone tz)::date;
      p_open_ended := false;
    elsif not p_open_ended then
      if p_repeat_until is null then raise exception 'Choose an end date, or repeat without an end date.'; end if;
      if p_repeat_until < (p_starts_at at time zone tz)::date then raise exception 'The repeat-until date cannot be before the first training.'; end if;
      v_occurrences := ((p_repeat_until - (p_starts_at at time zone tz)::date) / (7 * v_every)) + 1;
      if v_occurrences > 160 then raise exception 'That is too many trainings at once. Choose an earlier end date.'; end if;
    end if;

    v_series := gen_random_uuid();
    insert into academy.training_series (id, academy_id, every_weeks, open_ended, until, next_start, duration, pitch_id,
      location_name, maps_url, title, notes, requires_confirmation, player_ids, coach_ids, reminder_offsets)
    values (v_series, v_academy, v_every, p_open_ended, case when p_open_ended then null else p_repeat_until end,
      p_starts_at, p_ends_at - p_starts_at, p_pitch_id, v_location, v_maps, v_title, v_notes,
      coalesce(p_requires_confirmation, true), v_players, v_coaches, v_offsets);

    v_result := academy.generate_training_occurrences(v_series);
    if (v_result->>'created')::integer = 0 then raise exception 'No training could be scheduled.'; end if;
    return v_result || jsonb_build_object('series_id', v_series);
  end if;

  -- ---------------------------------------------------------------- edit
  v_delta := (p_starts_at at time zone tz)::date - (existing.starts_at at time zone tz)::date;
  v_tod := (p_starts_at at time zone tz)::time;
  v_dur := p_ends_at - p_starts_at;

  for t in
    select s.* from academy.sessions s
    where s.id = existing.id
       or (p_apply_to = 'following' and existing.series_id is not null and s.series_id = existing.series_id
           and s.starts_at > existing.starts_at and not s.is_cancelled)
    order by s.starts_at
    for update
  loop
    if t.id = existing.id then
      v_new_start := p_starts_at;
      v_new_end := p_ends_at;
    else
      v_new_start := (((t.starts_at at time zone tz)::date + v_delta) + v_tod) at time zone tz;
      v_new_end := v_new_start + v_dur;
    end if;
    v_time_changed := v_new_start <> t.starts_at or v_new_end <> t.ends_at;

    if t.id <> existing.id then
      -- Later trainings that cannot move (past, or the pitch is taken) stay as they are.
      if v_time_changed and v_new_start <= now() then
        v_skipped := v_skipped || to_jsonb(t.starts_at);
        continue;
      end if;
      if p_pitch_id is not null and (v_time_changed or p_pitch_id is distinct from t.pitch_id)
         and not academy.pitch_free_internal(p_pitch_id, v_new_start, v_new_end, t.id) then
        v_skipped := v_skipped || to_jsonb(t.starts_at);
        continue;
      end if;
    end if;

    v_details_changed := v_time_changed
      or p_pitch_id is distinct from t.pitch_id
      or v_location is distinct from t.location_name
      or v_maps is distinct from t.maps_url
      or v_title is distinct from t.title
      or v_notes is distinct from t.notes
      or coalesce(p_requires_confirmation, true) is distinct from t.requires_confirmation;

    select coalesce(array_agg(a.member_id), '{}'::uuid[]) into v_before
    from academy.session_attendees a where a.session_id = t.id;

    update academy.sessions
    set starts_at = v_new_start, ends_at = v_new_end, pitch_id = p_pitch_id, location_name = v_location,
        maps_url = v_maps, title = v_title, notes = v_notes,
        requires_confirmation = coalesce(p_requires_confirmation, true), updated_at = now()
    where id = t.id;

    delete from academy.session_attendees a where a.session_id = t.id and a.member_id <> all(v_all);
    if v_time_changed then
      update academy.session_attendees set response = 'invited', responded_at = null where session_id = t.id;
    end if;
    insert into academy.session_attendees (session_id, member_id, response)
    select t.id, x.id, 'invited' from unnest(v_all) as x(id)
    on conflict (session_id, member_id) do nothing;

    delete from academy.match_reminders r where r.session_id = t.id and r.offset_minutes <> all(v_offsets);
    insert into academy.match_reminders (session_id, offset_minutes)
    select t.id, o from unnest(v_offsets) as o
    where v_new_start - make_interval(mins => o) > now()
    on conflict do nothing;
    if v_time_changed then
      update academy.match_reminders r
      set sent_at = case when v_new_start - make_interval(mins => r.offset_minutes) > now() then null else now() end,
          skipped = (v_new_start - make_interval(mins => r.offset_minutes) <= now())
      where r.session_id = t.id;
    end if;

    if t.announced_at is null then
      -- Not told yet: it is told once it is a week away (possibly right now).
      if v_new_start > now() and v_new_start - interval '7 days' <= now() then
        v_notified := v_notified + academy.notify_match_people(t.id, v_all, 'session', 'New training scheduled', academy.match_notice_body(t.id));
        update academy.sessions set announced_at = now() where id = t.id;
      end if;
    elsif v_new_start > now() then
      if v_details_changed then
        v_notified := v_notified + academy.notify_match_people(t.id, v_all, 'session', 'Training updated', academy.match_notice_body(t.id));
      else
        select coalesce(array_agg(x.id), '{}'::uuid[]) into v_added from unnest(v_all) as x(id) where x.id <> all(v_before);
        if cardinality(v_added) > 0 then
          v_notified := v_notified + academy.notify_match_people(t.id, v_added, 'session', 'New training scheduled', academy.match_notice_body(t.id));
        end if;
      end if;
    end if;
  end loop;

  if p_apply_to = 'following' and existing.series_id is not null then
    update academy.training_series ts
    set next_start = (((ts.next_start at time zone tz)::date + v_delta) + v_tod) at time zone tz,
        duration = v_dur, pitch_id = p_pitch_id, location_name = v_location, maps_url = v_maps, title = v_title,
        notes = v_notes, requires_confirmation = coalesce(p_requires_confirmation, true),
        player_ids = v_players, coach_ids = v_coaches, reminder_offsets = v_offsets
    where ts.id = existing.series_id;
  end if;

  return jsonb_build_object('id', existing.id, 'series_id', existing.series_id, 'notified', v_notified, 'skipped', v_skipped);
end $$;
revoke all on function academy.save_training(uuid, uuid, timestamptz, timestamptz, uuid, text, text, text, text, uuid[], uuid[], boolean, integer[], integer, date, boolean, text) from public, anon;
grant execute on function academy.save_training(uuid, uuid, timestamptz, timestamptz, uuid, text, text, text, text, uuid[], uuid[], boolean, integer[], integer, date, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. Delete a training, or this one and all later ones
-- ---------------------------------------------------------------------------
create or replace function academy.delete_trainings(p_session_id uuid, p_scope text default 'this')
returns jsonb language plpgsql security definer set search_path to '' as $$
declare
  existing academy.sessions%rowtype;
  t academy.sessions%rowtype;
  people uuid[];
  v_deleted integer := 0;
  v_notified integer := 0;
  v_last date;
begin
  if p_scope not in ('this', 'following') then raise exception 'Choose which trainings to delete.'; end if;
  select s.* into existing from academy.sessions s where s.id = p_session_id for update;
  if not found or existing.kind <> 'training' or not academy.owns_academy(existing.academy_id) then
    raise exception 'Training not found.';
  end if;
  if existing.starts_at <= now() then raise exception 'A training that has started cannot be deleted.'; end if;

  perform pg_catalog.set_config('academy.suppress_session_notifications', 'on', true);

  for t in
    select s.* from academy.sessions s
    where s.id = existing.id
       or (p_scope = 'following' and existing.series_id is not null and s.series_id = existing.series_id and s.starts_at > existing.starts_at)
    order by s.starts_at
    for update
  loop
    -- Only people who were already told hear that it is off.
    if t.announced_at is not null and t.starts_at > now() and not t.is_cancelled then
      select coalesce(array_agg(a.member_id), '{}'::uuid[]) into people from academy.session_attendees a where a.session_id = t.id;
      v_notified := v_notified + academy.notify_people_plain(t.academy_id, people, 'session', 'Training cancelled',
        academy.match_notice_body(t.id), 'trainings');
    end if;
    delete from academy.sessions where id = t.id;
    v_deleted := v_deleted + 1;
  end loop;

  if existing.series_id is not null then
    select max((s.starts_at at time zone 'Asia/Nicosia')::date) into v_last from academy.sessions s where s.series_id = existing.series_id;
    if v_last is null then
      delete from academy.training_series where id = existing.series_id;
    elsif p_scope = 'following' then
      update academy.training_series set open_ended = false, until = v_last where id = existing.series_id;
    end if;
  end if;

  return jsonb_build_object('deleted', v_deleted, 'notified', v_notified);
end $$;
revoke all on function academy.delete_trainings(uuid, text) from public, anon;
grant execute on function academy.delete_trainings(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Sweeps: announce a week ahead; keep open-ended series going
-- ---------------------------------------------------------------------------
create or replace function academy.announce_due_trainings()
returns integer language plpgsql security definer set search_path to '' as $$
declare due record; people uuid[]; total integer := 0;
begin
  perform pg_catalog.set_config('academy.suppress_session_notifications', 'on', true);
  for due in
    select s.id from academy.sessions s
    where s.kind = 'training' and s.announced_at is null and not s.is_cancelled
      and s.starts_at > now() and s.starts_at - interval '7 days' <= now()
    for update of s skip locked
  loop
    select coalesce(array_agg(a.member_id), '{}'::uuid[]) into people from academy.session_attendees a where a.session_id = due.id;
    total := total + academy.notify_match_people(due.id, people, 'session', 'New training scheduled', academy.match_notice_body(due.id));
    update academy.sessions set announced_at = now() where id = due.id;
  end loop;
  return total;
end $$;
revoke all on function academy.announce_due_trainings() from public, anon, authenticated;

create or replace function academy.extend_training_series()
returns void language plpgsql security definer set search_path to '' as $$
declare s record;
begin
  for s in select id from academy.training_series where open_ended loop
    perform academy.generate_training_occurrences(s.id);
  end loop;
end $$;
revoke all on function academy.extend_training_series() from public, anon, authenticated;

select cron.schedule('academy-training-announcements', '* * * * *', 'select academy.announce_due_trainings();');
select cron.schedule('academy-extend-training-series', '23 3 * * *', 'select academy.extend_training_series();');
