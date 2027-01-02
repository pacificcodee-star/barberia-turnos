const PACKAGES_KEY = 'service_packages_v1';
const MEMBERSHIPS_KEY = 'client_memberships_v1';

const clean = (v, max=120) => String(v || '').replace(/\s+/g,' ').trim().slice(0,max);
const id = () => 'pkg_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2,8);
const digits = v => String(v || '').replace(/\D/g,'').slice(-10);
const norm = v => clean(v,60).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();

async function readList(env,key) {
  try { const raw=await env.TURNOS_KV.get(key); const value=raw?JSON.parse(raw):[]; return Array.isArray(value)?value:[]; }
  catch { return []; }
}
async function writeList(env,key,value) { await env.TURNOS_KV.put(key,JSON.stringify(value)); }
async function listPackages(env) { return readList(env,PACKAGES_KEY); }
async function savePackage(env, data) {
  const list=await listPackages(env);
  const item={ id:clean(data.id,60)||id(), name:clean(data.name,80), description:clean(data.description,240),
    services:Array.isArray(data.services)?data.services.map(s=>({service:clean(s.service,80),quantity:Math.max(1,Math.min(1000,Math.floor(Number(s.quantity)||1)))})).filter(s=>s.service):[],
    total:Math.max(1,Math.min(1000,Math.floor(Number(data.total)||0))), price:Math.max(0,Math.floor(Number(data.price)||0)), active:data.active!==false, updatedAt:new Date().toISOString() };
  if(!item.name || !item.total || !item.services.length) throw new Error('Completa nombre, cantidad y servicios del paquete.');
  const at=list.findIndex(p=>p.id===item.id);
  if(at>=0) list[at]=item; else list.unshift(item);
  await writeList(env,PACKAGES_KEY,list);
  return item;
}
async function listMemberships(env) { return readList(env,MEMBERSHIPS_KEY); }
async function createMembership(env,data) {
  const pkg=(await listPackages(env)).find(p=>p.id===clean(data.packageId,60)&&p.active!==false);
  if(!pkg) throw new Error('El paquete no existe o está desactivado.');
  const first=clean(data.firstName,50), last=clean(data.lastName,50), phone=digits(data.phone);
  if(!first||!last||phone.length!==10) throw new Error('Se requiere nombre, apellido y celular colombiano de 10 dígitos.');
  const item={id:'mem_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),packageId:pkg.id,packageName:pkg.name,
    firstName:first,lastName:last,phone, total:pkg.total,remaining:pkg.total,used:0,createdAt:new Date().toISOString(),status:'active',movements:[]};
  const all=await listMemberships(env); all.unshift(item); await writeList(env,MEMBERSHIPS_KEY,all); return item;
}
async function assignMembership(env, data) {
  const service=clean(data.service,80), quantity=Math.max(1,Math.min(1000,Math.floor(Number(data.quantity)||0)));
  const unitPrice=Math.max(0,Math.floor(Number(data.unitPrice)||0));
  const discount=Math.max(0,Math.min(100,Math.floor(Number(data.discount)||0)));
  const subtotal=unitPrice*quantity;
  const price=unitPrice>0?Math.max(0,Math.round(subtotal*(100-discount)/100)):Math.max(0,Math.floor(Number(data.price)||0));
  const first=clean(data.firstName,50), last=clean(data.lastName,50), phone=digits(data.phone);
  if(!service||!quantity) throw new Error('Selecciona el servicio y la cantidad de servicios.');
  if(!first||phone.length!==10) throw new Error('Se requiere el nombre y el celular colombiano de 10 dígitos.');
  const item={id:'mem_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8),packageId:'',
    packageName:clean(data.name,80)||('Membresía '+quantity+' · '+service),firstName:first,lastName:last,phone,
    services:[{service,quantity}],total:quantity,remaining:quantity,used:0,
    unitPrice,subtotal,discount,price,
    createdAt:new Date().toISOString(),status:'active',movements:[]};
  const all=await listMemberships(env); all.unshift(item); await writeList(env,MEMBERSHIPS_KEY,all); return item;
}
function servicesOf(m, packagesById) {
  if(Array.isArray(m.services)&&m.services.length) return m.services;
  return (packagesById.get(m.packageId)||{}).services||[];
}
async function consumeForFinishedTurn(env, turn, barberId, barberEnabled) {
  if(!barberEnabled || !turn || !turn.code) return null;
  const first=clean(turn.firstName,50), last=clean(turn.lastName,50), phone=digits(turn.phone);
  if(!first||!last||phone.length!==10) return null;
  const all=await listMemberships(env);
  const packagesById=new Map((await listPackages(env)).map(p=>[p.id,p]));
  const match=all.find(m=>m.status==='active' && m.remaining>0 && norm(m.firstName)===norm(first) && norm(m.lastName)===norm(last) && digits(m.phone)===phone && servicesOf(m,packagesById).some(s=>norm(s.service)===norm(turn.service)) && !(m.movements||[]).some(x=>x.turnCode===turn.code));
  if(!match) return null;
  const at=new Date().toISOString();
  match.remaining=Math.max(0,Number(match.remaining)-1); match.used=Number(match.used||0)+1;
  match.movements=Array.isArray(match.movements)?match.movements:[];
  match.movements.push({id:'use_'+turn.code,turnCode:turn.code,barberId,service:clean(turn.service,80),at});
  await writeList(env,MEMBERSHIPS_KEY,all);
  return match;
}
async function deleteMembership(env, id) {
  const key = clean(id, 60);
  const all = await listMemberships(env);
  const next = all.filter(m => m.id !== key);
  if (next.length === all.length) throw new Error('Membresía no encontrada.');
  await writeList(env, MEMBERSHIPS_KEY, next);
  return { id: key };
}
export { PACKAGES_KEY, MEMBERSHIPS_KEY, listPackages, savePackage, listMemberships, createMembership, assignMembership, deleteMembership, consumeForFinishedTurn };
