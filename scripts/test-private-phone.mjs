// Opt-in private-data regression: local SQL and HTTP only, no hosted write or SMS.
import nativeTest from 'node:test';
let failed=false;
const test=(name,run)=>nativeTest(name,async()=>{try{await run();}catch(error){failed=true;throw error;}});
import fs from 'node:fs/promises';
import {compileRoster,recognizeGuest,nameWords} from '../serverless/roster.mjs';
import {normalizePhone} from '../shared/phone.mjs';
import {phoneHash} from '../serverless/phone.mjs';
import {hybridHttp} from '../tests/hybrid-http.mjs';
const file=new URL('../.qa-artifacts/private/official-google-current-128.json',import.meta.url),checks=[];
function check(condition,label){if(!condition)throw Error('Private regression failed: '+label);checks.push(label);}
let source;try{source=JSON.parse(await fs.readFile(file,'utf8'));}catch{throw Error('Private snapshot missing or unreadable; export the existing private sheet, no invented phone.');}
const present=source.slice(1).filter(r=>['name_phone','phone'].includes(r[5])&&r[4]);
check(source.length===129&&new Set(source.slice(1).map(r=>r[0])).size===128,'128 official identities preserved');
check(present.length===1&&present[0][0]==='AJ-055'&&present[0][5]==='name_phone','unique existing phone belongs to expected official row');
const target=present[0],id=target[0],raw=String(target[4]),secret='private-isolated-test-key-at-least-32-characters';let phone;
try{phone=normalizePhone(raw);}catch{throw Error('Private official phone is invalid; value redacted.');}
check(phone.startsWith('+221'),'existing number is Senegalese');
const national=phone.slice(4),spaced=national.replace(/(\d{2})(\d{3})(\d{2})(\d{2})/,'$1 $2 $3 $4');
const roster=compileRoster(source,{secret}),official=nameWords(target[2]||target[1]).join(' '),words=official.split(' '),first=words[0],last=words.slice(1).join(' ')||'Ajout';
const conflict=source.slice(1).find(r=>r[5]==='name'&&nameWords(r[2]||r[1]).length>=2&&recognizeGuest(roster,{first_name:r[2]||r[1],last_name:'',phone_hash:null}).status==='recognized');
check(!!conflict,'a distinct clear official identity is available for contradiction test');
const match=(first_name,last_name,value,country='SN')=>recognizeGuest(roster,{first_name,last_name,phone_hash:value?phoneHash(value,secret,country):null});
await test('private Senegalese official entry: redacted recognition matrix, no external service',()=>{
 for(const [a,b,label]of [[first,'','official single word at recognition only'],[first,last,'official identity with additional name'],['Visiteur Fictif','Essai Unique','completely different RSVP name']])check(match(a,b,phone).guest_id===id,label);
 for(const [value,country,label]of [[phone,'SN','plus prefix'],['00'+phone.slice(1),'SN','00 prefix'],[national,'SN','national selected SN'],[spaced,'SN','spaced national']])check(match('Visiteur Fictif','Essai Unique',value,country).guest_id===id&&phoneHash(value,secret,country)===phoneHash(phone,secret),'same identity and HMAC: '+label);
 const wrong=phone==='+221770000009'?'+221770000008':'+221770000009';
 check(match(first,last,wrong).status!=='recognized','incorrect phone cannot use a name fallback');
 check(match('Visiteur Fictif','Essai Unique',null).status!=='recognized','missing phone cannot admit');check(match(first,last,null).status!=='recognized','official name alone cannot admit');
 check(match(conflict[2]||conflict[1],'',phone).status==='ambiguous','manifest contradiction with another official identity refuses');
});
await test('private Senegalese number: actual handler, real isolated SQL, fresh Sheets transport and atomic admission',async()=>{
 const missing=structuredClone(source);missing.find(r=>r[0]===id)[4]='';const f=await hybridHttp(missing);
 try{
  const a=await f.confirm('Visiteur Fictif','Essai Unique',national,'SN');check(a.status===200&&f.reads===0,'public RSVP with real-format phone does not read Sheets');const ticket=a.body.ticket;
  check((await f.scan(ticket)).body.status!=='valid','missing official number denies first scan');check((await f.repo.lookupTicket(ticket.qr_token)).checked_in_at===null,'negative check does not consume');
  f.rows.find(r=>r[0]===id)[4]=raw;
  const recovered=await f.post('/api/rsvp/ticket',{qr_token:ticket.qr_token});check(recovered.status===200&&recovered.body.ticket.qr_token===ticket.qr_token,'same QR recovered after official list update');
  const results=await Promise.all([f.scan(ticket),f.scan(ticket)]);check(results.map(r=>r.body.status).sort().join(',')==='used,valid','two simultaneous scans allow exactly one admission');
  const b=await f.confirm('Autre Visiteur','Autre Essai',phone);check(b.status===200&&b.body.ticket.qr_token!==ticket.qr_token,'another RSVP retains its own QR');check((await f.scan(b.body.ticket)).body.status==='used','several tickets cannot consume same official place twice');
  check((await f.pg.query('select count(*)::int n from wedding_ticket_entries where official_guest_id=$1',[id])).rows[0].n===1,'single admission persisted in isolated database');
  check(!JSON.stringify(ticket).includes(phone)&&!JSON.stringify(ticket).includes(national),'phone absent from ticket payload');
 }finally{await f.close();}
});
await test('private Senegalese number: correction takes effect without regenerating ticket',async()=>{
 const incorrect=structuredClone(source);incorrect.find(r=>r[0]===id)[4]=phone==='+221770000009'?'+221770000008':'+221770000009';const f=await hybridHttp(incorrect);
 try{
  const response=await f.confirm('Essai','Correction',phone),ticket=response.body.ticket;check(response.status===200,'confirmation generated independently from list');
  check((await f.scan(ticket)).body.status!=='valid'&&(await f.repo.lookupTicket(ticket.qr_token)).checked_in_at===null,'incorrect official phone refuses without consumption');
  f.rows.find(r=>r[0]===id)[4]=raw;check((await f.scan(ticket)).body.status==='valid','correction authorizes same existing QR');check((await f.scan(ticket)).body.status==='used','next admission refused after correction');
 }finally{await f.close();}
});
if(failed)throw Error('Private regression failed; no success report written.');
const summary={checked_at:new Date().toISOString(),guest_id:id,country:'SN',source_records:128,special_cases:source.slice(1).filter(r=>r[5]!=='name').length,phone_present:present.length,checks:checks.map(name=>({name,passed:true})),isolation:'Local PGlite and localhost HTTP; Google Sheets transport simulated from read-only private export; no hosted writes or notifications',phone_values_redacted:true};
await fs.writeFile(new URL('../.qa-artifacts/private-phone-results.json',import.meta.url),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({private_phone_tests:'passed',guest_id:id,checks:checks.length,phone_values_redacted:true}));
