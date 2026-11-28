// Private opt-in checks. No production write, notification or real ticket consumption.
import fs from 'node:fs/promises';
import {compileRoster,recognizeGuest,nameWords} from '../serverless/roster.mjs';
import {phoneHash} from '../serverless/phone.mjs';
import {normalizePhone} from '../shared/phone.mjs';
import {hybridHttp} from '../tests/hybrid-http.mjs';
const base=new URL('../.qa-artifacts/private/roster-20261127/',import.meta.url);
const source=JSON.parse(await fs.readFile(new URL('excel-updated.json',base),'utf8')),before=JSON.parse(await fs.readFile(new URL('sheet-before.json',base),'utf8'));
const checks=[],secret='private-updated-roster-at-least-32-characters';
function check(condition,label){if(!condition)throw Error('Private roster check failed: '+label);checks.push(label);}
check(source.length===137&&new Set(source.slice(1).map(r=>r[0])).size===136,'136 unique IDs');
check(before.slice(1).every(r=>source.some(n=>n[0]===r[0])),'all 128 previous official IDs preserved');
const phones=source.slice(1).filter(r=>r[4]),expectedPhoneIds=['AJ-022','AJ-055','AJ-057','AJ-061','AJ-100','AJ-114','AJ-132'];
check(phones.map(r=>r[0]).join(',')===expectedPhoneIds.join(','),'seven expected phone entries');
check(normalizePhone(before.find(r=>r[0]==='AJ-055')[4])===normalizePhone(source.find(r=>r[0]==='AJ-055')[4]),'previous official phone preserved');
const roster=compileRoster(source,{secret}),blocked=new Set(['AJ-015','AJ-017','AJ-042','AJ-076','AJ-077','AJ-078','AJ-089','AJ-110']);let recognized=0;
const find=(first_name,last_name='',phone=null)=>recognizeGuest(roster,{first_name,last_name,phone_hash:phone?phoneHash(phone,secret):null});
for(const row of source.slice(1)){
 const result=find(row[2]||row[1],'',row[4]);
 if(blocked.has(row[0]))check(result.status!=='recognized','incomplete or ambiguous identity not admitted: '+row[0]);
 else{check(result.guest_id===row[0],'official identity recognized: '+row[0]);recognized++;if(!row[4])check(find(row[2]||row[1],'Ajout').guest_id===row[0],'additional name keeps complete identity: '+row[0]);}
}
for(const row of phones){
 const phone=normalizePhone(row[4]),national=phone.slice(4),words=nameWords(row[2]||row[1]);check(phone.startsWith('+221'),'SN country: '+row[0]);
 for(const format of [phone,'00'+phone.slice(1),national,national.replace(/(\d{2})(\d{3})(\d{2})(\d{2})/,'$1 $2 $3 $4')])check(find('VisiteurQx','RecetteQx',format).guest_id===row[0],'exact phone with unrelated name: '+row[0]);
 check(find(words[0],'AjoutQx',phone).guest_id===row[0],'one matching word plus phone: '+row[0]);check(find(row[1],'',null).status!=='recognized','official phone cannot be bypassed by name: '+row[0]);
 check(find(row[1],'','+33612345678').status!=='recognized','wrong phone never admits: '+row[0]);
}
const threeWordResults=[];for(const row of source.slice(1).filter(r=>!r[4]&&!blocked.has(r[0]))){const words=nameWords((row[2]||row[1]).replace(/\([^)]*\)/g,' '));if(words.length!==3)continue;for(const pair of [[0,1],[0,2],[1,2]]){const result=find(words[pair[0]],words[pair[1]]+' AjoutQx');threeWordResults.push({guest_id:row[0],pair:pair.join(''),status:result.status});check(result.guest_id===row[0]||result.status==='ambiguous','two of three are recognized or explicitly ambiguous: '+row[0]);}check(find(words[0],'AjoutQx').guest_id!==row[0],'one of three is insufficient: '+row[0]);}
check(find('Astou','Diop Ajout').status==='ambiguous','two distinct Astou Diop never chosen arbitrarily');check(find('Astou','Ndoye Ajout').guest_id==='AJ-016','two full words plus extra name are recognized');check(find('Astou','Ajout').status!=='recognized','a sole first name does not replace both required official words');
const f=await hybridHttp(source);try{
 for(const row of phones){const response=await f.confirm('VisiteurQx','RecetteQx',row[4]);check(response.status===200,'public RSVP independent from list: '+row[0]);const ticket=response.body.ticket;
  const open=await f.scan(ticket);check(open.body.status==='valid','server scan admits exact phone: '+row[0]);const again=await f.confirm('AutreVisiteurQx','AutreRecetteQx',row[4]);check(again.status===200,'another personal ticket: '+row[0]);check((await f.scan(again.body.ticket)).body.status==='used','same official place cannot reopen: '+row[0]);
 }
 for(const id of ['AJ-015','AJ-017']){const r=source.find(r=>r[0]===id),parts=nameWords(r[1]);const response=await f.confirm(parts[0],parts.slice(1).join(' '));check(response.status===200,'homonym still receives public ticket: '+id);check((await f.scan(response.body.ticket)).body.status==='identity','homonym scan requires complementary identity: '+id);}
 const row=source.find(r=>r[0]==='AJ-016'),parts=nameWords(row[1]),response=await f.confirm(parts[0],parts.slice(1).join(' ')+' Ajout');check(response.status===200,'known guest without official phone receives ticket');const recovered=await f.post('/api/rsvp/ticket',{qr_token:response.body.ticket.qr_token});check(recovered.body.ticket.qr_token===response.body.ticket.qr_token,'recovery preserves same QR');const outcomes=await Promise.all([f.scan(response.body.ticket),f.scan(response.body.ticket)]);check(outcomes.map(r=>r.body.status).sort().join(',')==='used,valid','concurrent name-only scan admits once');
 const unknown=await f.confirm('AbsentQx','ListeQx');check(unknown.status===200,'unlisted public RSVP still succeeds');check((await f.scan(unknown.body.ticket)).body.status!=='valid','unlisted entry never admitted');
 f.offline=true;const outage=await f.confirm('AutreAbsentQx','ListeQx');check((await f.scan(outage.body.ticket)).body.status==='error','Google failure denies entry');check((await f.repo.lookupTicket(outage.body.ticket.qr_token)).checked_in_at===null,'Google failure does not consume');
}finally{await f.close();}
const result={passed:true,records:136,recognized_identity_count:recognized,blocked_identity_ids:[...blocked],phone_entries:phones.length,phone_values_redacted:true,checks:checks.length,three_word_pairs:threeWordResults,isolation:'Local PGlite + real handlers; copied official source; Google/Auth simulated; no production write'};
await fs.writeFile(new URL('../.qa-artifacts/roster-20261127-results.json',import.meta.url),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify({passed:true,records:136,recognized,blocked_ids:[...blocked],phone_entries:phones.length,checks:checks.length,two_of_three_pairs:threeWordResults.length,two_of_three_ambiguous:threeWordResults.filter(r=>r.status!=='recognized').length,phone_values_redacted:true}));
