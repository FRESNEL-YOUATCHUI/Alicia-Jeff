begin transaction read only;
select relname,relrowsecurity from pg_class where oid='public.wedding_rsvp_identity'::regclass;
select count(*) filter(where checked_in_at is not null and official_guest_id is null) as legacy_admissions_to_reconcile,count(*) filter(where official_guest_id is not null) as bound_places from public.wedding_ticket_entries;
select proname,prosecdef,proconfig,proacl from pg_proc where pronamespace='public'::regnamespace and proname in ('wedding_api_confirm_identity','wedding_api_ticket_lookup_identity','wedding_api_ticket_phone_set','wedding_api_ticket_enter_official');
select indexname,indexdef from pg_indexes where schemaname='public' and tablename in ('wedding_ticket_entries','wedding_rsvp_identity');
select role_name,has_table_privilege(role_name,'public.wedding_rsvp_identity','select') as may_read_identity,has_function_privilege(role_name,'public.wedding_api_ticket_lookup_identity(text)','execute') as may_read_lookup from unnest(array['anon','authenticated','service_role']) role_name;
commit;
