-- Sports centre address entered at owner registration.
-- The parts are kept separately (so a city can be filtered on later) and also
-- written as one line into pitch_owners.address, which existing screens read.

alter table public.pitch_owners
  add column if not exists country text,
  add column if not exists city text,
  add column if not exists street text,
  add column if not exists street_number text,
  add column if not exists postal_code text;

-- A separate trigger, so the shared handle_new_user function stays untouched.
create or replace function public.fill_pitch_owner_address()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb;
begin
  select u.raw_user_meta_data into meta from auth.users u where u.id = new.user_id;
  if nullif(btrim(meta ->> 'venue_street'), '') is null then
    return new;
  end if;

  new.country := nullif(left(btrim(meta ->> 'venue_country'), 60), '');
  new.city := nullif(left(btrim(meta ->> 'venue_city'), 60), '');
  new.street := left(btrim(meta ->> 'venue_street'), 120);
  new.street_number := nullif(left(btrim(meta ->> 'venue_street_number'), 20), '');
  new.postal_code := nullif(left(btrim(meta ->> 'venue_postal_code'), 12), '');
  new.address := concat_ws(', ',
    concat_ws(' ', new.street, new.street_number),
    nullif(concat_ws(' ', new.postal_code, new.city), ''),
    new.country);
  return new;
end;
$$;

revoke all on function public.fill_pitch_owner_address() from public, anon, authenticated;

drop trigger if exists fill_pitch_owner_address_trigger on public.pitch_owners;
create trigger fill_pitch_owner_address_trigger
  before insert on public.pitch_owners
  for each row when (new.user_id is not null)
  execute function public.fill_pitch_owner_address();

-- Same protection as pitch_owners.address: an owner cannot rewrite the parts
-- directly, and when the address is erased (account closure) they go too.
create or replace function public.guard_pitch_owner_address_parts()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') and not public.is_super_admin() then
    new.country := old.country;
    new.city := old.city;
    new.street := old.street;
    new.street_number := old.street_number;
    new.postal_code := old.postal_code;
  end if;
  if new.address is null and old.address is not null then
    new.country := null;
    new.city := null;
    new.street := null;
    new.street_number := null;
    new.postal_code := null;
  end if;
  return new;
end;
$$;

-- Named to run after protect_pitch_owner_columns_trigger, which restores
-- address for anyone not allowed to change it.
drop trigger if exists zz_guard_pitch_owner_address_parts on public.pitch_owners;
create trigger zz_guard_pitch_owner_address_parts
  before update on public.pitch_owners
  for each row
  execute function public.guard_pitch_owner_address_parts();
