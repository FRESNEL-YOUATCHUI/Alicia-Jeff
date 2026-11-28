import {createHash} from 'node:crypto';
export const digest=value=>createHash('sha256').update(value).digest('hex');
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export function readSnapshot(value){let data=value;if(Array.isArray(data)&&data.length===1)data=data[0];if(data?.backup!==undefined)data=data.backup;if(typeof data==='string')data=JSON.parse(data);if(data?.format!=='alicia-jeff-hybrid-snapshot-v1'||!data.tables||['wedding_rsvps','wedding_ticket_entries','wedding_messages'].some(t=>!Array.isArray(data.tables[t])))throw Error('Snapshot format invalid. Use the supplied readonly SQL export.');return data;}
const literal=value=>"'"+String(value).replaceAll("'","''")+"'";
const sorted=(rows,key)=>[...rows].sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);
export function cleanupPlan(snapshot,ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>200||ids.some(id=>!uuid(id))||new Set(ids).size!==ids.length)throw Error('Provide an explicit nonempty unique UUID list, at most 200.');
 if(!Array.isArray(snapshot.tables.wedding_rsvp_identity))throw Error('A fresh after-006 snapshot is required.');
 const selected=new Set(ids),tables=snapshot.tables;
 if(ids.some(id=>!tables.wedding_rsvps.some(r=>r.id===id)))throw Error('An approved RSVP UUID is missing from the snapshot.');
 const rules=[['wedding_rsvps','id','id'],['wedding_ticket_entries','rsvp_id','rsvp_id'],['wedding_messages','response_id','id'],['wedding_rsvp_identity','rsvp_id','rsvp_id']];
 const target=Object.fromEntries(rules.map(([table,foreign,key])=>[table,sorted(tables[table].filter(r=>selected.has(r[foreign])),key)]));
 const array='array['+ids.map(id=>literal(id)+'::uuid').join(',')+']';
 const current="jsonb_build_object("+rules.map(([table,foreign,key])=>literal(table)+",(select coalesce(jsonb_agg(to_jsonb(r) order by "+key+"),'[]'::jsonb) from public."+table+" r where "+foreign+"=any("+array+"))").join(',')+")";
 const sql='-- PRIVATE. Preview only until owner approves these exact RSVP UUIDs.\nbegin;\nlock table public.wedding_rsvps,public.wedding_ticket_entries,public.wedding_messages,public.wedding_rsvp_identity in share row exclusive mode;\ndo $$ begin if '+current+' is distinct from '+literal(JSON.stringify(target))+'::jsonb then raise exception $msg$Snapshot changed: stop and back up again$msg$;end if;end $$;\n'+[['wedding_messages','response_id'],['wedding_rsvp_identity','rsvp_id'],['wedding_ticket_entries','rsvp_id'],['wedding_rsvps','id']].map(([table,key])=>'delete from public.'+table+' where '+key+'=any('+array+');').join('\n')+'\ncommit;\n';
 return {sql,counts:Object.fromEntries(Object.entries(target).map(([k,v])=>[k,v.length])),backup:{...snapshot,tables:target},ids};
}
export function legacyPlan(snapshot,roster,overrides={}){
 if(!Array.isArray(roster)||roster[0]?.[0]!=='guest_id')throw Error('Structured roster required.');
 const normalized=v=>String(v).normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().replace(/\s+/gu,' ');
 const rows=roster.slice(1),admitted=snapshot.tables.wedding_ticket_entries.filter(t=>t.checked_in_at&&!t.official_guest_id),bindings=[];
 for(const ticket of admitted){const found=rows.filter(r=>[r[1],r[2],...String(r[3]||'').split(';').filter(s=>!s.includes('='))].filter(Boolean).some(name=>digest(normalized(name))===ticket.admitted_name_hash));let id=overrides[ticket.rsvp_id];if(id&&!rows.some(r=>r[0]===id))throw Error('An override uses an unknown official ID.');if(!id&&found.length===1)id=found[0][0];if(!id)throw Error('An admitted legacy ticket needs an explicit reviewed identity mapping. No SQL generated.');bindings.push({...ticket,guest_id:id});}
 if(new Set(bindings.map(b=>b.guest_id)).size!==bindings.length)throw Error('Several legacy admissions target one official place. Stop for review.');
 if(snapshot.tables.wedding_ticket_entries.some(t=>t.official_guest_id&&bindings.some(b=>b.guest_id===t.official_guest_id)))throw Error('Official place already bound.');
 const sql='-- PRIVATE. Apply only after 006 and owner review. No entry timestamp/token/name is changed.\nbegin;\nlock table public.wedding_ticket_entries in share row exclusive mode;\ndo $$ begin if (select count(*) from public.wedding_ticket_entries where checked_in_at is not null and official_guest_id is null)<>'+bindings.length+" then raise exception 'Legacy snapshot changed';end if;end $$;\n"+bindings.map(b=>"do $$ begin update public.wedding_ticket_entries set official_guest_id="+literal(b.guest_id)+" where rsvp_id="+literal(b.rsvp_id)+"::uuid and token="+literal(b.token)+" and checked_in_at="+literal(b.checked_in_at)+"::timestamptz and admitted_name_hash="+literal(b.admitted_name_hash)+" and official_guest_id is null;if not found then raise exception 'Admission changed: stop';end if;end $$;").join('\n')+'\ncommit;\n';
 return {sql,count:bindings.length};
}

export function parseSnapshotText(text){
 const input=text.replace(/^\uFEFF/,'').trim();
 if(input.startsWith('{')||input.startsWith('['))return readSnapshot(JSON.parse(input));
 const rows=[];let row=[],cell='',quoted=false;
 for(let i=0;i<input.length;i++){const c=input[i];if(c==='"'){if(quoted&&input[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(!quoted&&(c===','||c==='\n')){row.push(cell);cell='';if(c==='\n'){rows.push(row);row=[];}}else if(c!=='\r'||quoted)cell+=c;}
 if(quoted)throw Error('Invalid snapshot CSV quoting.');row.push(cell);if(row.some(Boolean))rows.push(row);
 if(rows.length!==2||rows[0].length!==1||rows[0][0].trim()!=='backup'||rows[1].length!==1)throw Error('Expected the single backup column exported by supplied SQL.');
 return readSnapshot(JSON.parse(rows[1][0]));
}
