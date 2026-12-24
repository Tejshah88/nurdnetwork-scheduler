create table public.call_email_notifications (
  booking_id uuid not null references public.call_bookings(id) on delete cascade,
  notification_type text not null check (
    notification_type in ('request_received', 'organizer_notice', 'request_confirmed')
  ),
  recipient_email text not null check (
    recipient_email = lower(recipient_email)
    and position('@' in recipient_email) > 1
  ),
  delivery_status text not null check (delivery_status in ('sending', 'sent', 'failed')),
  attempts integer not null default 1 check (attempts > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (booking_id, notification_type, recipient_email)
);

alter table public.call_email_notifications enable row level security;
revoke all on public.call_email_notifications from public, anon, authenticated;
grant all on public.call_email_notifications to service_role;
grant select on public.scheduler_admins, public.call_bookings to service_role;

create or replace function public.claim_call_email_notification(
  p_booking_id uuid,
  p_notification_type text,
  p_recipient_email text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_recipient_email, '')));
  claimed boolean;
begin
  if p_notification_type is null
    or p_notification_type not in ('request_received', 'organizer_notice', 'request_confirmed')
    or normalized_email = ''
    or pg_catalog.char_length(normalized_email) > 254
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  then
    raise exception 'Invalid email notification request.' using errcode = '22023';
  end if;

  insert into public.call_email_notifications (
    booking_id,
    notification_type,
    recipient_email,
    delivery_status
  )
  values (
    p_booking_id,
    p_notification_type,
    normalized_email,
    'sending'
  )
  on conflict (booking_id, notification_type, recipient_email) do update
    set delivery_status = 'sending',
        attempts = public.call_email_notifications.attempts + 1,
        updated_at = now(),
        sent_at = null
    where public.call_email_notifications.delivery_status = 'failed'
      or (
        public.call_email_notifications.delivery_status = 'sending'
        and public.call_email_notifications.updated_at < now() - interval '5 minutes'
      )
  returning true into claimed;

  return coalesce(claimed, false);
end;
$$;

revoke all on function public.claim_call_email_notification(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.claim_call_email_notification(uuid, text, text)
  to service_role;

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
  normalized_contact_email text;
  recent_request_count integer;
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

  normalized_contact_email := lower(trim(p_contact_email));
  perform pg_advisory_xact_lock(hashtextextended('time-request:' || normalized_contact_email, 0::bigint));

  select count(*) into recent_request_count
  from public.call_bookings as booking
  where booking.booking_type = 'time_request'
    and booking.contact_email = normalized_contact_email
    and booking.created_at >= now() - interval '1 hour';

  if recent_request_count >= 3 then
    raise exception 'Please wait before sending another time request to this email address.';
  end if;

  requested_start := p_starts_at at time zone 'America/Los_Angeles';

  insert into public.call_bookings (
    booking_type, status, team_name, contact_name, contact_email,
    topic, notes, starts_at, duration_minutes
  )
  values (
    'time_request', 'pending', trim(p_team_name), trim(p_contact_name), normalized_contact_email,
    trim(p_topic), coalesce(trim(p_notes), ''), requested_start, p_duration_minutes
  )
  returning id into new_booking_id;

  return new_booking_id;
end;
$$;
