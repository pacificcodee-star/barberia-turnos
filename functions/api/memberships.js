import { verifyToken } from '../session.js';
import { listPackages, savePackage, listMemberships, createMembership, assignMembership, deleteMembership } from '../memberships-store.js';
import { readConfig } from '../config-store.js';
import { readUsers } from '../auth-store.js';
import { readHistory } from '../turn-history.js';
import { sendMembershipCard } from '../membership-card-send.js';

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
async function sessionOf(request,env,body) {
 const h=String(request.headers.get('Authorization')||'');
 const token=/^Bearer\s+/i.test(h)?h.replace(/^Bearer\s+/i,'').trim():String(body.token||'');
 return token?verifyToken(token,env):null;
}
async function allowed(env, session) {
 if(!session) return false;
 if(session.role==='negocio') return true;
 if(session.role!=='barbero'||!session.barberId) return false;
 const [config,users]=await Promise.all([readConfig(env),readUsers(env)]);
 const barber=(config.barbers||[]).find(b=>b.id===session.barberId);
 const user=users.find(u=>u.id===session.userId||(u.role==='barbero'&&u.barberId===session.barberId));
 return !!(barber&&barber.membershipsEnabled===true)||!!(user&&Array.isArray(user.modules)&&user.modules.includes('membresia'));
}
function deny() { return json({error:'Solo el negocio o un barbero con el módulo habilitado puede administrar membresías.'},403); }
export async function onRequestGet({request,env}) {
 const session=await sessionOf(request,env,{});
 if(!await allowed(env,session)) return deny();
 const [packages,memberships,history]=await Promise.all([listPackages(env),listMemberships(env),readHistory(env)]);
 const scope=session.role==='barbero'?session.barberId:'';
 const turns=history.filter(t=>t&&(!scope||t.barberId===scope))
  .map(t=>({code:t.code||t.id||'',client:t.client||'',phone:String(t.phone||''),service:t.service||'',
   barberId:t.barberId||'',barberName:t.barberName||'',status:t.status||'',price:Number(t.price)||0,
   day:t.day||'',updatedAt:t.updatedAt||t.createdAt||''}))
  .sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
 return json({packages,memberships,turns},200);
}
export async function onRequestPost({request,env}) {
 const body=await request.json().catch(()=>({}));
 const session=await sessionOf(request,env,body);
 if(!await allowed(env,session)) return deny();
 try {
  if(body.action==='package-save') {
   if(session.role!=='negocio') return json({error:'Solo el negocio puede crear paquetes.'},403);
   return json({package:await savePackage(env,body.package||{})});
  }
  if(body.action==='membership-create'||body.action==='membership-assign') {
   if(body.action==='membership-assign') {
    const membership=await assignMembership(env,body);
    const config=await readConfig(env);
    const barberMeta=(config.barbers||[]).find(b=>b.id===session.barberId)||{};
    let sent={ok:false};
    try { sent=await sendMembershipCard(env,membership,barberMeta,'assign'); }
    catch(error) { console.error('MEMBERSHIP_CARD_SEND_FAILED',membership.id,error); }
    return json({membership,cardUrl:sent.cardUrl,whatsappSent:!!sent.ok});
   }
   return json({membership:await createMembership(env,body)});
  }
  if(body.action==='membership-delete') {
   if(session.role!=='negocio') return json({error:'Solo el negocio puede eliminar membresías.'},403);
   return json({success:true,deleted:await deleteMembership(env,body.id)});
  }
  if(body.action==='package-toggle') {
   if(session.role!=='negocio') return json({error:'Solo el negocio puede activar o desactivar paquetes.'},403);
   const list=await listPackages(env), item=list.find(p=>p.id===String(body.id||''));
   if(!item) return json({error:'Paquete no encontrado.'},404);
   item.active=body.active===true; await env.TURNOS_KV.put('service_packages_v1',JSON.stringify(list)); return json({package:item});
  }
  return json({error:'Acción no válida.'},400);
 } catch(error) { return json({error:error.message||'No se pudo guardar.'},400); }
}
