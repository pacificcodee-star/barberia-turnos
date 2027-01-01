import { verifyToken } from '../session.js';
import { listPackages, savePackage, listMemberships, createMembership } from '../memberships-store.js';
import { readConfig } from '../config-store.js';

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
async function sessionOf(request,env,body) {
 const h=String(request.headers.get('Authorization')||'');
 const token=/^Bearer\s+/i.test(h)?h.replace(/^Bearer\s+/i,'').trim():String(body.token||'');
 return token?verifyToken(token,env):null;
}
export async function onRequestGet({request,env}) {
 const session=await sessionOf(request,env,{});
 if(!session || session.role!=='negocio') return json({error:'Solo el negocio puede administrar paquetes y membresías.'},403);
 const [packages,memberships]=await Promise.all([listPackages(env),listMemberships(env)]);
 return json({packages,memberships},200);
}
export async function onRequestPost({request,env}) {
 const body=await request.json().catch(()=>({}));
 const session=await sessionOf(request,env,body);
 if(!session || session.role!=='negocio') return json({error:'Solo el negocio puede administrar paquetes y membresías.'},403);
 try {
  if(body.action==='package-save') return json({package:await savePackage(env,body.package||{})});
  if(body.action==='membership-create') return json({membership:await createMembership(env,body)});
  if(body.action==='package-toggle') {
   const list=await listPackages(env), item=list.find(p=>p.id===String(body.id||''));
   if(!item) return json({error:'Paquete no encontrado.'},404);
   item.active=body.active===true; await env.TURNOS_KV.put('service_packages_v1',JSON.stringify(list)); return json({package:item});
  }
  return json({error:'Acción no válida.'},400);
 } catch(error) { return json({error:error.message||'No se pudo guardar.'},400); }
}
