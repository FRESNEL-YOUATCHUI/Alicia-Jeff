import test from 'node:test';import assert from 'node:assert/strict';
import {compileRoster,recognizeGuest,ROSTER_COLUMNS,requiredWords} from '../serverless/roster.mjs';
import {normalizePhone,phoneHash} from '../serverless/phone.mjs';
const secret='isolated-only-hmac-secret-for-tests';
const row=(id,name,mode='name',phone='',alias='',confirmed='',authorized=true)=>[id,name,confirmed,alias,phone,mode,authorized];
const list=rows=>compileRoster([ROSTER_COLUMNS,...rows],{secret});
const find=(rows,name,phone='')=>{const words=name.split(' ');return recognizeGuest(list(rows),{first_name:words.shift(),last_name:words.join(' '),phone_hash:phoneHash(phone,secret)});};
test('whole distinct words, normalization, mandatory Abou variants and guest-scoped aliases',()=>{
 const rows=[row('AJ-002','Abou Bakr Diallo','name','','Bakr=Bak')];
 for(const name of ['Abou Bakr Diallo','Diallo Abou Bakr','Abou Bakr','Bakr Abou','Abou Diallo','Diallo Abou','Bakr Diallo','Diallo Bakr','ABOU DIALLO','Abou Bakr Mamadou Diallo','Abou Bak','Bak Abou','Bak Diallo','Diallo Bak'])assert.equal(find(rows,name).status,'recognized',name);
 for(const name of ['Abou','Diallo','Bak','Mamadou Diallo','Abou Ndiaye','Abou Abou','Bakr Bak','Aboubakr Diallophone'])assert.notEqual(find(rows,name).status,'recognized',name);
 assert.notEqual(find([row('AJ-003','Autre Bakr Diallo')],'Bak Diallo').status,'recognized');
 for(const [official,input]of [['Aïcha Conaté','AICHA CONATE'],['Babacar Guèye','GUEYE Babacar'],['Amar Diallo','Diallo Amar'],['Jean-Pierre D’Angelo','Angelo Jean Pierre D']])assert.equal(find([row('AJ-001',official)],input).status,'recognized');
 for(const input of ['Alpha Beta Gamma','Delta Gamma Alpha'])assert.equal(find([row('AJ-001','Alpha Beta Gamma Delta')],input).status,'recognized');
 assert.notEqual(find([row('AJ-001','Jean D’Angelo')],'Jean D’Autre').status,'recognized');assert.ok(requiredWords(10)>=8);assert.notEqual(find([row('AJ-001','Un Deux Trois Quatre Cinq Six Sept Huit Neuf Dix')],'Un Deux Trois').status,'recognized');
});
test('single names, aliases and civilities never manufacture certainty or mix aliases',()=>{
 assert.equal(find([row('AJ-001','Abilou')],'Mamadou Abilou').status,'recognized');assert.equal(find([row('AJ-001','Abilou')],'Abiloune Nom').status,'absent');
 assert.equal(find([row('AJ-050','Ibrahima Faye (Beuz)','name','','Beuz;Beuz Faye')],'Ibrahima Faye').status,'recognized');assert.notEqual(find([row('AJ-050','Ibrahima Faye (Beuz)','name','','Beuz')],'Beuz').status,'recognized');
 assert.notEqual(find([row('AJ-001','Alpha Beta Gamma','name','','Delta Epsilon;Zeta Eta')],'Delta Zeta').status,'recognized');
 assert.equal(find([row('AJ-067','M. Diop')],'Monsieur Diop').guest_id,'AJ-067');assert.notEqual(find([row('AJ-067','Mari de Yolande','phone')],'Yolande Nom').status,'recognized');
});
test('phone normalization is exact E164, supports international numbers, and rejects invalid/prose',()=>{
 for(const p of ['77 000 00 04','770000004','+221770000004','00221770000004','+221 77 000 00 04'])assert.equal(normalizePhone(p),'+221770000004');
 assert.equal(normalizePhone('+33 6 12 34 56 78'),'+33612345678');assert.equal(normalizePhone('0033612345678'),'+33612345678');assert.equal(normalizePhone(''),null);
 for(const p of ['abc','7700','221770000004 extra','+221770000004 ext 2','12345678901234567890'])assert.throws(()=>normalizePhone(p));
 assert.notEqual(phoneHash('+221770000004',secret),phoneHash('+221770000005',secret));assert.notEqual(phoneHash('+221770000004',secret),phoneHash('+221770000004',secret+'different'));
});
test('two Astou are distinguished by exact phones, never by a free name-only fallback',()=>{
 const rows=[row('AJ-015','Astou','name_phone','+221770000004'),row('AJ-016','Astou','name_phone','+221770000005'),row('AJ-017','Astou Diop')];
 assert.equal(find(rows,'Astou Ndiaye','770000004').guest_id,'AJ-015');assert.equal(find(rows,'Astou Fall','770000005').guest_id,'AJ-016');
 for(const [n,p]of [['Astou Ndiaye',''],['Astou Ndiaye','770000006']])assert.equal(find(rows,n,p).status,'ambiguous');
 assert.equal(find(rows,'Autre Personne','770000004').guest_id,'AJ-015');assert.equal(find(rows,'Astou Fall','770000004').guest_id,'AJ-015');assert.equal(find(rows,'Astou Diop').guest_id,'AJ-017');assert.equal(find(rows,'Astou Diop','770000004').status,'ambiguous');
});
test('phone-only designations, shared phones, missing official numbers, and identity contradictions fail safely',()=>{
 for(const designation of ['Mari de Yolande','Madame X','Monsieur X','Mme Barboza'])assert.equal(find([row('AJ-076',designation,'phone','770000004')],'Jean Pierre Kamga','+221770000004').guest_id,'AJ-076');
 assert.equal(find([row('AJ-076','Mari de Yolande','phone','')],'Véritable Identité','770000004').status,'ambiguous');
 assert.equal(find([row('AJ-001','Madame X','phone','770000004'),row('AJ-002','Monsieur X','phone','770000004')],'Vrai Nom','770000004').status,'ambiguous');
 assert.equal(find([row('AJ-001','Jean Kamga'),row('AJ-002','Madame X','phone','770000004')],'Jean Kamga','770000004').status,'ambiguous');
 assert.equal(find([row('AJ-001','Jean Kamga','name_phone','770000004')],'Autre Nom','770000004').guest_id,'AJ-001');
});
test('duplicate IDs, modes, authorization, phones and malformed structures are rejected',()=>{
 for(const rows of [[row('AJ-001','Un Nom'),row('AJ-001','Autre Nom')],[row('AJ-001','Un Nom','invalid')],[row('AJ-001','Un Nom','name','invalid')],[row('AJ-001','Un Nom','name','','','', '')]])assert.throws(()=>list(rows));
 assert.equal(find([row('AJ-001','Un Nom','name','','','',false)],'Un Nom').status,'absent');
 assert.equal(find([row('AJ-001','Un Nom'),row('AJ-002','Un Nom')],'Un Nom').status,'ambiguous');
});

test('NAME_PHONE phone priority accepts a different name, and shared phones require one reliable name',()=>{
 const one=[row('AJ-015','Astou','name_phone','770000004')];
 for(const name of ['Astou','Astou Ndiaye','Astou Fall','Fatou Ndiaye','Autre Nom Valide'])assert.equal(find(one,name,'770000004').guest_id,'AJ-015');
 assert.notEqual(find(one,'Astou').status,'recognized');assert.notEqual(find(one,'Astou','770000005').status,'recognized');
 const shared=[row('AJ-015','Astou Ndiaye','name_phone','770000004'),row('AJ-016','Fatou Fall','name_phone','770000004')];
 assert.equal(find(shared,'Astou Ndiaye','770000004').guest_id,'AJ-015');assert.equal(find(shared,'Fatou Fall','770000004').guest_id,'AJ-016');
 assert.equal(find(shared,'Nom Inconnu','770000004').status,'ambiguous');assert.equal(find(shared,'Astou Ndiaye Fatou Fall','770000004').status,'ambiguous');
 const confirmed=[row('AJ-076','Madame X','phone','770000004','','Jean Kamga'),row('AJ-077','Monsieur X','phone','770000004','','Pierre Keita')];
 assert.equal(find(confirmed,'Jean Kamga','770000004').guest_id,'AJ-076');assert.equal(find(confirmed,'Pierre Keita','770000004').guest_id,'AJ-077');
 assert.equal(find([row('AJ-015','Astou','name_phone','770000004'),row('AJ-020','Fatou Ndiaye')],'Fatou Ndiaye','770000004').status,'ambiguous');
 assert.equal(find([row('AJ-015','Astou','name_phone','770000004','','',false)],'Autre Nom','770000004').status,'absent');
});
test('SN, CM and explicit international normalization share exact HMACs without guessing country',()=>{
 const sn=['+221 77 123 45 67','+221771234567','00221771234567','77 123 45 67','771234567'];
 const cm=['+237 6 99 12 34 56','+237699123456','00237699123456','6 99 12 34 56','699123456'];
 for(const value of sn){assert.equal(normalizePhone(value,'SN'),'+221771234567');assert.equal(phoneHash(value,secret,'SN'),phoneHash(sn[0],secret));}
 for(const value of cm){assert.equal(normalizePhone(value,'CM'),'+237699123456');assert.equal(phoneHash(value,secret,'CM'),phoneHash(cm[0],secret));}
 assert.throws(()=>normalizePhone('699123456','SN'));assert.throws(()=>normalizePhone('771234567','CM'));assert.throws(()=>normalizePhone('699123456','INTL'));assert.throws(()=>normalizePhone('123','CM'));
 assert.equal(normalizePhone('+221771234567','CM'),'+221771234567');assert.equal(normalizePhone('+237699123456','SN'),'+237699123456');
 assert.equal(normalizePhone('0033612345678','INTL'),'+33612345678');assert.equal(normalizePhone('0612345678','FR'),'+33612345678');
 assert.notEqual(phoneHash(sn[0],secret),phoneHash(cm[0],secret));
});


test('numeric Sheets phones remain exact, and homonyms with unique phones are not contradictions',()=>{
 const numeric=[row('AJ-001','Sophie Test','name_phone',237699123456),row('AJ-002','Sophie Test','name_phone',237698123456)];
 assert.equal(find(numeric,'Sophie Test','+237699123456').guest_id,'AJ-001');assert.equal(find(numeric,'Sophie Test','+237698123456').guest_id,'AJ-002');
 for(const phone of [237699123456.5,Number.MAX_SAFE_INTEGER+1,NaN,Infinity,'2.37699123456E11'])assert.throws(()=>list([row('AJ-001','Sophie Test','name_phone',phone)]));
 const contradicted=[row('AJ-001','Astou','name_phone','770000004'),row('AJ-002','Fatou Ndiaye')];assert.equal(find(contradicted,'Fatou Ndiaye','770000004').status,'ambiguous');
});


test('latest rules: missing official phone uses a known name; any supplied official phone is primary',()=>{
 for(const mode of ['name','name_phone','phone']){
  assert.equal(find([row('AJ-210','Camille Dupont',mode)],'Camille Dupont Extra').guest_id,'AJ-210');
  assert.notEqual(find([row('AJ-210','Camille Dupont',mode,'770000004')],'Camille Dupont').status,'recognized');
  assert.equal(find([row('AJ-210','Camille Dupont',mode,'770000004')],'Autre Nom','770000004').guest_id,'AJ-210');
  assert.equal(find([row('AJ-210','Camille Dupont',mode,'770000004')],'Camille Ajoute','770000004').guest_id,'AJ-210');
 }
 const rows=[row('AJ-210','Astou Diop','name_phone'),row('AJ-211','Diop','phone')];
 assert.equal(find(rows,'Astou Diop Ajoute').guest_id,'AJ-210');assert.notEqual(find(rows,'Astou Ajoute').status,'recognized');
 assert.equal(find([...rows,row('AJ-212','Astou Diop','name_phone')],'Astou Diop Ajoute').status,'ambiguous');
 assert.equal(find([row('AJ-210','Alpha Beta Gamma','phone')],'Gamma Alpha Ajoute').guest_id,'AJ-210');assert.notEqual(find([row('AJ-210','Alpha Beta Gamma','phone')],'Alpha Ajoute').status,'recognized');
 const shared=[row('AJ-210','Alpha Beta Gamma','name','770000004'),row('AJ-211','Autre Nom','name','770000004')];assert.equal(find(shared,'Alpha Ajoute','770000004').status,'ambiguous');assert.equal(find(shared,'Alpha Gamma','770000004').guest_id,'AJ-210');
});
