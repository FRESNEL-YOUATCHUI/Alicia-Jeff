import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs/promises';
export const ALBUM='10000000-0000-4000-8000-000000000001',STAFF='20000000-0000-4000-8000-000000000001';
export async function database({hybrid=false}={}){
 const pg=new PGlite();
 await pg.exec(await fs.readFile(new URL('./schema-fixture.sql',import.meta.url),'utf8'));
 const sql=await fs.readFile(new URL('../supabase/migrations/001_serverless.sql',import.meta.url),'utf8');
 await pg.exec(sql);
 const access=await fs.readFile(new URL('../supabase/migrations/002_api_only_access.sql',import.meta.url),'utf8');
 await pg.exec(access);await pg.exec(access);
 await pg.exec(await fs.readFile(new URL('../supabase/migrations/004_ticket_entry.sql',import.meta.url),'utf8'));
 await pg.exec(await fs.readFile(new URL('../supabase/migrations/005_draft_uploads.sql',import.meta.url),'utf8'));
 if(hybrid)await pg.exec(await fs.readFile(new URL('../supabase/migrations/006_hybrid_identity.sql',import.meta.url),'utf8'));
 return {pg,sql};
}
export function clientFor(pg){
 return {
  auth:{getUser:async token=>token==='valid'?{data:{user:{id:STAFF}},error:null}:token==='no-role'?{data:{user:{id:'20000000-0000-4000-8000-000000000002'}},error:null}:{data:{user:null},error:{status:401}}},
  from(table){
   if(!['wedding_staff','wedding_rsvps'].includes(table))throw Error('Unexpected table');
   return {
    select(columns){
     return {
      eq(column,id){
       return {
        async maybeSingle(){
         try{return{data:(await pg.query('select '+(table==='wedding_staff'?'role from public.wedding_staff where user_id':(columns==='ref_hash'?'ref_hash':'ref_hash,first_name,last_name')+' from public.wedding_rsvps where '+(['id','ref_hash'].includes(column)?column:(()=>{throw Error('Unexpected column');})()))+'=$1',[id])).rows[0]??null,error:null};}
         catch(error){return{data:null,error};}
        }
       };
      }
     };
    }
   };
  },
  async rpc(name,args={}){
   if(!/^wedding_api_[a-z_]+$/.test(name))throw Error('Invalid RPC');
   const entries=Object.entries(args);
   try{
    const {rows}=await pg.query('select public.'+name+'('+entries.map(([k],i)=>k+'=> $'+(i+1)).join(',')+') as result',entries.map(([,v])=>v));
    return{data:rows[0].result,error:null};
   }catch(error){return{data:null,error:{code:error.code}};}
  }
 };
}
