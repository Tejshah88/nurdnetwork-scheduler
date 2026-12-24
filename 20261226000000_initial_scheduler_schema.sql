-- Database schema and safe booking functions for the NURD Network scheduler.
create table public.scheduler_admins (
  email text primary key check (email = lower(email) and position('@' in email) > 1),
  created_at timestamptz not null default now()
);

create table public.availability_rules (
  id uuid primary key default gen_random_uuid(),
  weekday smallint not null unique check (weekday between 0 and 6),
  start_time time not null,
  end_time time not null,
  timezone text not null default 'America/Los_Angeles',
  slot_minutes smallint not null default 60 check (slot_minutes in (30, 60)),
  enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_time > start_time)
);

create table public.call_bookings (
  id uuid primary key default gen_random_uuid(),
  booking_type text not null check (booking_type in ('scheduled', 'time_request')),
  status text not null check (status in ('confirmed', 'pending', 'declined', 'cancelled', 'completed')),
  team_name text not null check (length(trim(team_name)) between 1 and 120),
  contact_name text not null check (length(trim(contact_name)) between 1 and 120),
  contact_email text not null check (
    length(contact_email) <= 254
    and position('@' in contact_email) > 1
    and position('.' in split_part(contact_email, '@', 2)) > 1
  ),
  topic text not null check (length(trim(topic)) between 1 and 160),
  notes text not null default '' check (length(notes) <= 2000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  duration_minutes smallint not null check (duration_minutes in (30, 60, 90, 120, 150, 180)),
  meet_link text check (meet_link is null or meet_link ~ '^https?://'),
  google_calendar_event_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint confirmed_calls_cannot_overlap
    exclude using gist (
      tstzrange(starts_at, ends_at, '[)') with &&
    )
    where (status = 'confirmed')
);

create index call_bookings_start_status_idx
  on public.call_bookings (starts_at, status);

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger availability_rules_touch_updated_at
before update on public.availability_rules
for each row execute function public.touch_updated_at();

create trigger call_bookings_touch_updated_at
before update on public.call_bookings
for each row execute function public.touch_updated_at();

create or replace function public.sync_booking_times()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.ends_at := new.starts_at + new.duration_minutes * interval '1 minute';
  return new;
end;
$$;

create trigger call_bookings_sync_times
before insert or update on public.call_bookings
for each row execute function public.sync_booking_times();

create or replace function public.is_scheduler_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.scheduler_admins as admin
    where admin.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

revoke all on function public.is_scheduler_admin() from public;
grant execute on function public.is_scheduler_admin() to authenticated;

create or replace function public.get_open_slots(
  p_start_date date,
  p_end_date date,
  p_duration_minutes smallint default 60
)
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $$
begin
  if p_start_date is null or p_end_date is null or p_end_date < p_start_date then
    raise exception 'Choose a valid date range.';
  end if;
  if p_end_date - p_start_date > 90 then
    raise exception 'The calendar range cannot exceed 90 days.';
  end if;
  if p_duration_minutes is null or p_duration_minutes not in (30, 60, 90, 120, 150, 180) then
    raise exception 'Choose a call length between 30 minutes and 3 hours.';
  end if;

  return query
  with days as (
    select local_day::date as local_date
    from pg_catalog.generate_series(
      p_start_date::timestamp,
      p_end_date::timestamp,
      interval '1 day'
    ) as date_series(local_day)
  ),
  candidates as (
    select
      ((days.local_date + rule.start_time)
        + pg_catalog.make_interval(mins => step.slot_index * rule.slot_minutes))
        at time zone rule.timezone as slot_start
    from public.availability_rules as rule
    cross join days
    cross join lateral pg_catalog.generate_series(
      0,
      floor(
        (
          extract(epoch from (rule.end_time - rule.start_time)) / 60
          - p_duration_minutes
        ) / rule.slot_minutes
      )::integer
    ) as step(slot_index)
    where rule.enabled
      and rule.weekday = extract(dow from days.local_date)::smallint
  )
  select
    candidate.slot_start,
    candidate.slot_start + p_duration_minutes * interval '1 minute'
  from candidates as candidate
  where candidate.slot_start > now()
    and not exists (
      select 1
      from public.call_bookings as booking
      where booking.status = 'confirmed'
        and tstzrange(booking.starts_at, booking.ends_at, '[)') && tstzrange(
          candidate.slot_start,
          candidate.slot_start + p_duration_minutes * interval '1 minute',
          '[)'
        )
    )
  order by candidate.slot_start;
end;
$$;

create or replace function public.create_call_booking(
  p_team_name text,
  p_contact_name text,
  p_contact_email text,
  p_topic text,
  p_notes text,
  p_starts_at timestamptz,
  p_duration_minutes smallint
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  new_booking_id uuid;
  local_booking_date date;
begin
  if p_team_name is null or length(trim(p_team_name)) not between 1 and 120
    or p_contact_name is null or length(trim(p_contact_name)) not between 1 and 120
    or p_contact_email is null or length(p_contact_email) > 254
    or position('@' in p_contact_email) < 2
    or position('.' in split_part(p_contact_email, '@', 2)) < 2
    or p_topic is null or length(trim(p_topic)) not between 1 and 160
    or length(coalesce(p_notes, '')) > 2000
    or p_starts_at is null or p_starts_at <= now()
    or p_starts_at > now() + interval '90 days'
  then
    raise exception 'Check the contact details and choose a future open time.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(619824013947::bigint);
  local_booking_date := (p_starts_at at time zone 'America/Los_Angeles')::date;

  if not exists (
    select 1
    from public.get_open_slots(local_booking_date, local_booking_date, p_duration_minutes) as slot
    where slot.starts_at = p_starts_at
  ) then
    raise exception 'That time was just taken or is no longer available. Choose another open slot.';
  end if;

  insert into public.call_bookings (
    booking_type, status, team_name, contact_name, contact_email,
    topic, notes, starts_at, duration_minutes
  )
  values (
    'scheduled', 'confirmed', trim(p_team_name), trim(p_contact_name), lower(trim(p_contact_email)),
    trim(p_topic), coalesce(trim(p_notes), ''), p_starts_at, p_duration_minutes
  )
  returning id into new_booking_id;

  return new_booking_id;
end;
$$;

create or replace function public.request_call_time(
  p_team_name text,
  p_contact_name text,
  p_contact_email text,
  p_topic text,
  p_notes text,
  p_starts_at timestamp without time zone,
  p_duration_minutes smallint
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  new_booking_id uuid;
  requested_start timestamptz;
begin
  if p_team_name is null or length(trim(p_team_name)) not between 1 and 120
    or p_contact_name is null or length(trim(p_contact_name)) not between 1 and 120
    or p_contact_email is null or length(p_contact_email) > 254
    or position('@' in p_contact_email) < 2
    or position('.' in split_part(p_contact_email, '@', 2)) < 2
    or p_topic is null or length(trim(p_topic)) not between 1 and 160
    or length(coalesce(p_notes, '')) > 2000
    or p_starts_at is null
    or p_starts_at <= (now() at time zone 'America/Los_Angeles')
    or (p_starts_at at time zone 'America/Los_Angeles') > now() + interval '180 days'
    or p_duration_minutes is null or p_duration_minutes not in (30, 60, 90, 120, 150, 180)
  then
    raise exception 'Check the request details and choose a future date and time.';
  end if;

  requested_start := p_starts_at at time zone 'America/Los_Angeles';

  insert into public.call_bookings (
    booking_type, status, team_name, contact_name, contact_email,
    topic, notes, starts_at, duration_minutes
  )
  values (
    'time_request', 'pending', trim(p_team_name), trim(p_contact_name), lower(trim(p_contact_email)),
    trim(p_topic), coalesce(trim(p_notes), ''), requested_start, p_duration_minutes
  )
  returning id into new_booking_id;

  return new_booking_id;
end;
$$;

revoke all on function public.get_open_slots(date, date, smallint) from public;
revoke all on function public.create_call_booking(text, text, text, text, text, timestamptz, smallint) from public;
revoke all on function public.request_call_time(text, text, text, text, text, timestamp without time zone, smallint) from public;

grant execute on function public.get_open_slots(date, date, smallint) to anon, authenticated;
grant execute on function public.create_call_booking(text, text, text, text, text, timestamptz, smallint) to anon, authenticated;
grant execute on function public.request_call_time(text, text, text, text, text, timestamp without time zone, smallint) to anon, authenticated;

revoke all on public.scheduler_admins, public.availability_rules, public.call_bookings from anon, public;
grant select on public.scheduler_admins to authenticated;
grant select, insert, update, delete on public.availability_rules, public.call_bookings to authenticated;

alter table public.scheduler_admins enable row level security;
alter table public.availability_rules enable row level security;
alter table public.call_bookings enable row level security;

create policy "Organizers can read the allowlist"
  on public.scheduler_admins for select to authenticated
  using (public.is_scheduler_admin());

create policy "Organizers manage availability"
  on public.availability_rules for all to authenticated
  using (public.is_scheduler_admin())
  with check (public.is_scheduler_admin());

create policy "Organizers manage bookings"
  on public.call_bookings for all to authenticated
  using (public.is_scheduler_admin())
  with check (public.is_scheduler_admin());

insert into public.availability_rules (weekday, start_time, end_time, timezone, slot_minutes, enabled)
values (0, '08:00', '12:00', 'America/Los_Angeles', 60, true)
on conflict (weekday) do nothing;
