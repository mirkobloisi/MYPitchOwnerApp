-- Parents may see the names of the children, parents and coaches in their team,
-- and nothing else about other families (no phone, email or date of birth).
-- Before: anyone with an approved enrolment could read every other member of the
-- same academy straight from the table, with all of those columns.

-- The table itself: own family, or people in an academy the signed-in owner,
-- staff or coach runs.
alter policy "Members can see people in their own academies" on academy.members
  using ((id in (select academy.my_member_ids())) or academy.member_in_my_academy(id));

-- Names for parents come from here. Photo, positions and date of birth are
-- returned for the caller's own family only.
create or replace function academy.academy_roster(target_academy_id uuid)
returns table(id uuid, full_name text, avatar_url text, member_kind text, positions text[], date_of_birth date)
language sql stable security definer set search_path to 'academy', 'public' as $$
  with mine as (select academy.my_member_ids() as id),
  enrolled as (
    select e.member_id from academy.enrolments e
    where e.academy_id = target_academy_id and e.status = 'approved'
  )
  select m.id, m.full_name,
    case when m.id in (select mine.id from mine) then m.avatar_url end,
    m.member_kind,
    case when m.id in (select mine.id from mine) then m.positions else '{}'::text[] end,
    case when m.id in (select mine.id from mine) then m.date_of_birth end
  from academy.members m
  where exists (select 1 from enrolled where member_id in (select mine.id from mine))
    and (
      (m.member_kind in ('player', 'guardian') and m.id in (select member_id from enrolled))
      or (m.member_kind = 'guardian' and exists (
        select 1 from academy.members c
        where c.member_kind = 'player' and c.id in (select member_id from enrolled)
          and m.id in (c.guardian_id, c.guardian_id_2)))
      or (m.is_coach and (m.id in (select member_id from enrolled) or exists (
        select 1 from public.owner_staff_memberships s
        join academy.academies a on a.pitch_owner_id = s.pitch_owner_id
        where a.id = target_academy_id and s.user_id = m.user_id and s.is_coach and s.status = 'active')))
    )
  order by m.member_kind, m.full_name;
$$;
