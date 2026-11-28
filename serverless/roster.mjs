import {phoneHash} from './phone.mjs';
import {ApiError} from './http.mjs';
export const ROSTER_COLUMNS=['guest_id','official_name','confirmed_name','aliases','telephone','verification_mode','authorized'];
const unavailable=()=>new ApiError(503,'official_list_unavailable','La liste officielle est indisponible. Aucune entrée autorisée.');
export const normalizeName=value=>String(value).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
const titles=new Set(['m','mr','mme','mlle','monsieur','madame','mademoiselle']);
export const nameWords=value=>[...new Set(normalizeName(value).split(' ').filter(x=>x&&!titles.has(x)))];
export const requiredWords=n=>n<=2?n:n===3?2:Math.max(3,Math.ceil(n*.75));
const designation=value=>/^(?:mari|femme|epoux|epouse|conjoint|conjointe|compagnon|compagne) (?:de|d)\b/.test(normalizeName(value));
const identity=value=>nameWords(value.replace(/\([^)]*\)/g,' '));
function aliasesFor(value){
 const variants=[],mappings=new Map();
 for(const part of value.split(';').map(v=>v.trim()).filter(Boolean)){
  if(part.includes('=')){const p=part.split('=');if(p.length!==2)throw unavailable();const a=nameWords(p[0]),b=nameWords(p[1]);if(a.length!==1||b.length!==1||a[0]===b[0])throw unavailable();if(!mappings.has(a[0]))mappings.set(a[0],new Set());mappings.get(a[0]).add(b[0]);}
  else variants.push(identity(part));
 }
 return {variants,mappings};
}
function countMatches(known,input,mappings){
 const used=new Map();let count=0;
 function assign(word,visited){for(const choice of [word,...(mappings.get(word)||[])]){if(!input.has(choice)||visited.has(choice))continue;visited.add(choice);if(!used.has(choice)||assign(used.get(choice),visited)){used.set(choice,word);return true;}}return false;}
 for(const word of known)if(word.length>1&&assign(word,new Set()))count++;return count;
}
function score(entry,input){
 let sufficient=false,partial=false,strength=0;
 for(const words of entry.variants){const count=countMatches(words,input,entry.mappings);if(count>0)partial=true;if(words.length>=entry.threshold&&count>=Math.max(entry.threshold,requiredWords(words.length))){sufficient=true;strength=Math.max(strength,count);}}
 return {sufficient,partial,strength};
}
export function compileRoster(rows,{secret}={}){
 if(!Array.isArray(rows)||rows.length<2||rows.length>10001||JSON.stringify(rows[0])!==JSON.stringify(ROSTER_COLUMNS))throw unavailable();
 const entries=[],ids=new Set();
 for(const raw of rows.slice(1)){
  if(!Array.isArray(raw)||raw.length>7)throw unavailable();
  const cells=Array.from({length:7},(_,i)=>raw[i]===undefined||raw[i]===null?'':raw[i]);if(cells.every(v=>v===''))continue;
  // Sheets can store a phone as an exact numeric cell. Only safe integers in
  // the telephone column are accepted; never round a formatted display value.
  if(typeof cells[4]==='number'){if(!Number.isSafeInteger(cells[4])||cells[4]<=0)throw unavailable();cells[4]=(String(cells[4]).length>9?'+':'')+String(cells[4]);}
  if(cells.some(v=>!['string','boolean'].includes(typeof v)||String(v).length>2000||/[\p{Cc}\p{Cf}]/u.test(String(v))))throw unavailable();
  if(cells.slice(0,6).some(v=>typeof v!=='string'))throw unavailable();
  const [id,official,confirmed,aliases,telephone,mode,authorization]=cells.map(v=>typeof v==='string'?v.trim():v);
  if(!/^AJ-[0-9]{3,6}$/.test(id)||ids.has(id)||typeof official!=='string'||!official||!['name','name_phone','phone'].includes(mode))throw unavailable();ids.add(id);
  const auth=String(authorization).toLowerCase();if(!['true','false','vrai','faux'].includes(auth))throw unavailable();
  const isDesignation=designation(official)||(mode==='phone'&&/^marie (?:de|d)\b/.test(normalizeName(official)));
  const base=identity(confirmed||official),alias=aliasesFor(aliases);if(base.length===0&&mode!=='phone')throw unavailable();
  let phone=null;if(telephone){try{phone=phoneHash(telephone,secret);}catch{throw unavailable();}}
  const variants=[base];if(confirmed&&identity(official).length&&!designation(official))variants.push(identity(official));variants.push(...alias.variants);
  // The official phone cell decides whether phone matching is required.
  // Old mode labels remain readable after names are completed in Sheets.
  const effectiveMode=phone?(mode==='phone'?'phone':'name_phone'):(isDesignation&&!confirmed?'phone':'name');
  entries.push({id,official,mode:effectiveMode,authorized:['true','vrai'].includes(auth),phone,variants,mappings:alias.mappings,threshold:requiredWords(base.length),designation:isDesignation&&!confirmed,legacy_names:[official,confirmed].filter(Boolean)});
 }
 if(!entries.length)throw unavailable();return entries;
}
export function recognizeGuest(entries,guest){
 const input=new Set(nameWords(guest.first_name+' '+guest.last_name)),hash=guest.phone_hash||null;
 const evaluated=entries.map(entry=>({entry,...score(entry,input),phone:!!hash&&entry.phone===hash}));
 const ambiguous=reason=>({status:'ambiguous',reason});
 const recognized=hit=>hit.entry.authorized?{status:'recognized',guest_id:hit.entry.id,official_name:hit.entry.official,name:hit.entry.id}:{status:'absent',reason:'not_authorized'};
 // A distinct two-word identity, or an exact single-word identity, is a clear
 // contradictory name. A loose shared first name is only complementary evidence.
 const clearName=x=>!x.entry.designation&&x.partial&&x.sufficient&&(x.strength>=2||input.size===1);
 const phoneCandidates=evaluated.filter(x=>x.phone&&x.entry.mode!=='name');
 if(phoneCandidates.length){
  let hit;
  if(phoneCandidates.length===1)hit=phoneCandidates[0];
  else{
   const byName=phoneCandidates.filter(x=>!x.entry.designation&&x.partial&&x.sufficient);
   if(byName.length!==1)return ambiguous('shared_phone');
   hit=byName[0];
  }
  const group=new Set(phoneCandidates.map(x=>x.entry.id));
  // Exact homonyms are not contradictory identities: a unique exact phone
  // distinguishes them. Different declared identities still fail closed.
  const sameDeclaredName=x=>x.entry.variants.some(a=>hit.entry.variants.some(b=>a.length===b.length&&[...a].sort().join(' ') === [...b].sort().join(' ')));
  if(evaluated.some(x=>!group.has(x.entry.id)&&clearName(x)&&!sameDeclaredName(x)))return ambiguous('identity_conflict');
  return recognized(hit);
 }
 const candidates=evaluated.filter(x=>x.entry.mode==='name'&&!x.entry.designation&&x.sufficient);
 const strongest=Math.max(0,...candidates.map(x=>x.strength));
 // A complete two-word identity outranks a loose single surname elsewhere.
 // Equal full identities still remain ambiguous, even when one was consumed.
 const names=candidates.filter(x=>x.strength===strongest);
 if(names.length>1)return ambiguous('multiple_places');
 if(names.length===1){
  const hit=names[0];if(evaluated.some(x=>x.entry.id!==hit.entry.id&&clearName(x)))return ambiguous('identity_conflict');
  return recognized(hit);
 }
 if(evaluated.some(x=>x.sufficient||x.phone||x.partial||(x.entry.authorized&&x.entry.mode==='phone'&&!x.entry.phone)))return ambiguous('insufficient_identity');
 return {status:'absent'};
}
