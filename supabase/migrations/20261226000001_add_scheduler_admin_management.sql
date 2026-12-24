create or replace function public.add_scheduler_admin(p_email text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_email, '')));
  inserted_email text;
begin
  if not public.is_scheduler_admin() then
    raise exception 'Organizer access required.' using errcode = '42501';
  end if;

  if normalized_email = ''
    or pg_catalog.char_length(normalized_email) > 254
    or normalized_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;

  insert into public.scheduler_admins (email)
  values (normalized_email)
  on conflict (email) do nothing
  returning email into inserted_email;

  return inserted_email is not null;
end;
$$;

revoke all on function public.add_scheduler_admin(text) from public;
grant execute on function public.add_scheduler_admin(text) to authenticated;
