import {randomUUID,timingSafeEqual} from 'node:crypto';
import {RELEASE} from './release.mjs';
import {ApiError,checkOrigin,readJson,requireMethod,routeFromRequest,sendError,sendJson} from './http.mjs';
import {albumPatch,bool,clientRef,messageInput,offset,rejectUnknown,rsvpInput,string,uploadInput,uuid} from './validation.mjs';
import {getSupabase,requireStaff,serverConfig,bearerToken} from './supabase.mjs';
import {Repository} from './repository.mjs';
import {PhotoStorage} from './storage.mjs';
import {OfficialList} from './official-list.mjs';
import {oidcRequestDiagnostic} from './google-oidc.mjs';
import {checkOwnerProbeGrant} from './owner-probe-grant.mjs';
import {googleSheetsReadiness,GOOGLE_SHEETS_READINESS_HEADERS} from './google-sheets-readiness.mjs';
import {isLegacyTicket,isTicketReference,isPreview,scanChallenge,requireScanProof,sendTicketPage,ticketResult} from './ticket-page.mjs';
import {hashRef} from './repository.mjs';
// Dakar is UTC+00:00. This server clock never comes from the request or browser.
export const ENTRY_OPENS_AT=Date.parse('2026-12-18T16:00:00Z');
const officialList=new OfficialList();
const ok={ok:true};
export function createHandler(dependencies){
  return async function handler(req,res){
    let requestRoute;
    try{
      const {route,query}=routeFromRequest(req);requestRoute=route;
      if(route==='/api/health'){requireMethod(req,['GET']);sendJson(res,200,{ok:true,backend:'supabase-serverless',release:RELEASE,individual_rsvp:true,qr_links:true});return;}
      const known=['/api/rsvp','/api/rsvp/ticket','/api/tickets/open','/api/tickets/verify','/api/messages','/api/souvenirs','/api/photos','/api/admin/state','/api/admin/oidc-readiness','/api/admin/google-sheets-readiness','/api/admin/messages','/api/admin/albums','/api/admin/settings','/api/admin/uploads/authorize','/api/admin/uploads/cleanup','/api/internal/uploads/cleanup'].includes(route)||/^\/api\/photos\/[^/]+$/.test(route)||/^\/api\/admin\/albums\/[^/]+(?:\/photos)?$/.test(route)||/^\/api\/admin\/(?:photos|messages)\/[^/]+$/.test(route)||/^\/api\/admin\/uploads\/[^/]+\/(?:finalize|cancel)$/.test(route);
      if(!known)throw new ApiError(404,'not_found','Cette adresse n’existe pas.');
      if(route==='/api/admin/google-sheets-readiness')for(const [key,value] of Object.entries(GOOGLE_SHEETS_READINESS_HEADERS))res.setHeader(key,value);
      if(route==='/api/internal/uploads/cleanup'){
        requireMethod(req,['GET']);
        const secret=dependencies?.cronSecret??process.env.CRON_SECRET;
        if(!secret||secret.length<32)throw new ApiError(503,'cron_configuration_required','Le nettoyage planifié attend sa configuration.');
        const expected=Buffer.from('Bearer '+secret),provided=Buffer.from(String(req.headers.authorization??''));
        if(expected.length!==provided.length||!timingSafeEqual(expected,provided))throw new ApiError(401,'authentication_required','Accès non autorisé.');
      }
      // Missing authentication is always 401, even before server configuration is available.
      const ticketJson=route==='/api/tickets/open'&&String(req.headers.accept||'').includes('application/json');
      const protectedTicket=ticketJson||route==='/api/tickets/verify';
      if(route==='/api/tickets/verify')requireMethod(req,['POST']);
      if(route.startsWith('/api/admin/')||protectedTicket)bearerToken(req);
      const deps=dependencies??(()=>{const client=getSupabase();return{repo:new Repository(client),storage:new PhotoStorage(client),authenticate:r=>requireStaff(r,client),rateSecret:serverConfig().key};})();
      const {repo,storage}=deps;
      const phoneSecret=deps.phoneSecret??process.env.GUEST_PHONE_HMAC_KEY??deps.rateSecret;
      if(!['GET','HEAD'].includes(req.method))checkOrigin(req);
      let staff;
      if(route.startsWith('/api/admin/')||protectedTicket)staff=await deps.authenticate(req);
      const rate=async(scope,limit=30,seconds=900)=>repo.rate(req,scope,limit,seconds,deps.rateSecret);
      let result,status=200;
      if(route==='/api/tickets/open'){
        requireMethod(req,['GET']);
        const token=query.get('token');
        if(ticketJson){
          requireMethod(req,['GET']);
          if(isPreview(req)){sendJson(res,403,{error:'Ouvrez le billet dans votre navigateur.',code:'scan_navigation_required'});return;}
          if(!isTicketReference(token)){sendJson(res,200,{invalid:true});return;}
          await rate('ticket-open:'+staff.id,120,60);const challenge=scanChallenge(token,deps.rateSecret);
          res.setHeader('Set-Cookie','aj_ticket_scan='+challenge.nonce+'; Path=/api/tickets; HttpOnly; SameSite=Strict; Max-Age=90'+(req.headers['x-forwarded-proto']==='https'||req.socket?.encrypted?'; Secure':''));
          sendJson(res,200,{proof:challenge.proof,invalid:false});return;
        }
        if(!isTicketReference(token)){sendTicketPage(req,res,{token:'',secret:deps.rateSecret,invalid:true});return;}
        await rate('ticket-open',120,60);
        sendTicketPage(req,res,{token,secret:deps.rateSecret});return;
      }else if(route==='/api/tickets/verify'){
        requireMethod(req,['POST']);
        const entryTime=(deps.entryNow??Date.now)();
        if(!Number.isFinite(entryTime)||entryTime<ENTRY_OPENS_AT)throw new ApiError(403,'ticket_entry_not_open','Le contrôle des billets ouvre le 18 décembre 2026 à 16 h, heure de Dakar. Aucune entrée enregistrée.');
        const body=await readJson(req);rejectUnknown(body,['token','proof','request_id']);const requestId=body.request_id===undefined?randomUUID():uuid(body.request_id,'requête de contrôle');
        if(!isTicketReference(body.token)){result=ticketResult('unknown');}
        else{
          requireScanProof(req,body,deps.rateSecret);
          await Promise.all([rate('ticket-verify',120,60),rate('ticket:'+hashRef(body.token),6,60)]);
          const entryToken=isLegacyTicket(body.token)?await repo.resolveLegacyTicket(body.token):body.token;
          const guest=entryToken?await repo.lookupTicket(entryToken):null;
          if(!guest)result=ticketResult('unknown');
          else if(guest.checked_in_at)result=guest.admission_request_id===requestId?ticketResult('valid',{checked_in_at:guest.checked_in_at,replayed:true,guest_full_name:guest.first_name+' '+guest.last_name}):ticketResult('used',{checked_in_at:guest.checked_in_at,guest_full_name:guest.first_name+' '+guest.last_name});
          else{
            // Keep Sheets requests below its per-account quota. A denied request never admits.
            await repo.rpc('rate',{p_key:hashRef('official-sheet-read-v1'),p_limit:45,p_seconds:60});
            const match=await (deps.officialList??officialList).match(guest,{secret:phoneSecret});
            if(match.status==='absent')result=ticketResult('absent',{guest_full_name:guest.first_name+' '+guest.last_name});
            else if(match.status==='ambiguous')result=ticketResult(match.hybrid?'identity':'error',{reason:match.reason||'ambiguous_name',guest_full_name:guest.first_name+' '+guest.last_name});
            else if(match.status!=='recognized')throw new ApiError(503,'official_list_unavailable','Vérification impossible.');
            else{
              const entry=match.guest_id?await repo.enterOfficial(entryToken,guest.updated_at,guest.identity_version,match.guest_id,requestId,match.expires_at):await repo.enterTicket(entryToken,guest.updated_at,match.name);
              const state=['valid','used','unknown'].includes(entry.status)?entry.status:'error';
              result=ticketResult(state,{...(entry.checked_in_at?{checked_in_at:entry.checked_in_at}:{}),
                ...(entry.replayed?{replayed:true}:{}),...(state==='valid'?{guest_full_name:guest.first_name+' '+guest.last_name}:{})});
            }
          }
        }
      }else if(route==='/api/rsvp/ticket'){
        requireMethod(req,['POST']);const body=await readJson(req);rejectUnknown(body,['client_ref','qr_token','telephone','phone_country','identity_version']);
        if((body.client_ref===undefined)===(body.qr_token===undefined))throw new ApiError(400,'invalid_reference','Indiquez un seul code personnel.');
        if(body.qr_token!==undefined&&!isTicketReference(body.qr_token))throw new ApiError(400,'invalid_reference','Vérifiez votre code personnel de récupération.');
        const ref=body.client_ref===undefined?null:clientRef(body.client_ref);await rate('ticket-restore',40);result=ref?await repo.restoreTicket(ref):await repo.restoreByToken(body.qr_token);
        if(body.telephone!==undefined){if(!Number.isSafeInteger(body.identity_version)||body.identity_version<0||!body.telephone)throw new ApiError(400,'invalid_phone','Indiquez un téléphone valide et récupérez à nouveau le billet.');const update=await repo.setTicketPhone(result.ticket.qr_token,body.telephone,body.identity_version,phoneSecret,body.phone_country??'SN');result={...result,...update};}
        else result=await repo.phoneMetadata(result);
      }else if(route==='/api/rsvp'){
        requireMethod(req,['POST']);const input=rsvpInput(await readJson(req));await rate('rsvp',40);result=await repo.rsvp(input,{phoneSecret});
      }else if(route==='/api/messages'){
        requireMethod(req,['GET','POST']);
        if(req.method==='POST'){const input=messageInput(await readJson(req));await rate('message',12);result=await repo.message(input);status=201;}
        else result=await repo.messages(offset(query.get('offset')));
      }else if(route==='/api/souvenirs'){
        requireMethod(req,['GET']);result=await repo.publicState();
        if(!result.gallery_available)result.albums=[];
        else result.albums=await Promise.all(result.albums.map(async a=>{const {cover_photo,...safe}=a;return{...safe,cover:cover_photo?(await storage.sign([cover_photo]))[0].url:null};}));
      }else if(route==='/api/photos'){
        requireMethod(req,['GET']);const page=await repo.publicPhotos(uuid(query.get('album'),'album'),offset(query.get('offset')));
        const [view,download]=await Promise.all([storage.sign(page.photos),storage.sign(page.photos,{download:true})]);
        result={photos:view.map((p,i)=>({...p,download_url:download[i].url})),has_more:page.has_more};
      }else if(/^\/api\/photos\/[^/]+$/.test(route)){
        requireMethod(req,['GET']);const photo=await repo.publicPhoto(uuid(route.split('/')[3]));
        if(!photo)throw new ApiError(404,'not_found','Cette photographie n’est pas disponible.');
        const signed=await storage.sign([photo],{download:query.get('download')==='1'});
        res.writeHead(302,{'Location':signed[0].url,'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});res.end();return;
      }else if(route==='/api/admin/oidc-readiness'){
        requireMethod(req,['GET']);result=(deps.oidcDiagnostic??oidcRequestDiagnostic)(req);
      }else if(route==='/api/admin/google-sheets-readiness'){
        requireMethod(req,['GET']);
        const ownerGrant=staff.role==='admin'?null:checkOwnerProbeGrant(req,staff,deps.rateSecret??process.env.SUPABASE_SECRET_KEY);
        if(staff.role!=='admin'&&!ownerGrant)throw new ApiError(403,'admin_required','Autorisation propriétaire temporaire ou accès administrateur requis.');
        const diagnostic=await (deps.googleSheetsReadiness??googleSheetsReadiness)(req);
        if(ownerGrant)try{(deps.audit??(event=>console.info(JSON.stringify(event))))({event:'owner_google_probe',audit_id:ownerGrant.audit_id,at:new Date().toISOString(),status:diagnostic.status});}catch{/* Audit failure never reveals credentials. */}
        sendJson(res,diagnostic.status,diagnostic.body,{...GOOGLE_SHEETS_READINESS_HEADERS,...diagnostic.headers});return;
      }else if(route==='/api/admin/state'){
        requireMethod(req,['GET']);result=await repo.adminState();
        if(query.get('photos_only')==='1')result={albums:result.albums};
        result.draft_uploads_ready=typeof repo.draftUploadsReady==='function'?await repo.draftUploadsReady():false;
        result.albums=await Promise.all(result.albums.map(async a=>({...a,photos:await storage.sign(a.photos)})));
      }else if(route==='/api/admin/messages'){
        requireMethod(req,['GET']);result=await repo.adminMessages(offset(query.get('offset')));
      }else if(/^\/api\/admin\/albums\/[^/]+\/photos$/.test(route)){
        requireMethod(req,['GET']);result=await repo.adminPhotos(uuid(route.split('/')[4]),offset(query.get('offset')));result.photos=await storage.sign(result.photos);
      }else if(route==='/api/admin/albums'){
        requireMethod(req,['POST']);const body=await readJson(req);rejectUnknown(body,['title']);await rate('admin:'+staff.id,120,60);
        result=await repo.mutate('album-create',null,{title:string(body.title,120,{required:true,field:'titre'})},staff);status=201;
      }else if(/^\/api\/admin\/albums\/[^/]+$/.test(route)){
        requireMethod(req,['PATCH']);await rate('admin:'+staff.id,120,60);result=await repo.mutate('album',uuid(route.split('/')[4]),albumPatch(await readJson(req)),staff);
      }else if(/^\/api\/admin\/(photos|messages)\/[^/]+$/.test(route)){
        requireMethod(req,['PATCH']);const body=await readJson(req);rejectUnknown(body,['hidden']);const patch={hidden:bool(body.hidden,'visibilité')};await rate('admin:'+staff.id,120,60);
        result=await repo.mutate(route.split('/')[3]==='photos'?'photo':'message',uuid(route.split('/')[4]),patch,staff);
      }else if(route==='/api/admin/settings'){
        requireMethod(req,['PATCH']);const body=await readJson(req);rejectUnknown(body,['galleryPublished']);await rate('admin:'+staff.id,120,60);
        result=await repo.mutate('settings',null,{gallery_published:bool(body.galleryPublished,'publication')},staff);
      }else if(route==='/api/admin/uploads/authorize'){
        requireMethod(req,['POST']);const input=uploadInput(await readJson(req));await rate('upload:'+staff.id,80,900);
        const intent=await repo.reserve(input,staff);
        result=intent.status==='complete'?{id:intent.id,status:'complete',photo_id:intent.photo_id}:{id:intent.id,status:intent.status,...await storage.uploadToken(intent)};
      }else if(/^\/api\/admin\/uploads\/[^/]+\/(finalize|cancel)$/.test(route)){
        requireMethod(req,['POST']);const id=uuid(route.split('/')[4]);await rate('finalize:'+staff.id,160,900);
        const body=await readJson(req);rejectUnknown(body,[]);
        if(route.endsWith('/cancel')){await repo.cancel(id,staff);result=ok;}
        else{
          const claim=await repo.claim(id,staff);
          if(claim.status==='complete')result={ok:true,photo_id:claim.photo_id};
          else{
            try{await storage.verify(claim);}
            catch(error){
              if(error instanceof ApiError&&error.status===415)await repo.cancel(id,staff);
              else await repo.release(id,claim.nonce,staff);
              throw error;
            }
            result=await repo.complete(id,claim.nonce,staff);
          }
        }
      }else if(route==='/api/admin/uploads/cleanup'){
        requireMethod(req,['POST']);rejectUnknown(await readJson(req),[]);await rate('cleanup:'+staff.id,6,60);
        const expired=await repo.cleanup();await storage.remove(expired.map(p=>p.storage_path));await repo.cleaned(expired.map(p=>p.id));result={ok:true,cleaned:expired.length};
      }else if(route==='/api/internal/uploads/cleanup'){
        const expired=await repo.cleanup();await storage.remove(expired.map(p=>p.storage_path));await repo.cleaned(expired.map(p=>p.id));result={ok:true,cleaned:expired.length};
      }else throw new ApiError(404,'not_found','Cette adresse n’existe pas.');
      sendJson(res,status,result);
    }catch(error){
      if(requestRoute==='/api/tickets/open'&&req.method==='GET'&&!String(req.headers.accept||'').includes('application/json')){sendTicketPage(req,res,{token:'',secret:'',failed:true});return;}
      if(requestRoute==='/api/tickets/verify'){
        const known=error instanceof ApiError;
        sendJson(res,known?error.status:500,{...ticketResult('error'),code:known?error.code:'verification_unavailable',
          error:known&&error.code==='ticket_entry_not_open'?error.message:'Vérification impossible. Aucune entrée autorisée.'},known?error.headers:{});return;
      }
      sendError(res,error);
    }
  };
}
export default createHandler();
