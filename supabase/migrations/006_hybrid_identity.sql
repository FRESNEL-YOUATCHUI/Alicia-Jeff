-- Local preparation only. Apply once after explicit approval and private backup.
-- Complements 004/005; no RSVP, ticket, message, photo or admission is deleted.
begin;
do $preflight$ begin
 if to_regprocedure('public.wedding_api_confirm(jsonb,text)') is null
 or to_regprocedure('public.wedding_api_ticket_enter(text,timestamp with time zone,text)') is null
 or not (select relrowsecurity from pg_class where oid='public.wedding_ticket_entries'::regclass)
 then raise exception '004 missing or RLS disabled';end if;
 if has_schema_privilege('anon','public','CREATE') or has_schema_privilege('authenticated','public','CREATE')
 or has_function_privilege('anon','public.wedding_api_ticket_enter(text,timestamp with time zone,text)','execute')
 or has_function_privilege('authenticated','public.wedding_api_ticket_enter(text,timestamp with time zone,text)','execute')
 or not exists(select 1 from pg_roles where rolname='service_role' and rolbypassrls)
 then raise exception 'Unsafe prerequisite privileges: stop for review';end if;
end $preflight$;
create table if not exists public.wedding_rsvp_identity(
 rsvp_id uuid primary key references public.wedding_rsvps(id) on delete restrict,
 phone_hash text not null check(phone_hash ~ '^[a-f0-9]{64}$'),
 revision integer not null default 1 check(revision>0),
 updated_at timestamptz not null default now()
);
alter table public.wedding_rsvp_identity enable row level security;
revoke all on public.wedding_rsvp_identity from public,anon,authenticated;
revoke all on public.wedding_rsvp_identity from service_role;
grant select,insert,update on public.wedding_rsvp_identity to service_role;
alter table public.wedding_ticket_entries add column if not exists official_guest_id text;
alter table public.wedding_ticket_entries add column if not exists admission_request_id uuid;
do $constraint$ begin
 if not exists(select 1 from pg_constraint where conrelid='public.wedding_ticket_entries'::regclass and conname='ticket_official_guest_id_format') then
  alter table public.wedding_ticket_entries add constraint ticket_official_guest_id_format check(official_guest_id is null or official_guest_id ~ '^AJ-[0-9]{3,6}$');
 end if;
end $constraint$;
create unique index if not exists wedding_ticket_official_guest_unique on public.wedding_ticket_entries(official_guest_id) where official_guest_id is not null;
create unique index if not exists wedding_ticket_request_unique on public.wedding_ticket_entries(admission_request_id) where admission_request_id is not null;
revoke all(official_guest_id,admission_request_id) on public.wedding_ticket_entries from public,anon,authenticated;

create or replace function public.wedding_api_confirm_identity(p_input jsonb,p_token text,p_phone_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare r public.wedding_rsvps; identity_row public.wedding_rsvp_identity; result jsonb;
begin
 if p_input->>'participants' is distinct from '1' then raise exception using errcode='AJ400';end if;
 if p_phone_hash is not null and p_phone_hash !~ '^[a-f0-9]{64}$' then raise exception using errcode='AJ400';end if;
 perform pg_advisory_xact_lock(hashtextextended('rsvp:'||(p_input->>'ref_hash'),0));
 select * into r from public.wedding_rsvps where ref_hash=p_input->>'ref_hash' for update;
 if found then
  if r.first_name is distinct from p_input->>'first_name' or r.last_name is distinct from p_input->>'last_name' then raise exception using errcode='AJ409';end if;
  result:=public.wedding_api_ticket_restore(p_input->>'ref_hash',p_token)||jsonb_build_object('message_published',false);
 else
  result:=public.wedding_api_confirm(p_input,p_token);
  select * into r from public.wedding_rsvps where id=(result->'ticket'->>'id')::uuid;
 end if;
 select * into identity_row from public.wedding_rsvp_identity where rsvp_id=r.id;
 if p_phone_hash is not null then
  if identity_row.rsvp_id is not null and identity_row.phone_hash is distinct from p_phone_hash then raise exception using errcode='AJ409';end if;
  if identity_row.rsvp_id is null then
   if exists(select 1 from public.wedding_ticket_entries where rsvp_id=r.id and checked_in_at is not null) then raise exception using errcode='AJ409';end if;
   insert into public.wedding_rsvp_identity(rsvp_id,phone_hash) values(r.id,p_phone_hash) returning * into identity_row;
  end if;
 end if;
 return result||jsonb_build_object('phone_present',identity_row.rsvp_id is not null,'identity_version',coalesce(identity_row.revision,0));
end $$;

create or replace function public.wedding_api_ticket_lookup_identity(p_token text)
returns jsonb language sql security invoker set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('rsvp_id',r.id,'first_name',r.first_name,'last_name',r.last_name,
 'updated_at',r.updated_at,'checked_in_at',t.checked_in_at,'official_guest_id',t.official_guest_id,
 'admission_request_id',t.admission_request_id,'phone_hash',i.phone_hash,'identity_version',coalesce(i.revision,0))
 from public.wedding_ticket_entries t join public.wedding_rsvps r on r.id=t.rsvp_id
 left join public.wedding_rsvp_identity i on i.rsvp_id=r.id where t.token=p_token
$$;

create or replace function public.wedding_api_ticket_phone_set(p_token text,p_phone_hash text,p_expected_revision integer)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare r public.wedding_rsvps; i public.wedding_rsvp_identity;
begin
 if p_phone_hash is null or p_phone_hash !~ '^[a-f0-9]{64}$' or p_expected_revision is null or p_expected_revision<0 then raise exception using errcode='AJ400';end if;
 select rsvp.* into r from public.wedding_rsvps rsvp join public.wedding_ticket_entries t on t.rsvp_id=rsvp.id where t.token=p_token for update of rsvp;
 if not found then raise exception using errcode='AJ404';end if;
 if exists(select 1 from public.wedding_ticket_entries where rsvp_id=r.id and checked_in_at is not null) then raise exception using errcode='AJ409';end if;
 select * into i from public.wedding_rsvp_identity where rsvp_id=r.id for update;
 if i.rsvp_id is not null and i.phone_hash=p_phone_hash then return jsonb_build_object('phone_present',true,'identity_version',i.revision);end if;
 if coalesce(i.revision,0)<>p_expected_revision then raise exception using errcode='AJ409';end if;
 insert into public.wedding_rsvp_identity(rsvp_id,phone_hash) values(r.id,p_phone_hash)
 on conflict(rsvp_id) do update set phone_hash=excluded.phone_hash,revision=wedding_rsvp_identity.revision+1,updated_at=clock_timestamp() returning * into i;
 return jsonb_build_object('phone_present',true,'identity_version',i.revision);
end $$;

create or replace function public.wedding_api_ticket_enter_official(p_token text,p_expected_updated_at timestamptz,p_expected_identity_version integer,p_guest_id text,p_request_id uuid,p_roster_expires_at timestamptz)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare r public.wedding_rsvps; t public.wedding_ticket_entries; version integer;
begin
 if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or p_guest_id is null or p_guest_id !~ '^AJ-[0-9]{3,6}$' or p_request_id is null or p_expected_updated_at is null or p_expected_identity_version is null then raise exception using errcode='AJ400';end if;
 perform pg_advisory_xact_lock(hashtextextended('official-entry-mode-v1',0));
 if p_roster_expires_at is null or clock_timestamp()>=p_roster_expires_at then return jsonb_build_object('status','stale');end if;
 -- Unknown legacy consumptions require an explicit, reviewed reconciliation.
 -- Never silently reopen a place because its former name is no longer available.
 if exists(select 1 from public.wedding_ticket_entries where checked_in_at is not null and official_guest_id is null) then return jsonb_build_object('status','legacy_unmapped');end if;
 select rsvp.* into r from public.wedding_rsvps rsvp join public.wedding_ticket_entries e on e.rsvp_id=rsvp.id where e.token=p_token for update of rsvp;
 if not found then return jsonb_build_object('status','unknown');end if;
 select * into t from public.wedding_ticket_entries where rsvp_id=r.id for update;
 if t.checked_in_at is not null then return jsonb_build_object('status',case when t.admission_request_id=p_request_id then 'valid' else 'used' end,'replayed',t.admission_request_id=p_request_id,'checked_in_at',t.checked_in_at);end if;
 select revision into version from public.wedding_rsvp_identity where rsvp_id=r.id for update;
 if r.updated_at is distinct from p_expected_updated_at or coalesce(version,0)<>p_expected_identity_version then return jsonb_build_object('status','changed');end if;
 begin
  update public.wedding_ticket_entries set checked_in_at=clock_timestamp(),official_guest_id=p_guest_id,admission_request_id=p_request_id,
  admitted_name_hash=encode(sha256(convert_to('official-id:'||p_guest_id,'UTF8')),'hex')
  where rsvp_id=r.id returning * into t;
 exception when unique_violation then return jsonb_build_object('status','used');end;
 return jsonb_build_object('status','valid','replayed',false,'checked_in_at',t.checked_in_at);
end $$;

-- Preserve the historical function but prevent old deployments admitting by name
-- after any permanent official identity has been bound. Same lock as the new API.
create or replace function public.wedding_api_ticket_enter(p_token text,p_expected_updated_at timestamptz,p_name_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare r public.wedding_rsvps; t public.wedding_ticket_entries;
begin
 perform pg_advisory_xact_lock(hashtextextended('official-entry-mode-v1',0));
 if exists(select 1 from public.wedding_ticket_entries where official_guest_id is not null) then
  return jsonb_build_object('status','changed');
 end if;
 if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43}$' or p_name_hash is null or p_name_hash !~ '^[a-f0-9]{64}$'
 or p_expected_updated_at is null then raise exception using errcode='AJ400';end if;
 -- Lock the RSVP first, preventing a concurrent identity change between lookup and entry.
 select rsvp.* into r from public.wedding_rsvps rsvp
 join public.wedding_ticket_entries e on e.rsvp_id=rsvp.id where e.token=p_token for update of rsvp;
 if not found then return jsonb_build_object('status','unknown');end if;
 select * into t from public.wedding_ticket_entries where rsvp_id=r.id for update;
 if t.checked_in_at is not null then return jsonb_build_object('status','used','checked_in_at',t.checked_in_at);end if;
 if r.updated_at is distinct from p_expected_updated_at then return jsonb_build_object('status','changed');end if;
 begin
  update public.wedding_ticket_entries set checked_in_at=clock_timestamp(),admitted_name_hash=p_name_hash
  where rsvp_id=r.id returning * into t;
 exception when unique_violation then
  -- One official name cannot enter again using a second RSVP from another browser.
  return jsonb_build_object('status','used','reason','name_already_entered');
 end;
 return jsonb_build_object('status','valid','checked_in_at',t.checked_in_at);
end $$;

do $permissions$ declare fn text;role_name text; begin
 foreach fn in array array['public.wedding_api_confirm_identity(jsonb,text,text)','public.wedding_api_ticket_lookup_identity(text)','public.wedding_api_ticket_phone_set(text,text,integer)','public.wedding_api_ticket_enter_official(text,timestamp with time zone,integer,text,uuid,timestamp with time zone)'] loop
  execute format('revoke all on function %s from public,anon,authenticated',fn::regprocedure);
  execute format('grant execute on function %s to service_role',fn::regprocedure);
 end loop;
 if exists(select 1 from pg_policies where schemaname='public' and tablename='wedding_rsvp_identity') then raise exception 'Unexpected identity policy';end if;
 foreach role_name in array array['anon','authenticated'] loop
  if has_table_privilege(role_name,'public.wedding_rsvp_identity','SELECT,INSERT,UPDATE,DELETE') or has_any_column_privilege(role_name,'public.wedding_rsvp_identity','SELECT,INSERT,UPDATE') then raise exception 'Unexpected identity privilege';end if;
 end loop;
end $permissions$;
commit;
