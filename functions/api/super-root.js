import { signSession, verifySession } from '../auth-token.js';

const BUSINESSES_KEY = 'saas_businesses_v1';
const PLANS_KEY = 'saas_plans_v1';
const MODULES_KEY = 'saas_modules_v1';
const SESSION_HOURS = 8;

const MODULES = [
  { id:'dashboard', name:'Inicio', description:'Resumen del negocio', category:'general' },
  { id:'appointments', name:'Agenda y citas', description:'Reservas, calendario y disponibilidad', category:'general' },
  { id:'clients', name:'Clientes', description:'Directorio e historial de clientes', category:'general' },
  { id:'staff', name:'Personal', description:'Trabajadores, roles y horarios', category:'general' },
  { id:'services', name:'Servicios', description:'Catálogo, duración y precios', category:'general' },
  { id:'whatsapp', name:'WhatsApp', description:'Mensajes y automatizaciones', category:'communication' },
  { id:'sales', name:'Ventas y caja', description:'Ventas, ingresos y cierres', category:'business' },
  { id:'inventory', name:'Productos e inventario', description:'Productos y existencias', category:'business' },
  { id:'loyalty', name:'Fidelización', description:'Puntos y recompensas', category:'business' },
  { id:'commissions', name:'Comisiones', description:'Comisiones por trabajador', category:'business' },
  { id:'reports', name:'Reportes avanzados', description:'Indicadores y rendimiento', category:'analytics' },
  { id:'branches', name:'Sucursales', description:'Varias sedes por negocio', category:'enterprise' },
  { id:'whatsapp_multi', name:'WhatsApp por trabajador', description:'Conexiones individuales por trabajador', category:'enterprise' }
];

const DEFAULT_PLANS = [
  { id:'esencial', name:'Esencial', description:'Herramientas esenciales para comenzar', priceMonthly:0, active:true, modules:['dashboard','appointments','clients','staff','services'] },
  { id:'profesional', name:'Profesional', description:'Gestión y comunicación para negocios en crecimiento', priceMonthly:0, active:true, modules:['dashboard','appointments','clients','staff','services','whatsapp','sales','inventory','loyalty','commissions','reports'] },
  { id:'empresarial', name:'Empresarial', description:'Control avanzado y múltiples conexiones', priceMonthly:0, active:true, modules:MODULES.map(m=>m.id) }
];

function json(data, status=200) {
  return new Response(JSON.stringify(data), { status, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'} });
}
function cleanText(value, max=120) { return String(value || '').trim().replace(/[<>]/g,'').slice(0,max); }
function slugify(value) { return cleanText(value,80).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60); }
function hexToBytes(value) {
  const s=String(value||'');
  if (!/^[a-f0-9]+$/i.test(s) || s.length%2) return new Uint8Array();
  return new Uint8Array(s.match(/.{2}/g).map(x=>parseInt(x,16)));
}
function bytesToHex(bytes) { return Array.from(new Uint8Array(bytes)).map(x=>x.toString(16).padStart(2,'0')).join(''); }
async function passwordHash(password, salt, iterations=310000) {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations,hash:'SHA-256'},key,256);
  return bytesToHex(bits);
}
async function safeEqual(a,b) {
  const x=String(a||''), y=String(b||'');
  if(x.length!==y.length) return false;
  let diff=0; for(let i=0;i<x.length;i++) diff|=x.charCodeAt(i)^y.charCodeAt(i);
  return diff===0;
}
async function getJson(kv,key,fallback) {
  const raw=await kv.get(key);
  if(!raw) return fallback;
  try { const value=JSON.parse(raw); return value; } catch { return fallback; }
}
async function seed(kv) {
  let plans=await getJson(kv,PLANS_KEY,null);
  if(!Array.isArray(plans)) { plans=DEFAULT_PLANS; await kv.put(PLANS_KEY,JSON.stringify(plans)); }
  let modules=await getJson(kv,MODULES_KEY,null);
  if(!Array.isArray(modules)) { modules=MODULES; await kv.put(MODULES_KEY,JSON.stringify(modules)); }
  let businesses=await getJson(kv,BUSINESSES_KEY,null);
  if(!Array.isArray(businesses)) { businesses=[]; await kv.put(BUSINESSES_KEY,'[]'); }
  return { businesses, plans, modules };
}
async function authenticate(request,env) {
  const token=String(request.headers.get('authorization')||'').replace(/^Bearer\s+/i,'');
  if(!token || !env.SUPER_ROOT_SECRET) return null;
  try {
    const session=await verifySession(token,env.SUPER_ROOT_SECRET);
    if(!session || session.role!=='super_root' || session.iss!=='turniqo-super-root') return null;
    return session;
  } catch { return null; }
}
async function login(request,env) {
  let body; try { body=await request.json(); } catch { return json({error:'Solicitud inválida.'},400); }
  if(!body || typeof body!=='object') return json({error:'Solicitud inválida.'},400);
  const username=cleanText(body.username,60).toLowerCase();
  const password=String(body.password||'');
  const expectedUser=String(env.SUPER_ROOT_USERNAME||'').trim().toLowerCase();
  const salt=hexToBytes(env.SUPER_ROOT_PASSWORD_SALT);
  const expectedHash=String(env.SUPER_ROOT_PASSWORD_HASH||'').toLowerCase();
  if(!expectedUser || !expectedHash || salt.length<16 || !env.SUPER_ROOT_SECRET) return json({error:'Super Root no está configurado en el servidor. Configura sus variables seguras.'},503);
  const sourceIp=request.headers.get('CF-Connecting-IP') || (request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() || 'unknown';
  const ipDigest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sourceIp));
  const rateKey='saas_super_root_login_'+bytesToHex(ipDigest);
  const rate=await getJson(env.TURNOS_KV,rateKey,{count:0,startedAt:Date.now()});
  if(rate.count>=5 && Date.now()-rate.startedAt<900000) return json({error:'Demasiados intentos. Espera 15 minutos e inténtalo de nuevo.'},429);
  const candidate=await passwordHash(password,salt);
  if(!username || !password || username!==expectedUser || !(await safeEqual(candidate,expectedHash))) {
    const next=rate.count && Date.now()-rate.startedAt<900000 ? {count:rate.count+1,startedAt:rate.startedAt} : {count:1,startedAt:Date.now()};
    await env.TURNOS_KV.put(rateKey,JSON.stringify(next),{expirationTtl:900});
    return json({error:'Credenciales incorrectas.'},401);
  }
  await env.TURNOS_KV.delete(rateKey);
  const now=Date.now(), expiresAt=now+SESSION_HOURS*60*60*1000;
  const token=await signSession({role:'super_root',iss:'turniqo-super-root',username,iat:now,exp:expiresAt},env.SUPER_ROOT_SECRET);
  return json({token,expiresAt,user:{username,role:'super_root'}});
}

export async function onRequestGet({request,env}) {
  const session=await authenticate(request,env);
  if(!session) return json({error:'No autorizado.'},401);
  const {businesses,plans,modules}=await seed(env.TURNOS_KV);
  const active=businesses.filter(b=>b.status==='active').length;
  return json({businesses,plans,modules,stats:{totalBusinesses:businesses.length,activeBusinesses:active,suspendedBusinesses:businesses.length-active,totalUsers:0}});
}

export async function onRequestPost({request,env}) {
  let body; try { body=await request.json(); } catch { return json({error:'Solicitud inválida.'},400); }
  if(!body || typeof body!=='object') return json({error:'Solicitud inválida.'},400);
  if(body.action==='login') return login(request,env);
  const session=await authenticate(request,env);
  if(!session) return json({error:'No autorizado.'},401);
  const {businesses,plans,modules}=await seed(env.TURNOS_KV);
  if(body.action==='create_business') {
    const name=cleanText(body.name,100), ownerName=cleanText(body.ownerName,100);
    const email=cleanText(body.email,140).toLowerCase(), phone=cleanText(body.phone,35);
    const type=cleanText(body.type,40), planId=cleanText(body.planId,40);
    if(!name || !ownerName || !email || !/^\S+@\S+\.\S+$/.test(email) || !['barberia','peluqueria','unas','spa','estetica','maquillaje','belleza-mixto'].includes(type) || !plans.some(p=>p.id===planId && p.active)) return json({error:'Completa los datos obligatorios y selecciona un plan activo.'},400);
    const slug=slugify(name);
    if(businesses.some(b=>b.slug===slug)) return json({error:'Ya existe un negocio con un nombre similar. Cambia el nombre comercial.'},409);
    if(businesses.some(b=>b.email===email)) return json({error:'Ese correo ya está registrado en otro negocio.'},409);
    const plan=plans.find(p=>p.id===planId);
    const now=new Date().toISOString();
    const record={id:crypto.randomUUID(),slug,name,ownerName,email,phone,type,planId,planName:plan.name,status:'active',modulesEnabled:plan.modules.slice(),createdAt:now,updatedAt:now,createdBy:session.username,provisioningStatus:'registry_only'};
    businesses.unshift(record);
    await env.TURNOS_KV.put(BUSINESSES_KEY,JSON.stringify(businesses));
    return json({business:record,message:'Negocio registrado. La creación de su acceso de administrador y la separación de sus datos se habilitarán en la siguiente etapa SaaS.'},201);
  }
  if(body.action==='set_business_status') {
    const id=cleanText(body.id,80), status=body.status==='suspended'?'suspended':body.status==='active'?'active':'';
    if(!id || !status) return json({error:'Acción o estado inválido.'},400);
    const item=businesses.find(b=>b.id===id);
    if(!item) return json({error:'No se encontró el negocio.'},404);
    item.status=status; item.updatedAt=new Date().toISOString();
    await env.TURNOS_KV.put(BUSINESSES_KEY,JSON.stringify(businesses));
    return json({business:item});
  }
  if(body.action==='change_business_plan') {
    const id=cleanText(body.id,80), plan=plans.find(p=>p.id===cleanText(body.planId,40) && p.active);
    const item=businesses.find(b=>b.id===id);
    if(!item || !plan) return json({error:'Negocio o plan no válido.'},400);
    item.planId=plan.id; item.planName=plan.name; item.modulesEnabled=plan.modules.slice(); item.updatedAt=new Date().toISOString();
    await env.TURNOS_KV.put(BUSINESSES_KEY,JSON.stringify(businesses));
    return json({business:item});
  }
  return json({error:'Acción no reconocida.'},400);
}
