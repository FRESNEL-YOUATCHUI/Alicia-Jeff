import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {database,clientFor} from './database.mjs';
import {Repository} from '../serverless/repository.mjs';
import {createHandler,ENTRY_OPENS_AT} from '../serverless/handler.mjs';
import {OfficialList} from '../serverless/official-list.mjs';
import {requireStaff} from '../serverless/supabase.mjs';
import {createRsvpRef} from '../shared/rsvp-reference.mjs';
export async function hybridHttp(initialRows){
 const {pg}=await database({hybrid:true}),client=clientFor(pg),repo=new Repository(client);
 const fixture={rows:structuredClone(initialRows),reads:0,offline:false,secret:'isolated-phone-regression-key-at-least-32'};
 const list=new OfficialList({env:{},authFactory:()=>({getRequestHeaders:async()=>new Headers()}),fetchImpl:async url=>{fixture.lastReadUrl=String(url);fixture.reads++;if(fixture.offline)throw Error('isolated outage');return new Response(JSON.stringify({values:fixture.rows}));}});
 const server=createServer(createHandler({entryNow:()=>ENTRY_OPENS_AT,repo,storage:{},officialList:list,authenticate:req=>requireStaff(req,client),rateSecret:fixture.secret}));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
 const post=async(path,body,headers={})=>{const response=await fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'Sec-Fetch-Site':'same-origin',...headers},body:JSON.stringify(body)});return{status:response.status,body:await response.json()};};
 const confirm=async(first,last,telephone,phone_country='SN',ref)=>{const input={first_name:first,last_name:last};return post('/api/rsvp',{...input,client_ref:ref??await createRsvpRef(input),...(telephone?{telephone,phone_country}:{})});};
 const scan=async(ticket,request_id=randomUUID())=>{const open=await fetch(origin+'/api/tickets/open?token='+ticket.qr_token,{headers:{Accept:'application/json',Authorization:'Bearer valid'}});if(open.status!==200)return{status:open.status};const input=await open.json();return post('/api/tickets/verify',{token:ticket.qr_token,proof:input.proof,request_id},{Authorization:'Bearer valid',Cookie:open.headers.get('set-cookie').split(';')[0]});};
 return Object.assign(fixture,{pg,repo,confirm,scan,post,async close(){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await pg.close();}});
}
