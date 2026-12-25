const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const api=async(m,u,b)=>{const r=await fetch(u,{method:m,headers:{'Content-Type':'application/json'},body:b?JSON.stringify(b):undefined});
  const j=await r.json().catch(()=>({}));if(!r.ok)throw Object.assign(new Error(j.error||r.statusText),{data:j});return j};
let ME,tab='mine',eu=null,P=null,editing=null,err='',tid=null,scope=null;
const today=()=>new Date().toISOString().slice(0,10), fmt=n=>(+n).toFixed(2).replace(/\.?0+$/,'')||'0', nm=u=>u.name||u.email;
const act=async(m,u,b)=>{try{await api(m,u,b)}catch(e){alert(e.message)}render()};

let BR={name:'TOIL Tracker',logo:null};
async function loadBrand(){try{BR=await fetch('/api/branding').then(r=>r.json())}catch{}document.title=BR.name}
const logoImg=h=>BR.logo?`<img src="${esc(BR.logo)}" alt="" style="max-height:${h}px;max-width:${h*4}px;vertical-align:middle">`:'';
async function boot(){ await loadBrand(); if(location.hash==='#holidays'){tab='holidays';history.replaceState(null,'',location.pathname)} try{ME=await api('GET','/api/me')}catch{await loginPage();return} render() }
async function loginPage(){
  const o=await fetch('/api/auth-options').then(r=>r.json());
  const ms='<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><rect width="9" height="9" fill="#f25022"/><rect x="11" width="9" height="9" fill="#7fba00"/><rect y="11" width="9" height="9" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" fill="#ffb900"/></svg>';
  const step=(a,b)=>`<div><div class="k" style="color:rgba(255,255,255,.8)">${a}</div><div class="n" style="font-size:19px;font-weight:600;margin-top:4px">${b}</div></div>`;
  $('#app').innerHTML=`<div class="lg"><section class="lgh"><div style="display:flex;align-items:center;gap:12px">${BR.logo?logoImg(40):`<div class="logo n" style="margin:0;background:rgba(255,255,255,.16)">${esc(BR.name.slice(0,1).toUpperCase())}</div>`}<span class="n" style="font-size:20px;font-weight:600">${esc(BR.name)}</span></div>
  <div><h1 class="n">Time you earned. Time you take.</h1><p style="font-size:18px;line-height:1.5;max-width:440px;color:rgba(255,255,255,.86);margin:0">Bank the hours you work out of hours, take them back when you need them, and keep your team in the loop.</p></div>
  <div class="glass">${step('1 · Log','Earned hours')}${step('2 · Take','Time off')}${step('3 · Tell','Your team')}</div></section>
  <section class="lgf"><div><h2 class="n" style="font-size:36px;font-weight:600;margin:0 0 8px">Welcome back</h2><p class="mu" style="margin:0 0 28px">Sign in to track and take your time.</p>
  ${o.azure?`<a class="lgb" href="/login" style="background:#f1f1f5;color:#15161c">${ms}Continue with Microsoft</a>`:''}
  ${o.azure&&o.local?'<div style="display:flex;align-items:center;gap:14px;margin:26px 0;color:var(--mu);font-size:13px"><span style="flex:1;height:1px;background:var(--bd2)"></span>or use your email<span style="flex:1;height:1px;background:var(--bd2)"></span></div>':''}
  ${o.local?`<form data-submit="localLogin" style="grid-template-columns:1fr;gap:16px"><label>Email<input type="email" name="email" required autocomplete="username"></label><label>Password<input type="password" name="password" required autocomplete="current-password"></label><button class="lgb p">Sign in</button></form>`:''}
  <div class="err" role="alert">${esc(err)}</div>${o.azure?`<p class="mu" style="display:flex;gap:8px;align-items:center;margin:26px 0 0;font-size:13px"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="3"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>Protected by your organisation's multi-factor sign-in.</p>`:''}</div></section></div>`;
}
async function localLogin(ev){ev.preventDefault();err='';
  try{await api('POST','/auth/local',Object.fromEntries(new FormData(ev.target)));boot();return}catch(e){err=e.message}loginPage()}
async function chpw(){const c=prompt('Current password');if(c===null)return;const n=prompt('New password (10 to 72 characters)');if(n===null)return;
  try{await api('POST','/api/me/password',{current:c,password:n});alert('Password updated')}catch(e){alert(e.message)}}
const go=t=>{tab=t;menu=false;eu=null;P=null;editing=null;err='';render()};
let menu=false;
const ico=p=>`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const NAV=[['mine','My TOIL','<path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>'],
 ['team','Teams','<circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M17 5a3.5 3.5 0 0 1 0 7M21 20c0-2.6-1.4-4.6-3.5-5.5"/>'],
 ['reports','Reports','<path d="M5 20V10M12 20V4M19 20v-7"/>'],['yearly','Yearly report','<path d="M7 3h8l4 4v14H7zM15 3v4h4M10 12h6M10 16h6"/>'],
 ['holidays','Holidays','<rect x="4" y="5" width="16" height="16" rx="3"/><path d="M8 3v4M16 3v4M4 10h16"/>'],
 ['admin','Admin','<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>']];
const TITLES={team:'Teams',reports:'Reports',yearly:'Yearly report',holidays:'Holidays',admin:'Admin'};
async function render(){
  ME=await api('GET','/api/me');
  const ok=k=>k==='team'?ME.is_manager:k==='admin'?ME.role==='admin':true;if(!ok(tab))tab='mine';
  const ini=(nm(ME).match(/\b\w/g)||['?']).slice(0,2).join('').toUpperCase(),hr=new Date().getHours(),first=nm(ME).split(' ')[0];
  const head=tab==='mine'?[new Date().toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long'}),`${hr<12?'Good morning':hr<18?'Good afternoon':'Good evening'}, ${esc(first)}`]:[esc(BR.name),TITLES[tab]];
  let ctry='';try{ctry=ME.country?new Intl.DisplayNames(['en'],{type:'region'}).of(ME.country):''}catch{}
  $('#app').innerHTML=`<div class="app"><nav class="rail" aria-label="Main"><div>${BR.logo?`<div class="logo" style="background:transparent">${logoImg(40)}</div>`:`<div class="logo n">${esc(BR.name.slice(0,1).toUpperCase())}</div>`}
   ${NAV.filter(n=>ok(n[0])).map(([k,l,p])=>`<button class="ib ${tab===k?'on':''}" title="${l}" aria-label="${l}" ${tab===k?'aria-current="page"':''} data-click="go" data-tab="${k}">${ico(p)}</button>`).join('')}
   <div class="spacer" style="flex:1"></div><button class="av" aria-label="Account menu" aria-expanded="${menu}" data-click="menuToggle">${esc(ini)}</button>
   ${menu?`<div class="menu"><div style="padding:8px 12px"><b>${esc(nm(ME))}</b><div class="mu" style="font-size:12px">${esc(ME.email)}</div></div>${ME.has_password?'<button data-click="chpwMenu">Change password</button>':''}<button data-click="logout">Sign out</button></div>`:''}</div></nav>
   <div class="content"><div id="top"><div><div class="k">${head[0]}</div><h1>${head[1]}</h1></div>${ctry?`<span class="pill" style="background:var(--card);border:1px solid var(--bd)">${esc(ctry)}</span>`:''}</div><main id="m"></main></div></div>`;
  try{const V={mine:()=>person(ME.id,nm(ME)),team,reports,yearly,holidays,admin};await(Object.hasOwn(V,tab)?V[tab]:V.mine)()}catch(e){$('#m').innerHTML=`<div class="err">${esc(e.message)}</div>`}
}

// ---- One person's entries + audit history (own, or a manager correcting on their behalf) ----
const dsc=a=>{const b=a.before&&JSON.parse(a.before),n=a.after&&JSON.parse(a.after);
  if(a.action==='create')return `Added ${n.type} ${fmt(n.hours)}h on ${n.date}${n.reason?': '+n.reason:''}`;
  if(a.action==='approve'||a.action==='decline')return (a.action==='approve'?'Approved':'Declined')+` earned ${fmt(n.hours)}h on ${n.date}`;
  if(a.action==='delete')return `Deleted ${b.type} ${fmt(b.hours)}h on ${b.date}${b.reason?': '+b.reason:''}`;
  return 'Changed '+['date','hours','type','reason'].filter(k=>b[k]!==n[k]).map(k=>`${k}: ${b[k]} → ${n[k]}`).join(', ')};
let cache=[],emode='taken',newTok=null;
const stPill=e=>e.status==='pending'?' <span class="amt a">Awaiting approval</span>':e.status==='declined'?' <span class="amt a" style="color:var(--bad)">Declined</span>':'';
const sgn=e=>e.type==='earned'?e.hours:-e.hours,DR='min="2026-01-01" max="2100-12-31"';
async function nextHol(){const y=new Date().getFullYear(),t0=today();let m;for(const yr of[y,y+1]){m=await api('GET',`/api/holidays/mine?year=${yr}`);if(!m.country)return{m};const h=m.holidays.find(h=>h.date>=t0);if(h)return{m,h}}return{m}}
function sumUp(f){const el=f.elements,s=f.querySelector('.sum');if(!s||!el.date.value)return;const a=el.date.value,b=el.to.value||a,h=+el.hours.value||0;let n=0;
  if(b>=a)for(let d=new Date(a+'T00:00:00Z');d.toISOString().slice(0,10)<=b&&n<400;d.setUTCDate(d.getUTCDate()+1)){const w=d.getUTCDay();if(a===b||!el.skip.checked||(w&&w!==6))n++}
  s.innerHTML=`<span>${n} day${n===1?'':'s'} · <b>−${fmt(n*h)}h</b></span><span>Left: <b>${fmt(window._bal-n*h)}h</b></span>`}
async function person(uid,name){
  const base=`/api/people/${uid}`,own=uid===ME.id,t0=today();
  const [list,hist,rep,hol,toks]=await Promise.all([api('GET',base+'/entries'),api('GET',base+'/audit'),own?api('GET',`/api/reports?user_id=${uid}&today=${t0}`):null,own?nextHol():null,own?api('GET','/api/tokens'):null]);cache=list;
  const okL=list.filter(e=>e.status==='approved'),sum=f=>okL.filter(f).reduce((a,e)=>a+sgn(e),0),balAll=sum(()=>true),balToday=sum(e=>e.date<=t0),booked=list.filter(e=>e.date>t0&&e.type==='taken').reduce((a,e)=>a+e.hours,0),
    earned=okL.filter(e=>e.type==='earned').reduce((a,e)=>a+e.hours,0),waiting=list.filter(e=>e.status==='pending').reduce((a,e)=>a+e.hours,0),taken=list.filter(e=>e.type==='taken').reduce((a,e)=>a+e.hours,0);window._bal=balAll;
  const fs2=d=>new Date(d+'T00:00:00Z').toLocaleDateString(undefined,{day:'numeric',month:'short',timeZone:'UTC'}),blocks=[];
  for(const e of list.filter(e=>e.date>t0&&e.type==='taken').sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0)){const b=blocks[blocks.length-1];if(b&&(Date.parse(e.date)-Date.parse(b.to))/864e5<=3){b.to=e.date;b.h+=e.hours;b.n++}else blocks.push({from:e.date,to:e.date,h:e.hours,n:1})}
  const hl='border-top:1px solid rgba(255,255,255,.16)',comingUp=`<div style="margin-top:auto"><div class="k" style="color:rgba(255,255,255,.78);margin-bottom:6px">Coming up</div>${blocks.slice(0,3).map(b=>`<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 0;${hl}"><div><div style="font-weight:600">${fs2(b.from)}${b.from===b.to?'':' – '+fs2(b.to)}</div><div style="font-size:13px;color:rgba(255,255,255,.8)">${b.n} day${b.n===1?'':'s'} off</div></div><span class="pill">−${fmt(b.h)}h</span></div>`).join('')||`<div style="${hl};padding-top:10px;color:rgba(255,255,255,.8);font-size:14px">No time off booked yet.</div>`}${blocks.length>3?`<div style="font-size:13px;color:rgba(255,255,255,.8)">+ ${blocks.length-3} more booked later</div>`:''}</div>`;
  const x=list.find(e=>e.id===editing),noteF=own?'':'<label class="w">Note: why are you making this change?<input name="note" required></label>',oc='<button type="button" data-click="editCancel">Cancel</button>';
  const hero=`<section class="card hero s5"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span class="k" style="color:rgba(255,255,255,.78)">${own?'Available balance':esc(name)+'’s balance'}</span>${booked?`<span class="pill">${fmt(booked)}h booked ahead</span>`:waiting?`<span class="pill">${fmt(waiting)}h awaiting approval</span>`:''}</div>
   <div class="big" style="${balToday<0?'color:#ffb59c':''}">${fmt(balToday)}<span style="font-size:40px;color:rgba(255,255,255,.65)">h</span></div>
   <div style="color:rgba(255,255,255,.85)">About ${fmt(balToday/8)} working days${booked?`, ${fmt(balAll)}h left after booked time off`:''}</div>
   <div><div style="height:10px;border-radius:99px;background:rgba(255,255,255,.16);overflow:hidden"><div style="width:${earned?Math.min(100,taken/earned*100):0}%;height:100%;background:#f59e7a;border-radius:99px"></div></div><div style="display:flex;justify-content:space-between;font-size:13px;margin-top:8px;color:rgba(255,255,255,.85)"><span>Earned ${fmt(earned)}h</span><span>Taken ${fmt(taken)}h</span></div></div>
   ${comingUp}</section>`;
  const fEdit=x?`<form data-submit="save" data-uid="${uid}" data-edit="1"><label>Type<select name="type" data-change="typeChg"><option value="earned" ${x.type==='earned'?'selected':''}>Earned</option><option value="taken" ${x.type==='taken'?'selected':''}>Taken</option></select></label>
   <label>Date<input type="date" name="date" value="${x.date}" ${DR} required></label><label>Hours<input type="number" name="hours" step="0.25" min="0.25" max="24" value="${x.hours}" required></label>
   <label class="w">Reason <span class="rq">${x.type==='taken'?'(optional)':''}</span><input name="reason" value="${esc(x.reason)}" ${x.type==='earned'?'required':''}></label>${noteF}<div class="w"><button class="p">Update</button> ${oc}</div></form>`:'';
  const fNew=emode==='taken'?`<form data-submit="save" data-uid="${uid}" data-input="sumUp" style="grid-template-columns:1fr 1fr"><input type="hidden" name="type" value="taken">
   <label>From<input type="date" name="date" value="${t0}" ${DR} required></label><label>To (optional)<input type="date" name="to" ${DR}></label>
   <label>Hours per day<input type="number" name="hours" step="0.25" min="0.25" max="24" value="8" required></label><label class="sw"><input type="checkbox" name="skip" checked> Skip weekends</label>
   <label class="w">Reason (optional)<input name="reason"></label>${noteF}<div class="sum w"><span>1 day · <b>−8h</b></span><span>Left: <b>${fmt(balAll-8)}h</b></span></div><button class="p w">Book time off</button></form>`
   :`<form data-submit="save" data-uid="${uid}" style="grid-template-columns:1fr 1fr"><input type="hidden" name="type" value="earned"><label>Date<input type="date" name="date" value="${t0}" ${DR} required></label>
   <label>Hours<input type="number" name="hours" step="0.25" min="0.25" max="24" required></label><label class="w">Reason<input name="reason" placeholder="e.g. Weekend release deployment" required></label>${noteF}<button class="p w">Log time</button></form>`;
  const card=`<section class="card ${own?'s4':'s7'}"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:14px;flex-wrap:wrap"><h3 style="margin:0">${x?'Edit entry':emode==='taken'?'Take time off':'Log earned time'}</h3>
   ${x?'':`<div class="seg" role="group" aria-label="Entry type"><button class="${emode==='taken'?'on':''}" data-click="emode" data-m="taken">Time off</button><button class="${emode==='earned'?'on':''}" data-click="emode" data-m="earned">Earned</button></div>`}</div>
   ${own?'':'<div class="mu" style="margin-bottom:10px;font-size:13px">Correction: recorded in the audit trail</div>'}${x?fEdit:fNew}<div class="err" role="alert">${esc(err)}</div></section>`;
  const hc=own?`<section class="card s3" style="background:linear-gradient(160deg,var(--card) 40%,#3a2420);display:flex;flex-direction:column;gap:8px"><span class="k">Next holiday</span>${hol.h?`<h2 class="n" style="margin:6px 0 0;font-size:28px;line-height:1.1;font-weight:600">${esc(hol.h.name)}</h2><div class="mu">${fd(hol.h.date)} · ${esc(hol.m.country.name)}</div>
    ${hol.m.outlook.available?`<div style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--mu2)"><span style="width:8px;height:8px;border-radius:50%;background:${hol.m.outlook.connected?'#12a074':'#6b6e7c'}"></span>Outlook ${hol.m.outlook.connected?'connected':'not connected'}</div><button style="margin-top:auto" data-click="openHol" data-year="${+hol.h.date.slice(0,4)}" data-date="${hol.h.date}">Notify team / out of office</button>`:`<button style="margin-top:auto" data-click="go" data-tab="holidays">View holidays</button>`}`
    :hol.m&&!hol.m.country?'<p class="mu">Your country is not set. Ask an admin to set it to see your public holidays.</p>':'<p class="mu">No upcoming holidays found.</p>'}</section>`:'';
  const chart=own?`<section class="card s7"><div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0">Remaining hours</h3><span class="k">Hollow = projected</span></div>${lineB(rep.months)}</section>`:'';
  const recent=`<section class="card ${own?'s5':'s12'}" ${own?'':'style="grid-column:1/-1"'}><h3>Recent activity</h3>${list.slice(0,5).map(e=>`<div class="act"><span class="amt ${e.type==='earned'?'e':'t'}">${e.type==='earned'?'+':'−'}${fmt(e.hours)}h</span><div style="flex:1;min-width:0"><div style="font-weight:600">${esc(e.reason||(e.type==='earned'?'Earned time':'Time off'))}</div><div class="mu" style="font-size:13px">${fd(e.date)}</div></div>${e.date>t0&&e.type==='taken'?'<span class="amt a">Booked</span>':stPill(e)}</div>`).join('')||'<div class="mu">No entries yet</div>'}</section>`;
  $('#m').innerHTML=`${own?'':'<button data-click="backTeam">← Back to team</button><div class="row"></div>'}<div class="bento">${hero}${card}${hc}${chart}${recent}</div>
  <div class="card tbl"><h3>All entries</h3><table><tr><th>Date</th><th>Type</th><th>Hours</th><th>Reason</th><th></th></tr>`+
  (list.map(e=>`<tr><td>${e.date}</td><td class="${e.type==='earned'?'e':'t'}">${e.type}</td><td>${fmt(e.hours)}</td><td>${esc(e.reason)}${stPill(e)}${e.status==='declined'&&e.decision_note?`<div class="mu" style="font-size:12px">Declined: ${esc(e.decision_note)}</div>`:''}</td><td style="white-space:nowrap"><button data-click="editEntry" data-id="${e.id}">Edit</button> <button class="d" data-click="del" data-uid="${uid}" data-id="${e.id}">Delete</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">No entries yet</td></tr>')+
  `</table></div><div class="card tbl"><h3>History (audit trail)</h3><table><tr><th>When (UTC)</th><th>By</th><th>Change</th><th>Note</th></tr>`+
  (hist.map(a=>`<tr><td>${a.at}</td><td>${esc(a.actor_name||a.actor_email)}${a.actor_id!==uid?' <span class="mu">(on behalf)</span>':''}</td><td>${esc(dsc(a))}</td><td>${esc(a.note||'')}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">No recorded changes yet</td></tr>')+'</table></div>'+(own?tokCard(toks):'');
}
const fdt=ms=>ms?new Date(ms).toISOString().slice(0,10):'never';
const tokCard=toks=>`<div class="card"><h3>API access (read-only)</h3><div class="mu" style="font-size:13px;margin-bottom:8px">Create a token so a dashboard or script can read your TOIL data. A token can only read, never change anything, sees only what you can see, and stops working when it expires, when you revoke it, or when your password changes. Treat it like a password: it is shown once.</div>
  ${newTok?`<div class="card2" style="padding:12px;border:1px solid var(--ac);border-radius:12px;margin-bottom:10px"><b>Copy your new token now. It will not be shown again.</b><div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap"><input readonly id="newtok" value="${esc(newTok)}" style="flex:1;min-width:240px;font-family:monospace"><button data-click="copyTok">Copy</button><button data-click="hideTok">Done</button></div><div class="mu" style="font-size:12px;margin-top:6px">Use it as <code>Authorization: Bearer &lt;token&gt;</code> on GET requests such as /api/me, /api/reports and /api/teams.</div></div>`:''}
  <form data-submit="newToken" class="row" style="grid-template-columns:2fr 1fr auto;align-items:end"><label>Name<input name="name" maxlength="60" required placeholder="e.g. Grafana dashboard"></label><label>Expires<select name="days"><option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">1 year</option></select></label><button class="p">Create token</button></form>
  <div class="tbl"><table><tr><th>Name</th><th>Token</th><th>Last used</th><th>Expires</th><th></th></tr>${toks.map(t=>`<tr><td>${esc(t.name)}</td><td class="mu">${esc(t.prefix)}…</td><td>${t.last_used_at?fdt(t.last_used_at):'never'}</td><td>${fdt(t.expires_at)}${t.state==='active'?'':` <span class="mu">(${t.state})</span>`}</td><td>${t.state==='active'?`<button class="d" data-click="revokeTok" data-id="${t.id}">Revoke</button>`:''}</td></tr>`).join('')||'<tr><td colspan="5" class="mu">No tokens yet</td></tr>'}</table></div></div>`;
async function newToken(ev){ev.preventDefault();const f=ev.target.elements;try{const r=await api('POST','/api/tokens',{name:f.name.value,days:+f.days.value});newTok=r.token}catch(e){alert(e.message)}render()}
function typeChg(f){const el=f.elements,tk=el.type.value==='taken';el.reason.required=!tk;const q=f.querySelector('.rq');if(q)q.textContent=tk?'(optional)':''}
async function save(ev,uid){ev.preventDefault();const f=Object.fromEntries(new FormData(ev.target));f.hours=+f.hours;err='';
  const b=`/api/people/${uid}/entries`,go2=x=>editing?api('PUT',b+'/'+editing,x):x.type==='taken'?api('POST',b+'/range',{from:x.date,to:x.to||x.date,hours:x.hours,reason:x.reason,note:x.note,skip_weekends:!!x.skip,ack_clash:x.ack_clash}):api('POST',b,x);
  try{try{await go2(f)}catch(e){if(e.data&&e.data.clash&&!e.data.blocked&&confirm(e.message+'\n\nBook it anyway?'))await go2({...f,ack_clash:true});else throw e}
    editing=null}catch(e){err=e.message}render()}
async function del(uid,id){let note;if(uid!==ME.id){note=prompt('Why are you deleting this entry? (recorded in the audit trail)');if(!note)return}
  else if(!confirm('Delete this entry?'))return;await act('DELETE',`/api/people/${uid}/entries/${id}`,{note})}

// ---- Teams (managers/directors/admins) ----
function openP(i){const u=window._s[i];P={id:u.id,name:nm(u)};render()}
async function team(){
  if(P)return person(P.id,P.name);
  const ts=await api('GET','/api/teams');
  if(!ts.length){$('#m').innerHTML='<div class="card mu">You don’t manage any teams yet.</div>';return}
  if(!ts.some(t=>t.id===tid))tid=ts[0].id;
  const t=ts.find(t=>t.id===tid),[s0,aq]=await Promise.all([api('GET',`/api/teams/${tid}/summary`),api('GET','/api/approvals')]),s=window._s=s0;window._aq=aq;
  $('#m').innerHTML=`<div class="card"><select data-change="setTid">${ts.map(x=>`<option value="${x.id}" ${x.id===tid?'selected':''}>${esc(x.name)}</option>`).join('')}</select>
  <div class="mu row">Managers: ${t.managers.map(m=>esc(nm(m))+' ('+m.title+')').join(', ')||'none'}</div></div>
  ${aq.length?`<div class="card tbl"><h3>Waiting for your approval (${aq.length})</h3><table><tr><th>Who</th><th>Date</th><th>Hours</th><th>Reason</th><th></th></tr>${aq.map(a=>`<tr><td>${esc(a.name||a.email)}</td><td>${esc(a.date)}</td><td>+${fmt(a.hours)}</td><td>${esc(a.reason)}</td><td style="white-space:nowrap"><button class="p" data-click="decide" data-id="${a.id}" data-d="approve">Approve</button> <button class="d" data-click="decide" data-id="${a.id}" data-d="decline">Decline</button></td></tr>`).join('')}</table></div>`:''}
  <div class="card tbl"><table><tr><th>Name</th><th>Earned</th><th>Taken</th><th>Balance</th><th></th></tr>`+
  (s.map((u,i)=>`<tr><td>${esc(nm(u))}${u.pending?` <span class="amt a">${u.pending} awaiting approval</span>`:''}</td><td>${fmt(u.earned)}</td><td>${fmt(u.taken)}</td><td><b>${fmt(u.balance)}</b></td><td><button data-click="openP" data-i="${i}">View / correct</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">No members in this team</td></tr>')+'</table></div>';
}

// ---- Reports (simple SVG charts) ----
const W=640,H=180,PAD=34;
const barsM=ms=>{const mx=Math.max(1,...ms.flatMap(m=>[m.earned,m.taken])),bw=(W-PAD)/ms.length;
  return `<svg viewBox="0 0 ${W} ${H+24}" width="100%" role="img" aria-label="Earned and taken hours per month"><text x="0" y="10" font-size="10" fill="var(--mu)">${fmt(mx)}h</text>`+ms.map((m,i)=>{const x=PAD+i*bw,a=m.earned/mx*H,b=m.taken/mx*H;
  return `<rect rx="4" x="${x+3}" y="${H-a}" width="${bw/2-4}" height="${a}" fill="var(--ok)" opacity="${m.future?.5:1}"><title>${m.m}${m.future?' (upcoming)':''} earned ${fmt(m.earned)}h</title></rect><rect rx="4" x="${x+bw/2}" y="${H-b}" width="${bw/2-4}" height="${b}" fill="var(--bad)" opacity="${m.future?.5:1}"><title>${m.m}${m.future?' (upcoming)':''} taken ${fmt(m.taken)}h</title></rect><text x="${x+bw/2}" y="${H+16}" font-size="10" text-anchor="middle" fill="var(--mu)">${m.m.slice(2)}</text>`}).join('')+'</svg>'};
let _cid=0;
const mono=p=>{const n=p.length;if(n<2)return'';const dx=[],m=[],t=[];for(let i=0;i<n-1;i++){dx[i]=p[i+1][0]-p[i][0];m[i]=(p[i+1][1]-p[i][1])/dx[i]}
  t[0]=m[0];t[n-1]=m[n-2];for(let i=1;i<n-1;i++)t[i]=m[i-1]*m[i]<=0?0:(m[i-1]+m[i])/2;
  for(let i=0;i<n-1;i++){if(m[i]===0){t[i]=t[i+1]=0}else{const a=t[i]/m[i],b=t[i+1]/m[i],q=a*a+b*b;if(q>9){const k=3/Math.sqrt(q);t[i]=k*a*m[i];t[i+1]=k*b*m[i]}}}
  let d=`M${p[0][0]} ${p[0][1]}`;for(let i=0;i<n-1;i++){const h=dx[i]/3;d+=`C${p[i][0]+h} ${p[i][1]+t[i]*h} ${p[i+1][0]-h} ${p[i+1][1]-t[i+1]*h} ${p[i+1][0]} ${p[i+1][1]}`}return d};
const lineB=ms=>{
  const v=ms.map(m=>m.balance),n=ms.length;let mx=Math.max(0,...v),mn=Math.min(0,...v);
  const step=[1,2,4,8,10,20,40,80,100,200,400,800].find(x=>x>=((mx-mn)||1)/4)||1000;mx=Math.ceil(mx/step)*step;mn=Math.floor(mn/step)*step;if(mx===mn)mx=mn+step;
  const VW=640,VH=250,L=46,R=18,T=40,Bm=46,pw=VW-L-R,ph=VH-T-Bm,X=i=>n>1?L+i*pw/(n-1):L+pw/2,Y=y=>T+(mx-y)/(mx-mn)*ph,cur=Math.max(0,ms.filter(m=>!m.future).length-1),id='lc'+(++_cid);
  const pts=v.map((y,i)=>[X(i),Y(y)]),d=mono(pts),area=`${d}L${X(n-1)} ${Y(0)}L${X(0)} ${Y(0)}Z`;
  let g='';for(let q=mn;q<=mx;q+=step)g+=`<line x1="${L}" x2="${VW-R}" y1="${Y(q)}" y2="${Y(q)}" stroke="var(--bd)" ${q===0?'':'stroke-dasharray="2 6"'}/><text x="${L-10}" y="${Y(q)+4}" font-size="11" text-anchor="end" fill="var(--mu)">${q}h</text>`;
  const lab=i=>{const mo=new Date(ms[i].m+'-01T00:00:00Z'),mon=mo.toLocaleDateString(undefined,{month:'short',timeZone:'UTC'}),yr=(i===0||mo.getUTCMonth()===0)?'’'+String(mo.getUTCFullYear()).slice(2):'';
    return `<text x="${X(i)}" y="${VH-26}" font-size="11" text-anchor="middle" fill="${i===cur?'var(--tx)':'var(--mu)'}" ${i===cur?'font-weight="700"':''}>${mon}</text>${yr?`<text x="${X(i)}" y="${VH-11}" font-size="10" text-anchor="middle" fill="var(--mu)">${yr}</text>`:''}`};
  const chip=(x,y,txt,hot)=>{const w=txt.length*7.2+20,cx=Math.min(Math.max(x,L+w/2),VW-R-w/2),cy=Math.max(18,y);
    return `<rect x="${cx-w/2}" y="${cy-13}" width="${w}" height="26" rx="13" fill="${hot?'var(--acs)':'var(--card2)'}" ${hot?'':'stroke="var(--bd2)"'}/><text x="${cx}" y="${cy+4}" font-size="12" font-weight="600" text-anchor="middle" fill="${hot?'#fff':'var(--mu2)'}">${txt}</text>`};
  return `<svg viewBox="0 0 ${VW} ${VH}" width="100%" style="max-height:340px" role="img" aria-label="Remaining hours at the end of each month"><defs><linearGradient id="${id}g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--ac)" stop-opacity=".38"/><stop offset="1" stop-color="var(--ac)" stop-opacity="0"/></linearGradient>
   <clipPath id="${id}a"><rect x="0" y="0" width="${X(cur)}" height="${VH}"/></clipPath><clipPath id="${id}b"><rect x="${X(cur)}" y="0" width="${VW}" height="${VH}"/></clipPath></defs>${g}
   <path d="${area}" fill="url(#${id}g)" clip-path="url(#${id}a)"/><path d="${area}" fill="url(#${id}g)" opacity=".4" clip-path="url(#${id}b)"/>
   <path d="${d}" fill="none" stroke="var(--ac)" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" clip-path="url(#${id}a)"/><path d="${d}" fill="none" stroke="var(--ac)" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="1 8" clip-path="url(#${id}b)"/>
   <line x1="${X(cur)}" x2="${X(cur)}" y1="${T-6}" y2="${VH-Bm}" stroke="var(--mu)" stroke-dasharray="3 4" opacity=".55"/>
   <circle cx="${X(cur)}" cy="${Y(v[cur])}" r="12" fill="var(--ac)" opacity=".22"/>
   ${ms.map((m,i)=>{const c=v[i]<0?'var(--bad)':'var(--ac)';return `<circle cx="${X(i)}" cy="${Y(v[i])}" r="${i===cur?5.5:3.5}" fill="${m.future?'var(--card)':c}" stroke="${c}" stroke-width="2"/><circle cx="${X(i)}" cy="${Y(v[i])}" r="13" fill="transparent"><title>${m.m}${m.future?' (upcoming)':''}: ${fmt(v[i])}h remaining</title></circle>${lab(i)}`}).join('')}
   ${chip(X(cur),Y(v[cur])-26,fmt(v[cur])+'h',true)}${cur<n-1?chip(X(n-1),Y(v[n-1])-26,fmt(v[n-1])+'h projected',false):''}</svg>`};
const barsP=ps=>{const mx=Math.max(1,...ps.map(p=>Math.abs(p.balance))),L=160,r=26;
  return `<svg viewBox="0 0 ${W} ${ps.length*r+4}" width="100%" role="img" aria-label="Balance per person">`+ps.map((p,i)=>`<text x="0" y="${i*r+17}" font-size="12" fill="var(--tx)">${esc(p.name.slice(0,22))}</text><rect x="${L}" y="${i*r+4}" width="${Math.abs(p.balance)/mx*(W-L-60)}" height="16" fill="${p.balance<0?'var(--bad)':'var(--ac)'}"/><text x="${L+Math.abs(p.balance)/mx*(W-L-60)+6}" y="${i*r+17}" font-size="12" fill="var(--mu)">${fmt(p.balance)}h</text>`).join('')+'</svg>'};
async function reports(){
  const ts=await api('GET','/api/teams');if(!scope)scope='u:'+ME.id;
  const [k,id]=scope.split(':'),r=await api('GET',`/api/reports?${k==='t'?'team_id':'user_id'}=${id}&today=${today()}`);
  $('#m').innerHTML=`<div class="card"><label>Show report for<select data-change="setScope"><option value="u:${ME.id}" ${scope==='u:'+ME.id?'selected':''}>Me</option>`+
   ts.map(t=>`<optgroup label="${esc(t.name)}"><option value="t:${t.id}" ${scope==='t:'+t.id?'selected':''}>Whole team</option>`+t.members.filter(m=>m.id!==ME.id).map(m=>`<option value="u:${m.id}" ${scope==='u:'+m.id?'selected':''}>${esc(nm(m))}</option>`).join('')+'</optgroup>').join('')+`</select></label></div>
  <div class="grid"><div class="card"><div class="mu">Remaining today</div><div class="bal ${r.total.bal_today<0?'t':''}">${fmt(r.total.bal_today)}h</div></div><div class="card"><div class="mu">Booked upcoming</div><div class="bal t">${fmt(r.total.upcoming)}h</div></div><div class="card"><div class="mu">Left after booked time off</div><div class="bal ${r.total.balance<0?'t':''}">${fmt(r.total.balance)}h</div></div><div class="card"><div class="mu">Total earned</div><div class="bal e">${fmt(r.total.earned)}h</div></div><div class="card"><div class="mu">Total taken</div><div class="bal t">${fmt(r.total.taken)}h</div></div></div>
  <div class="card"><h3>Earned vs taken per month <span class="mu">(<span class="e">■</span> earned <span class="t">■</span> taken · faded = upcoming)</span></h3>${barsM(r.months)}</div>
  <div class="card"><h3>Remaining hours at the end of each month <span class="mu">(hollow = upcoming, red = below zero)</span></h3>${lineB(r.months)}</div>
  <div class="card tbl"><h3>Month by month</h3><table><tr><th>Month</th><th>Earned</th><th>Taken</th><th>Remaining at month end</th></tr>${r.months.filter((m,i,a)=>m.earned||m.taken||(!m.future&&(a[i+1]||{future:1}).future)).map(m=>`<tr><td>${m.m}${m.future?' <span class="mu">(upcoming)</span>':''}</td><td class="e">${fmt(m.earned)}h</td><td class="t">${fmt(m.taken)}h</td><td><b class="${m.balance<0?'t':''}">${fmt(m.balance)}h</b></td></tr>`).join('')}</table></div>
  ${k==='t'?`<div class="card"><h3>Balance by person</h3>${barsP(r.people.sort((a,b)=>b.balance-a.balance))}</div>
  <div class="card tbl"><h3>Remaining hours by person</h3><table><tr><th>Name</th><th>Remaining today</th><th>Upcoming booked</th><th>Left after booked time off</th></tr>${r.people.map(p=>`<tr><td>${esc(p.name)}</td><td>${fmt(p.bal_today)}h</td><td class="t">${fmt(p.upcoming)}h</td><td><b class="${p.balance<0?'t':''}">${fmt(p.balance)}h</b></td></tr>`).join('')}</table></div>`:''}`;
}

// ---- Yearly report (per person or per team): on screen, CSV download, or print/save as PDF ----
let ysc=null,yyr=new Date().getFullYear(),YR=null;
const scopeOpts=(ts,sel)=>`<option value="u:${ME.id}" ${sel==='u:'+ME.id?'selected':''}>Me</option>`+ts.map(t=>`<optgroup label="${esc(t.name)}"><option value="t:${t.id}" ${sel==='t:'+t.id?'selected':''}>Whole team</option>`+t.members.filter(m=>m.id!==ME.id).map(m=>`<option value="u:${m.id}" ${sel==='u:'+m.id?'selected':''}>${esc(nm(m))}</option>`).join('')+'</optgroup>').join('');
async function yearly(){
  const ts=await api('GET','/api/teams');if(!ysc)ysc='u:'+ME.id;
  const [k,id]=ysc.split(':'),r=YR=await api('GET',`/api/reports/yearly?year=${yyr}&${k==='t'?'team_id':'user_id'}=${id}&today=${today()}`);
  const y0=2026,y1=Math.max(y0,new Date().getFullYear())+2,curYM=today().slice(0,7),team=r.scope.type==='team';
  const ms=r.months.map(m=>({m:m.m,earned:m.earned,taken:m.taken,balance:m.closing,future:m.m>curYM}));
  const T=r.total;
  $('#m').innerHTML=`<div class="card noprint"><div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end">
   <label>Report for<select data-change="setYsc">${scopeOpts(ts,ysc)}</select></label>
   <label>Year<select data-change="setYyr">${Array.from({length:y1-y0+1},(_,i)=>y0+i).map(y=>`<option ${y===yyr?'selected':''}>${y}</option>`).join('')}</select></label>
   <button class="p" data-click="csvYear">Download CSV</button><button data-click="print">Print / save as PDF</button></div></div>
  <div class="card">${logoImg(40)} <h2 style="margin:4px 0 0">${esc(BR.name)}: yearly TOIL report ${r.year}</h2><div class="mu">${esc(r.scope.name)} · generated ${esc(new Date(r.generated).toLocaleString())}</div></div>
  <div class="grid"><div class="card"><div class="mu">Opening balance (1 Jan)</div><div class="bal ${T.opening<0?'t':''}">${fmt(T.opening)}h</div></div>
   <div class="card"><div class="mu">Earned in ${r.year}</div><div class="bal e">${fmt(T.earned)}h</div></div>
   <div class="card"><div class="mu">Taken in ${r.year}</div><div class="bal t">${fmt(T.taken)}h</div>${T.booked?`<div class="mu">of which ${fmt(T.booked)}h booked for the future</div>`:''}</div>
   <div class="card"><div class="mu">Closing balance (31 Dec)</div><div class="bal ${T.closing<0?'t':''}">${fmt(T.closing)}h</div><div class="mu">includes booked time off</div></div></div>
  <div class="card"><h3>Earned vs taken per month <span class="mu">(<span class="e">■</span> earned <span class="t">■</span> taken · faded = upcoming)</span></h3>${barsM(ms)}</div>
  <div class="card"><h3>Remaining hours at the end of each month <span class="mu">(hollow = upcoming, red = below zero)</span></h3>${lineB(ms)}</div>
  <div class="card tbl"><h3>Month by month</h3><table><tr><th>Month</th><th>Earned</th><th>Taken</th><th>Remaining at month end</th></tr>${r.months.map(m=>`<tr><td>${m.m}${m.m>curYM?' <span class="mu">(upcoming)</span>':''}</td><td class="e">${fmt(m.earned)}h</td><td class="t">${fmt(m.taken)}h</td><td><b class="${m.closing<0?'t':''}">${fmt(m.closing)}h</b></td></tr>`).join('')}</table></div>
  ${team?`<div class="card tbl"><h3>By person</h3><table><tr><th>Name</th><th>Opening (1 Jan)</th><th>Earned</th><th>Taken</th><th>Booked ahead</th><th>Closing (31 Dec)</th></tr>${r.people.map(p=>`<tr><td>${esc(p.name)}</td><td>${fmt(p.opening)}h</td><td class="e">${fmt(p.earned)}h</td><td class="t">${fmt(p.taken)}h</td><td>${fmt(p.booked)}h</td><td><b class="${p.closing<0?'t':''}">${fmt(p.closing)}h</b></td></tr>`).join('')||'<tr><td colspan="6" class="mu">No members</td></tr>'}</table></div>`:''}
  <div class="card tbl"><h3>All entries in ${r.year}</h3><table><tr><th>Date</th>${team?'<th>Person</th>':''}<th>Type</th><th>Hours</th><th>Reason</th><th>Status</th></tr>`+
  (r.entries.map(e=>`<tr><td>${e.date}</td>${team?`<td>${esc(e.person)}</td>`:''}<td class="${e.type==='earned'?'e':'t'}">${e.type}</td><td>${fmt(e.hours)}</td><td>${esc(e.reason)}</td><td class="mu">${e.upcoming?'Upcoming':''}</td></tr>`).join('')||`<tr><td colspan="6" class="mu">No entries in ${r.year}</td></tr>`)+
  `</table>${r.truncated?'<div class="err">Showing the first 20,000 entries only.</div>':''}</div>`;
}
// CSV: text cells starting with = + - @ are prefixed with ' so spreadsheets cannot run them as formulas (names and reasons are user-entered)
const csvT=v=>{let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s};
const csvN=v=>String(+v);
function csvYear(){const r=YR,team=r.scope.type==='team',L=[];
  L.push([csvT(BR.name+': yearly TOIL report')],['Report for',csvT(r.scope.name)],['Year',r.year],['Generated',csvT(r.generated)],[]);
  L.push(['Summary'],['Person','Opening balance (1 Jan)','Earned','Taken','Booked ahead','Closing balance (31 Dec)']);
  r.people.forEach(p=>L.push([csvT(p.name),csvN(p.opening),csvN(p.earned),csvN(p.taken),csvN(p.booked),csvN(p.closing)]));
  if(team)L.push(['Total',csvN(r.total.opening),csvN(r.total.earned),csvN(r.total.taken),csvN(r.total.booked),csvN(r.total.closing)]);
  L.push([],['Month by month'],['Month','Earned','Taken','Remaining at month end']);
  r.months.forEach(m=>L.push([m.m,csvN(m.earned),csvN(m.taken),csvN(m.closing)]));
  L.push([],['Entries'],['Date','Person','Type','Hours','Reason','Status']);
  r.entries.forEach(e=>L.push([e.date,csvT(e.person),e.type,csvN(e.hours),csvT(e.reason),e.upcoming?'Upcoming':'']));
  const blob=new Blob(['\ufeff'+L.map(x=>x.join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);
  a.download=`toil-yearly-${r.scope.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'report'}-${r.year}.csv`;
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}

// ---- Holidays: my public holidays, notify the team / set an Outlook auto-reply, and the team calendar ----
let hy=new Date().getFullYear(),hsel=null,htm=null,hdays=90,hres=null;
const fd=d=>new Date(d+'T00:00:00Z').toLocaleDateString(undefined,{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
async function holidays(){
  const [mine,mts]=await Promise.all([api('GET',`/api/holidays/mine?year=${hy}`),api('GET','/api/my-teams')]);
  window._hm=mine;if(!mts.some(t=>t.id===htm))htm=mts.length?mts[0].id:null;
  const team=htm?await api('GET',`/api/holidays/team?team_id=${htm}&days=${hdays}&today=${today()}`):null,t0=today(),sel=hsel&&mine.holidays.find(h=>h.date===hsel);
  const status=h=>h.notices.map(n=>n.kind==='team_email'?`✓ Team emailed (${n.recipients}) ${n.at.slice(0,10)}`:n.kind==='discord'?`✓ Posted to Discord ${n.at.slice(0,10)}`:`✓ Auto-reply set`).join('<br>');
  const defMsg=h=>`Hello,\n\nI'm out of the office on ${fd(h.date)} for ${h.name}. I'll reply when I'm back.\n\nThank you`;
  const out=hres?`<div class="row">${hres.error?`<div class="err">${esc(hres.error)}</div>`:''}${Object.entries(hres.results||{}).map(([k,v])=>`<div class="${v.ok?'e':'err'}">${v.ok?'✓':'✗'} ${k==='team_email'?'Team email':k==='discord'?'Discord':'Automatic reply'}: ${v.ok?(k==='team_email'?'sent to '+v.recipients+' people'+(v.warn?' ('+esc(v.warn)+')':''):k==='discord'?'posted to '+v.teams+' channel'+(v.teams===1?'':'s')+(v.warn?' ('+esc(v.warn)+')':''):'set until '+v.until):esc(v.error)}</div>`).join('')}${(hres.connect||Object.values(hres.results||{}).some(v=>v.needs_connect))?'<a href="/connect-outlook"><button class="p">Reconnect Outlook</button></a>':''}</div>`:'';
  $('#m').innerHTML=`<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><h3 style="margin:0">My public holidays${mine.country?` <span class="mu">· ${esc(mine.country.name)}</span>`:''}</h3>
   <label style="flex-direction:row;align-items:center;gap:6px">Year<select data-change="setHy">${[2026,2027,2028,2029].concat(hy>2029?[hy]:[]).map(y=>`<option ${y===hy?'selected':''}>${y}</option>`).join('')}</select></label></div>
   ${mine.country?`<div class="tbl"><table><tr><th>Date</th><th>Holiday</th><th>Status</th><th></th></tr>`+mine.holidays.map((h,i)=>`<tr><td>${fd(h.date)}</td><td>${esc(h.name)}</td><td class="mu">${status(h)}</td><td>${h.date>=t0?`<button data-click="holOpen" data-date="${h.date}">Notify team / out of office</button>`:''}</td></tr>`).join('')+`</table></div>`:'<p class="mu">Your country has not been set. Ask an admin to set it on your user record.</p>'}</div>`+
  (sel?`<div class="card"><h3>${esc(sel.name)} · ${fd(sel.date)}</h3>`+holComposer(sel,mine,defMsg)+out+`</div>`:'')+
  `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px"><h3 style="margin:0">Team holiday calendar</h3><div style="display:flex;gap:8px;flex-wrap:wrap">
   <select data-change="setHtm">${mts.map(t=>`<option value="${t.id}" ${t.id===htm?'selected':''}>${esc(t.name)}</option>`).join('')}</select>
   <select data-change="setHdays">${[30,90,180,365].map(d=>`<option value="${d}" ${d===hdays?'selected':''}>Next ${d} days</option>`).join('')}</select></div></div>`+
  (team?`<div class="tbl"><table><tr><th>Date</th><th>Holiday</th><th>Country</th><th>Who is off</th></tr>`+(team.rows.map(r=>`<tr><td>${fd(r.date)}</td><td>${esc(r.name)}</td><td>${esc(r.country_name)}</td><td>${r.people.map(p=>esc(p.name)).join(', ')}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">No public holidays in this period</td></tr>')+`</table></div>${team.no_country.length?`<div class="mu row">No country set for: ${team.no_country.map(esc).join(', ')}</div>`:''}`:'<p class="mu">You are not in any team yet.</p>')+`</div>`;
}
function holComposer(sel,mine,defMsg){
  const ol=mine.outlook,sm=mine.smtp.available,conn=ol.available&&ol.connected,dc=!!(mine.discord&&mine.discord.team_ids.length),canMail=sm||conn;
  if(!ol.available&&!sm&&!dc)return'<p class="mu">Email and Discord notifications are not set up on this server. Ask an admin to configure SMTP, Microsoft sign-in or a Discord webhook.</p>';
  if(!canMail&&!dc)return`<p>To email your team and set your out-of-office, this app needs your permission to send mail as you and to edit your automatic replies in Outlook. It only does either when you press Send.</p><a href="/connect-outlook"><button class="p">Connect Outlook</button></a><p class="mu" style="font-size:12px">You will be asked to sign in to Microsoft and approve. The connection lasts about an hour.</p>`;
  const chk=(n,l)=>`<label style="flex-direction:row;align-items:center;gap:6px;color:var(--tx);font-size:15px"><input type="checkbox" name="${n}" checked> ${l}</label>`;
  const via=sm&&conn?`<label class="w">Send the email from<select name="via"><option value="outlook">Microsoft Outlook (my own mailbox)</option><option value="smtp">The company mail server</option></select></label>`
    :sm?`<input type="hidden" name="via" value="smtp"><div class="w mu" style="font-size:13px">Sent by the company mail server on your behalf. You are in copy, and replies come to you.</div>`:`<input type="hidden" name="via" value="outlook">`;
  const auto=conn?`<div class="w">${chk('oof','Set my Outlook automatic reply')}</div><label>Last day out<input type="date" name="until" value="${sel.date}" min="${sel.date}"></label>
   <label>Reply to<select name="aud"><option value="all">Everyone (internal and external)</option><option value="contactsOnly">Internal, plus my contacts</option><option value="none">Internal only</option></select></label>
   <label class="w">Reply message<textarea name="msg" rows="4">${esc(defMsg(sel))}</textarea></label>`
   :ol.available?`<div class="w mu" style="font-size:13px">Want an email or automatic reply too? <a href="/connect-outlook">Connect Outlook</a> (optional).</div>`
   :`<label class="w">Out-of-office message<span style="font-size:12px">This server cannot set automatic replies. Copy this into your own mail program's out-of-office settings.</span><textarea name="msg" rows="4">${esc(defMsg(sel))}</textarea></label><div class="w"><button type="button" data-click="copyMsg">Copy message</button></div>`;
  return`<form data-submit="sendHol">${canMail?`<div class="w">${chk('mail','Email my team about this holiday')}</div>`:''}${dc?`<div class="w">${chk('dc','Post to my team’s Discord channel')}</div>`:''}
   <div class="w">${mine.teams.map(t=>`<label class="chip" style="flex-direction:row;color:var(--tx)"><input type="checkbox" name="t" value="${t.id}" checked> ${esc(t.name)} <span class="mu">(${t.count})</span></label>`).join('')||'<span class="mu">You are not in a team yet</span>'}</div>
   <label class="w">Optional note to the team<input name="note" maxlength="500"></label>${canMail?via:''}${auto}
   <div class="w mu" style="font-size:12px">${conn?'The automatic reply replaces any you already have, and you are asked first if you do. ':''}${canMail?'You are in copy of the team email. ':''}${dc?'Discord posts only go to teams that have a Discord channel set up. ':''}</div>
   <div class="w"><button class="p">Send</button> <button type="button" data-click="holClose">Cancel</button></div></form>`}
async function postHol(b){const r=await fetch('/api/holidays/notify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return{s:r.status,j:await r.json().catch(()=>({}))}}
async function sendHol(ev){ev.preventDefault();const f=ev.target,el=f.elements,v=n=>el[n]?el[n].value:undefined,body={date:hsel,notify_team:!!el.mail&&el.mail.checked,discord:!!el.dc&&el.dc.checked,team_ids:[...f.querySelectorAll('input[name=t]:checked')].map(c=>+c.value),note:el.note.value,via:v('via')||'outlook',
    auto_reply:{enabled:!!el.oof&&el.oof.checked,until:v('until'),audience:v('aud')||'all',message:v('msg')||''}};
  if(!body.notify_team&&!body.discord&&!body.auto_reply.enabled){alert('Choose at least one action');return}
  let{s,j}=await postHol(body);
  for(let i=0;i<3&&s===409;i++){
    if(j.conflict){if(!confirm(`You already have an automatic reply set up (${j.existing.status}). Replace it with this one?`))return;body.auto_reply.force=true}
    else if(j.already){if(!confirm((j.error||'You already told your team about this holiday.')+' Send again?'))return;body.resend=true}else break;
    ({s,j}=await postHol(body))}
  hres=j.results?{results:j.results}:{error:j.error||'Something went wrong',connect:!!j.needs_connect};render()}

// ---- Admin: teams and users ----
const LV={member:'Teammate',lead:'Team lead',director:'Director',admin:'Admin'};
const userForm=(u,ts)=>`<form data-submit="${u?'saveUser':'addUser'}" ${u?`data-id="${u.id}"`:''}>
  <label class="w">Work email<input type="email" name="email" value="${esc(u?u.email:'')}" ${u?'readonly':'required'}></label>
  <label class="w">Full name<input name="uname" value="${esc(u?u.name||'':'')}" placeholder="e.g. Jane Smith"></label>
  <label>Role<select name="level" data-change="levelChg">${Object.entries(LV).map(([k,l])=>`<option value="${k}" ${u&&u.level===k?'selected':''}>${l}</option>`).join('')}</select></label>
  <label>Country (for public holidays)<select name="country"><option value="">Not set</option>${(window._cc||[]).map(c=>`<option value="${c.code}" ${u&&u.country===c.code?'selected':''}>${esc(c.name)}</option>`).join('')}</select></label>
  <div class="w tg" ${u&&u.level==='admin'?'style="display:none"':''}><div class="mu" style="font-size:12px;margin-bottom:4px">Team(s) — teammates belong to them, leads and directors manage them</div>
   ${ts.map(t=>`<label class="chip" style="flex-direction:row;color:var(--tx)"><input type="checkbox" name="t" value="${t.id}" ${u&&u.teams.some(x=>x.id===t.id)?'checked':''}> ${esc(t.name)}</label>`).join('')||'<span class="mu">Create a team first</span>'}</div>
  ${u?'':'<label class="w">Initial password (optional, enables local login)<input type="password" name="password" minlength="10" maxlength="72" autocomplete="new-password"></label>'}
  <div class="w"><button class="p">${u?'Save':'Add user'}</button> ${u?'<button type="button" data-click="euCancel">Cancel</button>':''}</div></form>`;
const lvl=ev=>({name:ev.target.elements.uname.value,country:ev.target.elements.country.value,level:ev.target.elements.level.value,team_ids:[...ev.target.querySelectorAll('input[name=t]:checked')].map(c=>+c.value)});
async function admin(){
  const [u,ts,st,lg,cl,em,dc,bo,at]=await Promise.all([api('GET','/api/users'),api('GET','/api/teams'),api('GET','/api/settings'),api('GET','/api/admin-log'),api('GET','/api/countries'),api('GET','/api/email/status'),api('GET','/api/discord'),api('GET','/api/blackouts'),api('GET','/api/admin/tokens')]);window._cc=cl;const e=u.find(x=>x.id===eu);window._ts=ts;
  $('#m').innerHTML=`<div class="card"><h3>Settings</h3><label style="flex-direction:row;align-items:center;gap:8px;color:var(--tx);font-size:15px"><input type="checkbox" ${st.allow_negative?'checked':''} data-change="setNeg"> Allow negative balances</label>
  <label style="flex-direction:row;align-items:center;gap:8px;color:var(--tx);font-size:15px;margin-top:12px"><input type="checkbox" ${st.require_earned_approval?'checked':''} data-change="setApp"> Earned time needs a lead’s approval</label><div class="mu" style="margin-top:6px">When on, earned hours people log for themselves do not count until a lead, director or admin approves them. Editing an entry sends it back for approval. Time logged by a lead for someone else is approved straight away. Turning this off approves everything that is waiting.</div>
  <div class="mu" style="margin-top:6px">When off, nobody can take time off (or make a change) that would push their balance below zero. People already below zero can still add earned time or remove time off to recover.</div></div>
  <div class="card"><h3>Branding</h3><form data-submit="saveName"><label class="w">Application name (login screen, header and browser tab)<input name="appname" maxlength="60" value="${esc(BR.name)}" placeholder="TOIL Tracker"></label><button class="p">Save name</button></form>
  <div class="row"><div class="mu" style="font-size:12px;margin-bottom:4px">Logo: PNG, JPEG or WebP, up to 512 KB. A transparent PNG about 64 px high works well.</div>
  ${BR.logo?`<img src="${esc(BR.logo)}" alt="Current logo" style="max-height:64px;max-width:256px;display:block;margin:8px 0">`:'<div class="mu" style="margin:6px 0">No logo set</div>'}
  <input type="file" id="logofile" accept="image/png,image/jpeg,image/webp"> <button class="p" data-click="uploadLogo">Upload</button> ${BR.logo?'<button class="d" data-click="removeLogo">Remove logo</button>':''}</div></div>
  <div class="card"><h3>Email</h3><div class="row">${em.outlook.available?'<span class="chip">Microsoft Outlook: available (people connect their own mailbox)</span>':'<span class="chip mu">Microsoft Outlook: off (Microsoft sign-in is not enabled)</span>'}</div>
  <div class="row">${em.smtp.configured?`<span class="chip">SMTP: ${esc(em.smtp.host)}:${em.smtp.port} · ${esc(em.smtp.security)} · from ${esc(em.smtp.from)}${em.smtp.verify_certificate?'':' · certificate NOT verified'}</span> <button data-click="smtpTest">Send a test email to me</button>`:'<span class="chip mu">SMTP: not configured</span> <span class="mu" style="font-size:13px">Set SMTP_HOST, SMTP_FROM and the related settings in .env, then restart.</span>'}</div>
  <div class="mu" style="font-size:13px">Team emails can use either. Automatic out-of-office replies need Outlook; SMTP cannot set them.</div></div>
  <div class="card"><h3>Discord notifications</h3><div class="mu" style="font-size:13px;margin-bottom:6px">Post to a team's Discord channel when people book time off or send a holiday notice. In Discord open the channel's settings, choose Integrations, then Webhooks, create a webhook and copy its address. The address is stored encrypted and is never shown again. Reasons are only posted if you turn that on below.</div>
  ${dc.map(t=>`<form data-submit="saveDiscord" data-id="${t.team_id}" class="row" style="border-top:1px solid var(--bd);padding-top:12px">
   <div class="w"><b>${esc(t.name)}</b> ${t.configured?`<span class="chip">${esc(t.webhook)}</span>`:'<span class="chip mu">not set up</span>'} ${t.last_status?`<span class="${t.last_status==='ok'?'mu':'err'}" style="font-size:12px">Last post ${esc(t.last_at||'')} UTC: ${t.last_status==='ok'?'✓ delivered':'✗ '+esc(t.last_status)}</span>`:''}</div>
   <label class="w">${t.configured?'Replace the webhook address (leave empty to keep the current one)':'Webhook address'}<input name="url" autocomplete="off" spellcheck="false" placeholder="https://discord.com/api/webhooks/…"></label>
   <div class="w">${[['timeoff','Time off booked, changed or cancelled'],['earned','Earned time logged'],['holiday','Holiday notices'],['correction','Manager corrections']].map(([k,l])=>`<label class="chip" style="flex-direction:row;color:var(--tx)"><input type="checkbox" name="ev_${k}" ${t.events[k]?'checked':''}> ${l}</label>`).join('')}
    <label class="chip" style="flex-direction:row;color:var(--tx)"><input type="checkbox" name="reason" ${t.include_reason?'checked':''}> Include reasons and correction notes</label></div>
   <div class="w"><button class="p">Save</button> ${t.configured?`<button type="button" data-click="discordTest" data-id="${t.team_id}">Send a test message</button> <button type="button" class="d" data-click="discordRemove" data-id="${t.team_id}">Remove</button>`:''}</div></form>`).join('')||'<div class="mu">Create a team first.</div>'}</div>
  <div class="card"><h3>Clash limits and blackout dates</h3><div class="mu" style="font-size:13px;margin-bottom:8px">Warn people before they book a day when too many of their team are already off, or during a freeze. Warnings can be confirmed; “Block” periods cannot be booked by the person themselves. Leads and admins correcting on someone’s behalf are never stopped.</div>
  ${ts.map(t=>`<form data-submit="saveMax" data-id="${t.id}" class="row" style="grid-template-columns:1fr auto auto;align-items:end"><div><b>${esc(t.name)}</b></div><label>Max people off on the same day<input name="max" type="number" min="1" max="500" value="${t.max_off||''}" placeholder="No limit"></label><button class="p">Save</button></form>`).join('')||'<div class="mu">Create a team first.</div>'}
  <h3 style="margin-top:18px;font-size:15px">Blackout dates</h3>
  <form data-submit="addBlackout" class="row" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));align-items:end"><label>Name<input name="label" maxlength="80" required placeholder="e.g. Release freeze"></label><label>From<input type="date" name="from" ${DR} required></label><label>To<input type="date" name="to" ${DR} required></label>
   <label>Applies to<select name="team"><option value="">All teams</option>${ts.map(t=>`<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label><label>Mode<select name="mode"><option value="warn">Warn only</option><option value="block">Block bookings</option></select></label><button class="p">Add</button></form>
  <div class="tbl"><table>${bo.map(b=>`<tr><td><b>${esc(b.label)}</b></td><td>${esc(b.from_date)} to ${esc(b.to_date)}</td><td class="mu">${b.team_name?esc(b.team_name):'All teams'}</td><td>${b.mode==='block'?'<span class="chip">Blocked</span>':'<span class="chip mu">Warning</span>'}</td><td><button class="d" data-click="delBlackout" data-id="${b.id}">Remove</button></td></tr>`).join('')||'<tr><td class="mu">No blackout dates</td></tr>'}</table></div></div>
  <div class="card tbl"><h3>Active API tokens</h3><div class="mu" style="font-size:13px;margin-bottom:6px">Read-only tokens people created for themselves. Revoke any you do not recognise. Tokens stop working automatically when their owner’s password changes or they are removed.</div><table><tr><th>Owner</th><th>Name</th><th>Token</th><th>Last used</th><th>Expires</th><th></th></tr>${at.map(t=>`<tr><td>${esc(t.owner)}</td><td>${esc(t.name)}</td><td class="mu">${esc(t.prefix)}…</td><td>${t.last_used_at?fdt(t.last_used_at):'never'}</td><td>${fdt(t.expires_at)}</td><td><button class="d" data-click="revokeTok" data-id="${t.id}">Revoke</button></td></tr>`).join('')||'<tr><td colspan="6" class="mu">None</td></tr>'}</table></div>
  <div class="card"><h3>Teams</h3><form data-submit="newTeam"><label class="w">New team name<input name="name" required></label><button class="p">Create team</button></form><div class="err">${esc(err)}</div>
  <div class="tbl"><table>`+(ts.map(t=>`<tr><td><b>${esc(t.name)}</b></td><td class="mu">${t.members.length} teammate(s) · managers: ${t.managers.map(m=>esc(nm(m))+' ('+m.title+')').join(', ')||'none'}</td>
   <td><button class="d" data-click="delTeam" data-id="${t.id}">Delete</button></td></tr>`).join('')||'<tr><td class="mu">No teams yet</td></tr>')+`</table></div></div>
  <div class="card"><h3>${e?'Edit '+esc(nm(e)):'Add user'}</h3>${userForm(e,ts)}</div>
  <div class="card tbl"><h3>Users</h3><table><tr><th>User</th><th>Role</th><th>Country</th><th>Teams</th><th></th></tr>`+u.map(x=>`<tr><td>${esc(x.name||'')}<div class="mu">${esc(x.email)}</div></td><td>${LV[x.level]}</td><td>${x.country?esc((window._cc.find(c=>c.code===x.country)||{name:x.country}).name):'<span class="mu">not set</span>'}</td>
  <td>${x.level==='admin'?'<span class="mu">All teams</span>':x.teams.map(t=>`<span class="chip">${esc(t.name)}</span>`).join('')||'<span class="mu">none</span>'}</td>
  <td><button data-click="euEdit" data-id="${x.id}">Edit</button> <button data-click="resetPw" data-id="${x.id}">${x.has_password?'Reset':'Set'} password</button> ${x.has_entra?`<button data-click="unlinkMs" data-id="${x.id}">Unlink Microsoft</button>`:''} ${x.id===ME.id?'':`<button class="d" data-click="rmUser" data-id="${x.id}">Remove</button>`}</td></tr>`).join('')+`</table></div><div class="card tbl"><h3>Admin activity</h3><table><tr><th>When (UTC)</th><th>By</th><th>Action</th><th>Details</th></tr>`+
  (lg.map(l=>`<tr><td>${l.at}</td><td>${esc(l.actor_name||l.actor_email)}</td><td>${esc(ALBL[l.action]||l.action)}</td><td>${esc(adet(l.detail))}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">Nothing recorded yet</td></tr>')+'</table></div>';
}
async function saveMax(ev,id){ev.preventDefault();const v=ev.target.elements.max.value.trim();try{await api('PUT',`/api/teams/${id}/max-off`,{max_off:v===''?null:+v});alert('Saved')}catch(e){alert(e.message)}render()}
async function addBlackout(ev){ev.preventDefault();const f=ev.target.elements;try{await api('POST','/api/blackouts',{label:f.label.value,from:f.from.value,to:f.to.value,team_id:f.team.value===''?null:+f.team.value,mode:f.mode.value})}catch(e){alert(e.message)}render()}
async function decide(el){const d=el.dataset.d;let note;if(d==='decline'){note=prompt('Why are you declining this? (the person will see it)');if(!note)return}
  try{await api('POST',`/api/approvals/${el.dataset.id}/decision`,{decision:d,note})}catch(e){alert(e.message)}render()}
const ALBL={'token.create':'Created API token','token.revoke':'Revoked API token','blackout.add':'Added blackout dates','blackout.remove':'Removed blackout dates','team.max_off':'Set team clash limit','user.add':'Added user','user.update':'Changed user','user.remove':'Removed user','user.password_reset':'Reset password','user.password_change':'Changed own password','user.entra_unlink':'Unlinked Microsoft account','user.entra_linked':'Microsoft account linked','team.create':'Created team','team.delete':'Deleted team','settings.change':'Changed setting','user.password_set_mfa_bypass':'Set a local password for a Microsoft user (skips MFA)','email.test':'Sent a test email','discord.set':'Saved Discord settings','discord.remove':'Removed Discord webhook','discord.test':'Sent a Discord test message','branding.name':'Changed application name','branding.logo_upload':'Uploaded logo','branding.logo_remove':'Removed logo'};
const adet=d=>{try{return Object.entries(JSON.parse(d)).map(([k,v])=>k.replace('_',' ')+': '+(Array.isArray(v)?(v.join(', ')||'none'):v)).join(' · ')}catch{return ''}};
function delTeam(id){const t=window._ts.find(x=>x.id===id);if(t&&confirm('Delete team '+t.name+'? Entries are kept.'))act('DELETE','/api/teams/'+id)}
async function saveDiscord(ev,id){ev.preventDefault();const el=ev.target.elements;try{await api('PUT','/api/discord/'+id,{url:el.url.value.trim(),events:{timeoff:el.ev_timeoff.checked,earned:el.ev_earned.checked,holiday:el.ev_holiday.checked,correction:el.ev_correction.checked},include_reason:el.reason.checked})}catch(e){alert(e.message)}render()}
async function saveName(ev){ev.preventDefault();try{await api('PUT','/api/branding/name',{name:ev.target.elements.appname.value});await loadBrand()}catch(e){alert(e.message)}render()}
async function uploadLogo(){const f=$('#logofile').files[0];if(!f){alert('Choose an image first');return}
  if(f.size>512*1024){alert('That image is larger than 512 KB');return}
  try{const r=await fetch('/api/branding/logo',{method:'PUT',headers:{'Content-Type':f.type||'application/octet-stream'},body:f});
    const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error||r.statusText);await loadBrand()}catch(e){alert(e.message)}render()}
async function removeLogo(){if(!confirm('Remove the logo?'))return;try{await api('DELETE','/api/branding/logo');await loadBrand()}catch(e){alert(e.message)}render()}
async function newTeam(ev){ev.preventDefault();err='';try{await api('POST','/api/teams',Object.fromEntries(new FormData(ev.target)))}catch(e){err=e.message}render()}
async function addUser(ev){ev.preventDefault();err='';const f=ev.target;
  try{await api('POST','/api/users',{email:f.elements.email.value,password:f.elements.password.value,...lvl(ev)})}catch(e){err=e.message}render()}
async function saveUser(ev,id){ev.preventDefault();try{await api('PUT',`/api/users/${id}/access`,lvl(ev));eu=null}catch(e){alert(e.message)}render()}
async function resetPw(id){const p=prompt('New password (10 to 72 characters)');if(p===null)return;
  const send=async c=>{const r=await fetch('/api/users/'+id+'/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:p,confirm_mfa_bypass:c})});return{s:r.status,j:await r.json().catch(()=>({}))}};
  let{s,j}=await send(false);
  if(s===409&&j.mfa_bypass){if(!confirm(j.error+'\n\nSet a local password anyway? This is recorded in the admin activity log.'))return;({s,j}=await send(true))}
  alert(s===200?'Password set':(j.error||'Something went wrong'));render()}
const ACT={
 saveMax:(e,v)=>saveMax(v,+e.dataset.id),addBlackout:(e,v)=>addBlackout(v),newToken:(e,v)=>newToken(v),delBlackout:e=>act('DELETE','/api/blackouts/'+e.dataset.id),decide:e=>decide(e),
 revokeTok:e=>{if(confirm('Revoke this token? Anything using it stops working.'))act('DELETE','/api/tokens/'+e.dataset.id)},hideTok:()=>{newTok=null;render()},
 copyTok:async e=>{const i=document.querySelector('#newtok');try{await navigator.clipboard.writeText(i.value);e.textContent='Copied ✓'}catch{i.select();e.textContent='Press Ctrl+C'}},
 setApp:e=>act('PUT','/api/settings',{require_earned_approval:e.checked}),
 save:(e,v)=>save(v,+e.dataset.uid),saveDiscord:(e,v)=>saveDiscord(v,+e.dataset.id),sendHol:(e,v)=>sendHol(v),saveName:(e,v)=>saveName(v),newTeam:(e,v)=>newTeam(v),localLogin:(e,v)=>localLogin(v),addUser:(e,v)=>addUser(v),saveUser:(e,v)=>saveUser(v,+e.dataset.id),
 sumUp:e=>sumUp(e),print:()=>window.print(),uploadLogo:()=>uploadLogo(),removeLogo:()=>removeLogo(),csvYear:()=>csvYear(),
 openHol:e=>{tab='holidays';hy=+e.dataset.year;hsel=e.dataset.date;hres=null;render()},holOpen:e=>{hsel=e.dataset.date;hres=null;render()},holClose:()=>{hsel=null;hres=null;render()},
 resetPw:e=>resetPw(+e.dataset.id),openP:e=>openP(+e.dataset.i),chpwMenu:()=>{menu=false;chpw()},menuToggle:()=>{menu=!menu;render()},
 logout:async()=>{try{await api('POST','/logout')}catch{}location.href='/'},
 unlinkMs:e=>{if(confirm('Unlink this person’s Microsoft account? The next Microsoft sign-in will link whichever account uses their email.'))act('POST','/api/users/'+e.dataset.id+'/unlink-entra')},
 rmUser:e=>{if(confirm('Remove this user? Their history is kept.'))act('DELETE','/api/users/'+e.dataset.id)},
 go:e=>go(e.dataset.tab),euCancel:()=>{eu=null;render()},euEdit:e=>{eu=+e.dataset.id;scrollTo(0,0);render()},
 emode:e=>{emode=e.dataset.m;render()},editCancel:()=>{editing=null;render()},editEntry:e=>{editing=+e.dataset.id;scrollTo({top:0,behavior:'smooth'});render()},
 delTeam:e=>delTeam(+e.dataset.id),del:e=>del(+e.dataset.uid,+e.dataset.id),backTeam:()=>{P=null;editing=null;render()},
 setYyr:e=>{yyr=+e.value;render()},setYsc:e=>{ysc=e.value;render()},typeChg:e=>typeChg(e.form),setTid:e=>{tid=+e.value;render()},setScope:e=>{scope=e.value;render()},
 levelChg:e=>{e.form.querySelector('.tg').style.display=e.value==='admin'?'none':''},setHy:e=>{hy=+e.value;hsel=null;hres=null;render()},setHtm:e=>{htm=+e.value;render()},setHdays:e=>{hdays=+e.value;render()},
 setNeg:e=>act('PUT','/api/settings',{allow_negative:e.checked}),
 copyMsg:async e=>{const ta=document.querySelector('#m textarea[name=msg]');try{await navigator.clipboard.writeText(ta.value);e.textContent='Copied ✓'}catch{ta.select();e.textContent='Press Ctrl+C to copy'}},
 discordTest:async e=>{e.disabled=true;try{await api('POST','/api/discord/'+e.dataset.id+'/test');alert('Test message sent. Check the Discord channel.')}catch(x){alert(x.message)}e.disabled=false;render()},
 discordRemove:e=>{if(confirm('Remove the Discord webhook for this team?'))act('DELETE','/api/discord/'+e.dataset.id)},
 smtpTest:async e=>{e.disabled=true;try{const r=await api('POST','/api/email/test');alert('Test email sent to '+r.to)}catch(x){alert(x.message)}e.disabled=false;render()}};
for(const ty of['click','change','input','submit'])document.addEventListener(ty,ev=>{const el=ev.target&&ev.target.closest&&ev.target.closest('[data-'+ty+']'),k=el&&el.dataset[ty],fn=k&&Object.hasOwn(ACT,k)&&ACT[k];if(typeof fn==='function')fn(el,ev)});
boot();
