import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {createServer} from 'node:http';
import {database,clientFor} from './database.mjs';import {Repository} from '../serverless/repository.mjs';import {createHandler,ENTRY_OPENS_AT} from '../serverless/handler.mjs';import {OfficialList} from '../serverless/official-list.mjs';import {ROSTER_COLUMNS} from '../serverless/roster.mjs';import {requireStaff} from '../serverless/supabase.mjs';import {createRsvpRef} from '../shared/rsvp-reference.mjs';import {phoneHash} from '../serverless/phone.mjs';
const secret='isolated-hybrid-secret-at-least-32-characters';
const row=(id,name,mode='name',phone='',aliases='')=>[id,name,'',aliases,phone,mode,true];
test('hybrid real HTTP + isolated PostgreSQL 006, no hosted data or real admissions',async t=>{
 const {pg}=await database({hybrid:true}),client=clientFor(pg),repo=new Repository(client);let reads=0,offline=false,rows=[ROSTER_COLUMNS,row('AJ-002','Abou Bakr Diallo','name','','Bakr=Bak'),row('AJ-015','Astou','name_phone','770000004'),row('AJ-016','Astou','name_phone','770000005'),row('AJ-076','Mari de Yolande','phone','770000006')];
 const list=new OfficialList({env:{},authFactory:()=>({getRequestHeaders:async()=>new Headers()}),fetchImpl:async()=>{reads++;if(offline)throw Error();return new Response(JSON.stringify({values:rows}));}});
 const server=createServer(createHandler({entryNow:()=>ENTRY_OPENS_AT,repo,storage:{},officialList:list,authenticate:req=>requireStaff(req,client),rateSecret:secret}));await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const post=async(path,body,headers={})=>{const r=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'Sec-Fetch-Site':'same-origin',...headers},body:JSON.stringify(body)});return{status:r.status,body:await r.json()};};
 const confirm=async(first_name,last_name,telephone)=>{const input={first_name,last_name};const r=await post('/api/rsvp',{...input,client_ref:await createRsvpRef(input),...(telephone?{telephone}:{})});assert.equal(r.status,200);return r.body;};
 const scan=async(ticket,id=randomUUID(),auth='valid')=>{const open=await fetch(origin+'/api/tickets/open?token='+ticket.qr_token,{headers:{Accept:'application/json',Authorization:'Bearer '+auth}});if(open.status!==200)return{status:open.status};const input=await open.json();return post('/api/tickets/verify',{token:ticket.qr_token,proof:input.proof,request_id:id},{Authorization:'Bearer '+auth,Cookie:open.headers.get('set-cookie').split(';')[0]});};
 try{
 await t.test('public RSVP accepts missing/valid phones and unknown guests without Google, leaks no phone/hash',async()=>{
  for(const phone of [undefined,'77 000 00 04','+33 6 12 34 56 78']){const value=await confirm('Hors','Liste',phone);assert.equal(reads,0);assert.equal(JSON.stringify(value).includes('770000004'),false);assert.equal(JSON.stringify(value).includes('phone_hash'),false);}
  const input={first_name:'Test',last_name:'Invalid'};assert.equal((await post('/api/rsvp',{...input,client_ref:await createRsvpRef(input),telephone:'invalid'})).status,400);
 });
 await t.test('two Astou have independent places; missing/wrong phones or wrong name do not admit',async()=>{
  const a=(await confirm('Astou','Ndiaye','770000004')).ticket,b=(await confirm('Astou','Fall','770000005')).ticket;
  assert.equal((await scan(a)).body.status,'valid');assert.equal((await scan(b)).body.status,'valid');assert.equal((await scan(a)).body.status,'used');
  for(const [first,last,phone]of [['Astou','Autre',undefined],['Astou','Autre','770000009']]){const ticket=(await confirm(first,last,phone)).ticket;assert.equal((await scan(ticket)).body.status,'identity');assert.equal((await repo.lookupTicket(ticket.qr_token)).checked_in_at,null);}
 });
 await t.test('a different name and correct phone identifies the same already consumed official place',async()=>{const ticket=(await confirm('Autre','Nom','770000004')).ticket;assert.equal((await scan(ticket)).body.status,'used');assert.equal((await repo.lookupTicket(ticket.qr_token)).checked_in_at,null);});
 await t.test('several name/alias tickets for AJ-002 race to one admission, repeat response is idempotent',async()=>{
  const a=(await confirm('Abou','Bak')).ticket,b=(await confirm('Diallo','Bakr')).ticket,id=randomUUID();
  const results=await Promise.all([scan(a,id),scan(b)]);assert.deepEqual(results.map(r=>r.body.status).sort(),['used','valid']);assert.equal((await pg.query("select count(*)::int n from wedding_ticket_entries where official_guest_id='AJ-002'")).rows[0].n,1);
  const admitted=results[0].body.status==='valid'?a:b;const state=await repo.lookupTicket(admitted.qr_token);const same=await scan(admitted,state.admission_request_id);assert.equal(same.body.status,'valid');assert.equal(same.body.replayed,true);assert.equal((await scan(admitted)).body.status,'used');
 });
 await t.test('phone-only unknown designation is identified; aliases, names and row reordering cannot reopen place',async()=>{
  const ticket=(await confirm('Jean Pierre','Kamga','00221770000006')).ticket;assert.equal((await scan(ticket)).body.status,'valid');
  rows=[rows[0],...rows.slice(1).reverse()];const entry=rows.find(r=>r[0]==='AJ-076');entry[1]='Nom corrigé';entry[4]='770000007';
  const next=(await confirm('Nom','Ajouté','770000007')).ticket;assert.equal((await scan(next)).body.status,'used');
 });
 await t.test('recover/update phone keeps QR and names, does not disclose value, and rejects stale revisions',async()=>{
  rows.push(row('AJ-090','Madame X','phone','770000008'));const ticket=(await confirm('Inconnu','Patronyme')).ticket;
  assert.equal((await scan(ticket)).body.status,'absent');
  const recovered=await post('/api/rsvp/ticket',{qr_token:ticket.qr_token});assert.equal(recovered.body.identity_version,0);
  const changed=await post('/api/rsvp/ticket',{qr_token:ticket.qr_token,telephone:'770000008',identity_version:0});assert.equal(changed.status,200);assert.deepEqual(changed.body.ticket,ticket);assert.equal(changed.body.phone_present,true);assert.equal(JSON.stringify(changed.body).includes('770000008'),false);
  assert.equal((await post('/api/rsvp/ticket',{qr_token:ticket.qr_token,telephone:'770000009',identity_version:0})).status,409);
  assert.equal((await scan(ticket)).body.status,'valid');assert.equal((await post('/api/rsvp/ticket',{qr_token:ticket.qr_token,telephone:'770000009',identity_version:1})).status,409);
 });
 await t.test('fresh list corrections take effect, disabled IDs and outage never consume',async()=>{
  const ticket=(await confirm('Camille','Ajouté')).ticket;assert.equal((await scan(ticket)).body.status,'absent');rows.push(row('AJ-100','Camille Ajouté'));rows.find(r=>r[0]==='AJ-100')[6]=false;assert.equal((await scan(ticket)).body.status,'absent');rows.find(r=>r[0]==='AJ-100')[6]=true;
  offline=true;assert.equal((await scan(ticket)).body.status,'error');assert.equal((await repo.lookupTicket(ticket.qr_token)).checked_in_at,null);offline=false;assert.equal((await scan(ticket)).body.status,'valid');
 });
 await t.test('unauthorized staff, anonymous links and previews do not consume; invalid and unknown QR fail closed',async()=>{
  const ticket=(await confirm('Jamais','Admis')).ticket;assert.equal((await scan(ticket,undefined,'no-role')).status,403);assert.equal((await fetch(origin+'/api/tickets/open?token='+ticket.qr_token,{headers:{Accept:'application/json'}})).status,401);assert.equal((await scan({qr_token:'z'.repeat(43)})).body.status,'unknown');assert.equal((await repo.lookupTicket(ticket.qr_token)).checked_in_at,null);
 });
 await t.test('stale roster, concurrent phone edit and old name admission path cannot bypass guards',async()=>{
  const ticket=(await confirm('Nouvelle','Place')).ticket;let guest=await repo.lookupTicket(ticket.qr_token);
  assert.equal((await repo.enterOfficial(ticket.qr_token,guest.updated_at,0,'AJ-110',randomUUID(),new Date(Date.now()-1).toISOString())).status,'stale');
  await repo.setTicketPhone(ticket.qr_token,'770000009',0,secret);assert.equal((await repo.enterOfficial(ticket.qr_token,guest.updated_at,0,'AJ-110',randomUUID(),new Date(Date.now()+5000).toISOString())).status,'changed');
  assert.equal((await repo.enterTicket(ticket.qr_token,guest.updated_at,'old-name')).status,'changed');assert.equal((await repo.lookupTicket(ticket.qr_token)).checked_in_at,null);
 });
 await t.test('new tables/functions remain private with RLS and safe search_path',async()=>{
  for(const role of ['anon','authenticated']){assert.equal((await pg.query("select has_table_privilege($1,'public.wedding_rsvp_identity','select') ok",[role])).rows[0].ok,false);assert.equal((await pg.query("select has_function_privilege($1,'public.wedding_api_ticket_lookup_identity(text)','execute') ok",[role])).rows[0].ok,false);}
  assert.equal((await pg.query("select relrowsecurity from pg_class where oid='public.wedding_rsvp_identity'::regclass")).rows[0].relrowsecurity,true);
  assert.equal((await pg.query("select count(*)::int n from pg_proc where proname in ('wedding_api_confirm_identity','wedding_api_ticket_lookup_identity','wedding_api_ticket_phone_set','wedding_api_ticket_enter_official') and (prosecdef or not proconfig @> array['search_path=pg_catalog, pg_temp'])")).rows[0].n,0);
  assert.equal((await pg.query('select phone_hash from wedding_rsvp_identity limit 1')).rows[0].phone_hash.length,64);assert.equal(phoneHash('770000004',secret).length,64);
 });
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pg.close();}
});
