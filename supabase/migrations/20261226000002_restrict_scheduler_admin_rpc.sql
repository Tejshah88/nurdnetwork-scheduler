revoke all on function public.add_scheduler_admin(text) from public, anon;
grant execute on function public.add_scheduler_admin(text) to authenticated;
