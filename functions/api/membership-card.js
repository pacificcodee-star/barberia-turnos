import { listMemberships } from '../memberships-store.js';
const esc=v=>String(v||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
export async function onRequestGet({request,env}) {
 const id=new URL(request.url).searchParams.get('id')||'';
 if(!id) return new Response('Not found',{status:404});
 const item=(await listMemberships(env)).find(x=>x.id===id);
 if(!item) return new Response('Not found',{status:404});
 const total=Math.max(1,Number(item.total)||1), used=Math.max(0,Number(item.used)||0);
 const slots=Array.from({length:Math.min(total,20)},(_,i)=>'<circle cx="'+(72+i*42)+'" cy="260" r="13" fill="'+(i<used?'#d8b76b':'none')+'" stroke="#d8b76b" stroke-width="2"/>'+(i<used?'<path d="M'+(66+i*42)+' 260l4 4 8-9" fill="none" stroke="#171717" stroke-width="2"/>':'')).join('');
 const svg='<svg xmlns="http://www.w3.org/2000/svg" width="920" height="520" viewBox="0 0 920 520"><rect width="920" height="520" rx="34" fill="#171717"/><rect x="18" y="18" width="884" height="484" rx="24" fill="none" stroke="#d8b76b" stroke-width="2"/><text x="460" y="90" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="32" font-weight="bold">'+esc(env.BUSINESS_NAME||'TURNIQO')+'</text><text x="460" y="150" fill="#fff" text-anchor="middle" font-family="Arial" font-size="38" font-weight="bold">'+esc(item.packageName)+'</text><text x="460" y="205" fill="#e9e3d7" text-anchor="middle" font-family="Arial" font-size="24">'+esc(item.firstName+' '+item.lastName)+'</text>'+slots+'<text x="460" y="340" fill="#d8b76b" text-anchor="middle" font-family="Arial" font-size="42" font-weight="bold">'+(Number(item.remaining)||0)+' SERVICIOS DISPONIBLES</text><text x="460" y="395" fill="#fff" text-anchor="middle" font-family="Arial" font-size="20">'+used+' utilizados · '+total+' comprados</text><text x="460" y="445" fill="#bdb6a9" text-anchor="middle" font-family="Arial" font-size="18">SIN FECHA DE VENCIMIENTO</text></svg>';
 return new Response(svg,{status:200,headers:{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'no-store'}});
}
