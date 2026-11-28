-- Non-destructive rollback only before any hybrid admission. Retains all data.
begin;
do $$ begin if exists(select 1 from public.wedding_ticket_entries where official_guest_id is not null) then raise exception 'Hybrid entries exist. Keep the hybrid guard and reconcile before rollback.';end if;end $$;
create or replace function public.wedding_api_ticket_enter(p_token text,p_expected_updated_at timestamptz,p_name_hash text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare r public.wedding_rsvps; t public.wedding_ticket_entries;
begin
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
revoke execute on function public.wedding_api_ticket_enter_official(text,timestamp with time zone,integer,text,uuid,timestamp with time zone) from service_role;
commit;
