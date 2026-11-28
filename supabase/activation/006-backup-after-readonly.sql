-- READ ONLY. Export the single JSON cell privately; it contains guest data.
begin transaction isolation level repeatable read read only;
select jsonb_build_object('format','alicia-jeff-hybrid-snapshot-v1','captured_at',clock_timestamp(),
 'tables',jsonb_build_object(
 'wedding_rsvps',(select coalesce(jsonb_agg(to_jsonb(r) order by id),'[]'::jsonb) from public.wedding_rsvps r),
 'wedding_ticket_entries',(select coalesce(jsonb_agg(to_jsonb(t) order by rsvp_id),'[]'::jsonb) from public.wedding_ticket_entries t),
 'wedding_messages',(select coalesce(jsonb_agg(to_jsonb(m) order by id),'[]'::jsonb) from public.wedding_messages m),'wedding_rsvp_identity',(select coalesce(jsonb_agg(to_jsonb(i) order by rsvp_id),'[]'::jsonb) from public.wedding_rsvp_identity i)),
 'functions',(select jsonb_agg(jsonb_build_object('identity',oid::regprocedure::text,'definition',pg_get_functiondef(oid),'acl',proacl)) from pg_proc where pronamespace='public'::regnamespace and proname like 'wedding_api_%'),
 'rls',(select jsonb_agg(jsonb_build_object('table',relname,'enabled',relrowsecurity,'acl',relacl)) from pg_class where oid in ('public.wedding_rsvps'::regclass,'public.wedding_ticket_entries'::regclass,'public.wedding_rsvp_identity'::regclass)),
 'constraints',(select jsonb_agg(jsonb_build_object('name',conname,'definition',pg_get_constraintdef(oid))) from pg_constraint where conrelid in ('public.wedding_rsvps'::regclass,'public.wedding_ticket_entries'::regclass)),
 'policies',(select jsonb_agg(to_jsonb(p)) from pg_policies p where schemaname='public' and tablename in ('wedding_rsvps','wedding_ticket_entries','wedding_rsvp_identity'))
) as backup;
commit;
