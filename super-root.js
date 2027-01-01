(() => {
  const $ = (s,root=document) => root.querySelector(s);
  const $$ = (s,root=document) => Array.from(root.querySelectorAll(s));
  const state={token:sessionStorage.getItem('turniqo_super_root_token')||'',data:null,page:'overview'};
  const labels={barberia:'Barbería',peluqueria:'Peluquería',unas:'Salón de uñas',spa:'Spa',estetica:'Centro estético',maquillaje:'Estudio de maquillaje','belleza-mixto':'Centro de belleza'};
  const money=n=>Number(n||0).toLocaleString('es-CO',{style:'currency',currency:'COP',maximumFractionDigits:0});
  const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  async function api(method,body) {
    const response=await fetch('/api/super-root',{method,headers:{'Content-Type':'application/json',...(state.token?{Authorization:'Bearer '+state.token}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const data=await response.json().catch(()=>({error:'Respuesta inválida del servidor.'}));
    if(response.status===401){logout();throw new Error('La sesión expiró. Ingresa nuevamente.');}
    if(!response.ok) throw new Error(data.error||'No se pudo completar la operación.');
    return data;
  }
  function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2800);}
  function showLogin(){ $('#login-view').hidden=false;$('#app-view').hidden=true; }
  function showApp(){ $('#login-view').hidden=true;$('#app-view').hidden=false; }
  function logout(){state.token='';sessionStorage.removeItem('turniqo_super_root_token');showLogin();}
  async function loadData(){state.data=await api('GET');render();}
  function setPage(page){state.page=page;$$('.page-view').forEach(x=>x.classList.toggle('active',x.id==='page-'+page));$$('.nav-item').forEach(x=>x.classList.toggle('active',x.dataset.page===page));const names={overview:'Dashboard',businesses:'Negocios',plans:'Planes',modules:'Módulos'};$('#breadcrumb-current').textContent=names[page];$('#top-title').textContent=page==='overview'?'Panel general':names[page];$('#sidebar').classList.remove('open');}
  function businessRows(items){if(!items.length)return '<div class="empty-state">Todavía no hay negocios registrados. Crea el primero para comenzar.</div>';return '<table class="data-table"><thead><tr><th>NEGOCIO</th><th>ACTIVIDAD</th><th>PLAN</th><th>ESTADO</th><th>REGISTRO</th><th>ACCIONES</th></tr></thead><tbody>'+items.map(b=>'<tr><td><span class="biz-name">'+escapeHtml(b.name)+'</span><span class="biz-sub">'+escapeHtml(b.ownerName)+' · '+escapeHtml(b.email)+'</span></td><td>'+escapeHtml(labels[b.type]||b.type)+'</td><td>'+escapeHtml(b.planName)+'</td><td><span class="pill '+(b.status==='active'?'active':'suspended')+'">'+(b.status==='active'?'Activo':'Suspendido')+'</span></td><td>'+new Date(b.createdAt).toLocaleDateString('es-CO')+'</td><td><button class="text-action" data-status="'+b.id+'" data-next="'+(b.status==='active'?'suspended':'active')+'">'+(b.status==='active'?'Suspender':'Reactivar')+'</button></td></tr>').join('')+'</tbody></table>';}
  function render(){
    const d=state.data;if(!d)return;
    $('#stat-total').textContent=d.stats.totalBusinesses;$('#stat-active').textContent=d.stats.activeBusinesses;$('#stat-suspended').textContent=d.stats.suspendedBusinesses;$('#stat-plans').textContent=d.plans.length;
    $('#recent-businesses').innerHTML=businessRows(d.businesses.slice(0,5));
    $('#business-table').innerHTML=businessRows(filterBusinesses());
    $('#overview-plans').innerHTML=d.plans.map(p=>'<div class="plan-mini"><strong>'+escapeHtml(p.name)+'</strong><p>'+escapeHtml(p.description)+'</p><span>'+p.modules.length+' módulos incluidos</span></div>').join('');
    $('#plans-grid').innerHTML=d.plans.map(p=>'<article class="plan-card"><span class="plan-label">'+(p.active?'PLAN DISPONIBLE':'PLAN INACTIVO')+'</span><h3>'+escapeHtml(p.name)+'</h3><p>'+escapeHtml(p.description)+'</p><div class="plan-price">'+(p.priceMonthly?money(p.priceMonthly)+'/mes':'Precio por definir')+'</div><ul>'+p.modules.map(id=>'<li>'+escapeHtml((d.modules.find(m=>m.id===id)||{name:id}).name)+'</li>').join('')+'</ul></article>').join('');
    $('#modules-grid').innerHTML=d.modules.map(m=>'<article class="module-card"><div class="module-category">'+escapeHtml(m.category)+'</div><strong>'+escapeHtml(m.name)+'</strong><p>'+escapeHtml(m.description)+'</p></article>').join('');
    $('#create-plan').innerHTML=d.plans.filter(p=>p.active).map(p=>'<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+'</option>').join('');
  }
  function filterBusinesses(){const q=($('#business-search')?.value||'').toLowerCase(),status=$('#business-filter')?.value||'all';return (state.data?.businesses||[]).filter(b=>(status==='all'||b.status===status)&&[b.name,b.ownerName,b.email].join(' ').toLowerCase().includes(q));}
  function openModal(){$('#business-error').textContent='';$('#business-form').reset();render();$('#business-modal').hidden=false;document.body.style.overflow='hidden';}
  function closeModal(){$('#business-modal').hidden=true;document.body.style.overflow='';}
  $('#login-form').addEventListener('submit',async e=>{e.preventDefault();$('#login-error').textContent='';const button=e.submitter;button.disabled=true;try{const r=await api('POST',{action:'login',username:$('#login-username').value,password:$('#login-password').value});state.token=r.token;sessionStorage.setItem('turniqo_super_root_token',r.token);showApp();await loadData();}catch(err){$('#login-error').textContent=err.message;}finally{button.disabled=false;}});
  $$('[data-page]').forEach(b=>b.addEventListener('click',()=>setPage(b.dataset.page)));
  $$('[data-open-create]').forEach(b=>b.addEventListener('click',openModal));
  $$('[data-go-businesses]').forEach(b=>b.addEventListener('click',()=>setPage('businesses')));
  $('#modal-close').addEventListener('click',closeModal);$('#modal-cancel').addEventListener('click',closeModal);
  $('#business-modal').addEventListener('click',e=>{if(e.target.id==='business-modal')closeModal();});
  $('#business-form').addEventListener('submit',async e=>{e.preventDefault();const btn=$('#save-business');btn.disabled=true;$('#business-error').textContent='';const f=new FormData(e.currentTarget);const body=Object.fromEntries(f.entries());try{const r=await api('POST',{action:'create_business',...body});closeModal();await loadData();setPage('businesses');toast(r.message||'Negocio registrado correctamente.');}catch(err){$('#business-error').textContent=err.message;}finally{btn.disabled=false;}});
  $('#business-search').addEventListener('input',()=>$('#business-table').innerHTML=businessRows(filterBusinesses()));
  $('#business-filter').addEventListener('change',()=>$('#business-table').innerHTML=businessRows(filterBusinesses()));
  document.addEventListener('click',async e=>{const b=e.target.closest('[data-status]');if(!b)return;const next=b.dataset.next; if(!confirm(next==='suspended'?'¿Suspender este negocio?':'¿Reactivar este negocio?'))return;try{await api('POST',{action:'set_business_status',id:b.dataset.status,status:next});await loadData();toast(next==='active'?'Negocio reactivado.':'Negocio suspendido.');}catch(err){toast(err.message);}});
  $('#logout-btn').addEventListener('click',logout);$('#menu-toggle').addEventListener('click',()=>$('#sidebar').classList.toggle('open'));
  async function start(){if(!state.token){showLogin();return;}try{showApp();await loadData();}catch{logout();}}
  start();
})();