import test from 'node:test';
import assert from 'node:assert/strict';
import {hybridHttp} from './hybrid-http.mjs';
import {ROSTER_COLUMNS} from '../serverless/roster.mjs';
import {phoneHash} from '../serverless/phone.mjs';
const row=(id,name,phone='',mode='name_phone',confirmed='')=>[id,name,confirmed,'',phone,mode,true];
test('phone priority and country selection through real handler and isolated SQL 006',async t=>{
 const f=await hybridHttp([ROSTER_COLUMNS,row('AJ-201','Cameroun Identite',237699123456),row('AJ-202','Sophie Test','+237698123456'),row('AJ-203','Sophie Test','+237697123456'),row('AJ-204','En Attente'),row('AJ-205','A Corriger','+221770000004')]);
 const ticket=async(first,last,phone,country='SN')=>{const response=await f.confirm(first,last,phone,country);assert.equal(response.status,200);return response.body.ticket;};
 try{
 await t.test('national CM, international +237 and 00237 have same stored HMAC; RSVP never reads Sheets',async()=>{
  for(const [phone,country]of [['699123456','CM'],['6 99 12 34 56','CM'],['+237 6 99 12 34 56','SN'],['00237699123456','INTL']]){
   const value=await ticket('Nom Different','Recette',phone,country),state=await f.repo.lookupTicket(value.qr_token);assert.equal(state.phone_hash,phoneHash('+237699123456',f.secret));
  }
  assert.equal(f.reads,0);assert.equal((await f.confirm('Erreur','Pays','699123456','SN')).status,400);assert.equal((await f.confirm('Erreur','Prefixe','699123456','INTL')).status,400);
 });
 await t.test('different name plus exact CM phone admits once for all tickets',async()=>{
  const a=await ticket('Sans','Rapport','699123456','CM'),b=await ticket('Autre','Identite','+237699123456');
  assert.equal((await f.scan(a)).body.status,'valid');assert.equal(new URL(f.lastReadUrl).searchParams.get('valueRenderOption'),'UNFORMATTED_VALUE');assert.equal((await f.scan(b)).body.status,'used');
  assert.equal((await f.pg.query("select count(*)::int n from wedding_ticket_entries where official_guest_id='AJ-201'")).rows[0].n,1);
 });
 await t.test('CM homonyms with different phones each identify their own official place',async()=>{
  const a=await ticket('Sophie','Test','+237698123456'),b=await ticket('Sophie','Test','697123456','CM');
  assert.deepEqual((await Promise.all([f.scan(a),f.scan(b)])).map(r=>r.body.status),['valid','valid']);
 });
 await t.test('shared CM phone requires one reliable complementary identity; never arbitrary',async()=>{
  f.rows.push(row('AJ-206','Nadia Recette','+237696123456'),row('AJ-207','Mireille Recette','+237696123456'));
  const ambiguous=await ticket('Nom','Quelconque','+237696123456');assert.equal((await f.scan(ambiguous)).body.status,'identity');
  const resolved=await ticket('Recette','Nadia','696123456','CM');assert.equal((await f.scan(resolved)).body.status,'valid');
 });
 await t.test('missing official number later added: same QR, fresh read, recovery and one concurrent admission',async()=>{
  const a=await ticket('Inconnu','Complet','+237695123456'),before=f.reads;assert.equal((await f.scan(a)).body.status,'absent');assert.equal((await f.repo.lookupTicket(a.qr_token)).checked_in_at,null);
  f.rows.find(r=>r[0]==='AJ-204')[4]='+237695123456';
  const recovered=await f.post('/api/rsvp/ticket',{qr_token:a.qr_token});assert.deepEqual(recovered.body.ticket,a);
  const outcomes=await Promise.all([f.scan(a),f.scan(a)]);assert.deepEqual(outcomes.map(r=>r.body.status).sort(),['used','valid']);assert.ok(f.reads>=before+2);
  assert.equal((await f.pg.query("select count(*)::int n from wedding_ticket_entries where official_guest_id='AJ-204'")).rows[0].n,1);
 });
 await t.test('incorrect official number correction recognizes the existing ticket without another RSVP',async()=>{
  const a=await ticket('A','Corriger','+221770000005');assert.equal((await f.scan(a)).body.status,'identity');assert.equal((await f.repo.lookupTicket(a.qr_token)).checked_in_at,null);
  f.rows.find(r=>r[0]==='AJ-205')[4]='+221770000005';assert.equal((await f.scan(a)).body.status,'valid');assert.equal((await f.scan(a)).body.status,'used');
 });
 await t.test('known name without official phone admits; adding phone later cannot reopen its official place',async()=>{
  f.rows.push(row('AJ-209','Nom Complete'));const a=await ticket('Nom','Complete');assert.equal((await f.scan(a)).body.status,'valid');
  f.rows.find(r=>r[0]==='AJ-209')[4]='+237694123456';const b=await ticket('Quelconque','Different','694123456','CM');assert.equal((await f.scan(b)).body.status,'used');
 });
 await t.test('wrong phone or Google outage never consumes, and explicit international works for other countries',async()=>{
  const a=await ticket('Cameroun','Identite','+221770000009');assert.equal((await f.scan(a)).body.status,'identity');assert.equal((await f.repo.lookupTicket(a.qr_token)).checked_in_at,null);
  f.rows.push(row('AJ-208','Place Francaise','+33612345678'));const b=await ticket('Visiteur','International','0033612345678','INTL');f.offline=true;assert.equal((await f.scan(b)).body.status,'error');assert.equal((await f.repo.lookupTicket(b.qr_token)).checked_in_at,null);f.offline=false;assert.equal((await f.scan(b)).body.status,'valid');
 });
 }finally{await f.close();}
});
