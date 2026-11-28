begin transaction read only;
select current_database(),current_user,to_regprocedure('public.wedding_api_confirm_identity(jsonb,text,text)') as migration_006_function,
 to_regclass('public.wedding_rsvp_identity') as identity_table,to_regprocedure('public.wedding_api_ticket_enter_official(text,timestamp with time zone,integer,text,uuid,timestamp with time zone)') as official_entry_function;
select count(*) as confirmed,count(*) filter(where checked_in_at is not null) as existing_admissions from public.wedding_ticket_entries;
select c.relname,c.relrowsecurity,c.relacl from pg_class c where c.oid in ('public.wedding_rsvps'::regclass,'public.wedding_ticket_entries'::regclass);
select tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname='public' and tablename in ('wedding_rsvps','wedding_ticket_entries','wedding_rsvp_identity');
select routine_name,grantee,privilege_type from information_schema.routine_privileges where specific_schema='public' and routine_name like 'wedding_api_ticket_%';
commit;
