import fs from 'node:fs/promises';import path from 'node:path';import {projectRoot} from './lib/environment.mjs';import {parseSnapshotText,cleanupPlan,legacyPlan,digest} from './lib/guest-maintenance.mjs';
const args=process.argv.slice(2),mode=args.shift(),value=key=>{const at=args.indexOf(key);return at<0?null:args[at+1];};
if(!['cleanup','legacy-map'].includes(mode)||!value('--snapshot'))throw Error('Usage: node scripts/prepare-guest-maintenance.mjs cleanup|legacy-map --snapshot PRIVATE.json --ids IDS.json | --roster ROSTER.json [--overrides MAP.json]');
const read=async p=>JSON.parse(await fs.readFile(p,'utf8')),snapshot=parseSnapshotText(await fs.readFile(value('--snapshot'),'utf8'));
const plan=mode==='cleanup'?cleanupPlan(snapshot,await read(value('--ids'))):legacyPlan(snapshot,await read(value('--roster')),value('--overrides')?await read(value('--overrides')):{});
const dir=path.join(projectRoot,'.qa-artifacts','private','hybrid-maintenance-'+Date.now());await fs.mkdir(dir,{recursive:true});
const backup=JSON.stringify(mode==='cleanup'?plan.backup:snapshot,null,2);await fs.writeFile(path.join(dir,'backup.json'),backup,{mode:0o600,flag:'wx'});if(digest(await fs.readFile(path.join(dir,'backup.json')))!==digest(backup))throw Error('Backup readback failed.');
await fs.writeFile(path.join(dir,mode+'.sql'),plan.sql,{mode:0o600,flag:'wx'});await fs.writeFile(path.join(dir,'preview.json'),JSON.stringify({mode,counts:plan.counts??{legacy_bindings:plan.count},backup_sha256:digest(backup),requires_explicit_approval:true,executed:false},null,2));
console.log(JSON.stringify({mode,counts:plan.counts??{legacy_bindings:plan.count},private_directory:dir,executed:false,requires_explicit_approval:true}));
