import { listMemberships } from '../memberships-store.js';
import { readConfig } from '../config-store.js';

const esc=v=>String(v||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const dateLabel=value=>{
 const date=new Date(value||'');
 if(!Number.isFinite(date.getTime())) return 'Sin consumos registrados';
 return new Intl.DateTimeFormat('es-CO',{timeZone:'America/Bogota',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit',hour12:true}).format(date);
};
export async function onRequestGet({request,env}) {
 const id=new URL(request.url).searchParams.get('id')||'';
 if(!id) return new Response('Not found',{status:404});
 const item=(await listMemberships(env)).find(x=>x.id===id);
 if(!item) return new Response('Not found',{status:404});
 const config=await readConfig(env);
 const total=Math.max(1,Number(item.total)||1), used=Math.max(0,Number(item.used)||0);
 const slots=Array.from({length:Math.min(total,20)},(_,i)=>'<circle cx="'+(72+i*42)+'" cy="270" r="13" fill="'+(i<used?'#d8b76b':'none')+'" stroke="#d8b76b" stroke-width="2"/>'+(i<used?'<path d="M'+(66+i*42)+' 270l4 4 8-9" fill="none" stroke="#171717" stroke-width="2"/>':'')).join('');
 const movements=(Array.isArray(item.movements)?item.movements:[]).slice().sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')));
 const last=movements[0];
 const history=movements.slice(0,2).map((m,i)=>'<text x="460" y="'+(478+i*28)+'" fill="#e9e3d7" text-anchor="middle" font-family="Arial" font-size="17">'+(i+1)+'. '+esc(m.service||'Servicio')+' · '+esc(dateLabel(m.at))+'</text>').join('');
 const logo=String(config.logo||'');
 const logoHref=/^(https?:\/\/|data:image\/)/i.test(logo)?logo:(logo.startsWith('/')?new URL(logo,request.url).href:'');
 const logoSvg=logoHref?'<image href="'+esc(logoHref)+'" x="60" y="45" width="86" height="86" preserveAspectRatio="xMidYMid meet"/>':'';
 const business=esc(config.businessName||'TURNIQO');
 const svg='<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="920" height="570" viewBox="0 0 920 570"><rect width="920" height="570" rx="34" fill="#171717"/><rect x="18" y="18" width="884" height="534" rx="24" fill="none" stroke="#d8b76b" stroke-width="2"/>'+logoSvg+'<text x="460" y="90" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="32" font-weight="bold">'+business+'</text><text x="460" y="155" fill="#fff" text-anchor="middle" font-family="Arial" font-size="38" font-weight="bold">'+esc(item.packageName)+'</text><text x="460" y="210" fill="#e9e3d7" text-anchor="middle" font-family="Arial" font-size="24">'+esc(item.firstName+' '+item.lastName)+'</text>'+slots+'<text x="460" y="345" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="42" font-weight="bold">'+(Number(item.remaining)||0)+' SERVICIOS DISPONIBLES</text><text x="460" y="395" fill="#fff" text-anchor="middle" font-family="Arial" font-size="20">'+used+' utilizados · '+total+' comprados</text><text x="460" y="438" fill="#bdb6a9" text-anchor="middle" font-family="Arial" font-size="17">'+(last?'Último consumo: '+esc(dateLabel(last.at)):'Aún no registra consumos')+'</text>'+history+'<text x="460" y="545" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="18">SIN FECHA DE VENCIMIENTO</text></svg>';
 return new Response(svg,{status:200,headers:{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'no-store'}});
}
