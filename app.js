'use strict';

/* ---------- 基础工具 ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const KEY = 'bodytrack_state_v1';
const DB_NAME = 'bodytrack_photos';
const DB_STORE = 'photos';
const todayStr = (d = new Date()) => {
  const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset());
  return x.toISOString().slice(0, 10);
};
const nowLocalInput = () => {
  const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};
const fmtDate = s => {
  const d = new Date(s.length <= 10 ? s + 'T00:00:00' : s);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
};
const fmtDateTime = s => {
  const d = new Date(s);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const num = (v, digits = 1) => Number.isFinite(+v) ? (+v).toFixed(digits) : '—';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dayDiff = (a, b) => Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000);
const addDays = (dateStr, n) => { const d = new Date(dateStr + 'T00:00:00'); d.setDate(d.getDate() + n); return todayStr(d); };

const defaults = {
  version: 1,
  profile: { name:'', gender:'male', age:'', height:'', weight:'', goalWeight:'', goal:'fatloss', level:'beginner', activity:'light' },
  weights: [], measures: [], meals: [],
  ai: { baseUrl:'https://api.openai.com/v1', apiKey:'', model:'gpt-4o-mini', enabled:'off' }
};
let state = loadState();
let currentRange = 'all';
let mealFilter = 'all';
let editingMealId = null;
let pendingPhoto = null;
let objectUrls = new Map();

function loadState() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(defaults);
    const saved = JSON.parse(raw);
    return {
      ...structuredClone(defaults), ...saved,
      profile:{...defaults.profile,...(saved.profile||{})},
      ai:{...defaults.ai,...(saved.ai||{})},
      weights:Array.isArray(saved.weights)?saved.weights:[],
      measures:Array.isArray(saved.measures)?saved.measures:[],
      meals:Array.isArray(saved.meals)?saved.meals:[]
    };
  } catch(e) { console.warn(e); return structuredClone(defaults); }
}
function saveState() { localStorage.setItem(KEY, JSON.stringify(state)); }
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('#toastStack').appendChild(el);
  setTimeout(() => el.remove(), 3300);
}
function showLoading(text) { $('#loadingText').textContent = text; const o=$('#loadingOverlay'); o.hidden=false; o.style.display='grid'; }
function hideLoading() { const o=$('#loadingOverlay'); o.hidden=true; o.style.display='none'; }

/* ---------- IndexedDB 照片 ---------- */
function db() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(DB_STORE)) d.createObjectStore(DB_STORE, {keyPath:'id'});
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function photoPut(rec) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(DB_STORE,'readwrite');
    tx.objectStore(DB_STORE).put(rec);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
async function photoGet(id) {
  if (objectUrls.has(id)) return objectUrls.get(id);
  const d = await db();
  const rec = await new Promise((res, rej) => {
    const rq = d.transaction(DB_STORE,'readonly').objectStore(DB_STORE).get(id);
    rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
  });
  if (!rec) return null;
  const url = URL.createObjectURL(rec.blob);
  objectUrls.set(id, url);
  return url;
}
async function photoDelete(id) {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(DB_STORE,'readwrite');
    tx.objectStore(DB_STORE).delete(id);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
async function photoAll() {
  const d = await db();
  return new Promise((res, rej) => {
    const rq = d.transaction(DB_STORE,'readonly').objectStore(DB_STORE).getAll();
    rq.onsuccess = () => res(rq.result || []); rq.onerror = () => rej(rq.error);
  });
}
async function photoClear() {
  const d = await db();
  return new Promise((res, rej) => {
    const tx = d.transaction(DB_STORE,'readwrite');
    tx.objectStore(DB_STORE).clear();
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}

/* ---------- 数据读取 ---------- */
const sortedWeights = () => [...state.weights].sort((a,b)=>a.date.localeCompare(b.date));
const latestWeight = () => sortedWeights().at(-1) || null;
const sortedMeasures = () => [...state.measures].sort((a,b)=>a.date.localeCompare(b.date));
const sortedMeals = () => [...state.meals].sort((a,b)=>(b.time||'').localeCompare(a.time||''));
const mealTypeNames = {breakfast:'早餐',lunch:'午餐',dinner:'晚餐',snack:'加餐'};
const goalNames = {fatloss:'减脂塑形',muscle:'增肌强壮',recomp:'减脂增肌同步',maintain:'维持体态'};
const activityNames = {sedentary:'久坐',light:'轻活动',moderate:'中等活动',active:'高活动'};

/* ---------- 导航 ---------- */
function navigate(view) {
  $$('.view').forEach(v=>v.classList.toggle('active', v.id === `view-${view}`));
  $$('.nav-item').forEach(b=>b.classList.toggle('active', b.dataset.view === view));
  const titles = {dashboard:'总览', weight:'体重趋势', diet:'饮食拍照', plan:'训练与建议', settings:'我的资料'};
  $('#pageTitle').textContent = view==='dashboard' ? `早上好${state.profile.name?`，${esc(state.profile.name)}`:''}，准备好记录今天了吗？` : titles[view];
  $('#sidebar').classList.remove('open');
  window.scrollTo({top:0,behavior:'smooth'});
  if (view==='weight') setTimeout(()=>renderWeightView(),50);
  if (view==='plan') renderPlan();
  if (view==='diet') renderMeals();
}
$$('.nav-item').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.view)));
$$('[data-go]').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.go)));
$('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
document.addEventListener('click',e=>{
  if(innerWidth<=1050 && $('#sidebar').classList.contains('open') && !$('#sidebar').contains(e.target) && !$('#menuBtn').contains(e.target)) $('#sidebar').classList.remove('open');
});

/* ---------- 总览 ---------- */
function renderDashboard() {
  const ws = sortedWeights();
  const latest = ws.at(-1);
  $('#dashWeight').textContent = latest ? num(latest.weight) : '—';
  $('#dashWeightDelta').textContent = latest ? `记录于 ${fmtDate(latest.date)} · 目标 ${state.profile.goalWeight||'未设置'} kg` : '添加第一条体重记录后开始追踪';

  let pct = 0;
  const p = state.profile;
  if (latest && +p.goalWeight && +ws[0]) {
    const start = +p.weight || +ws[0].weight, goal = +p.goalWeight, now = +latest.weight;
    if(start!==goal)pct = clamp((start-now)/(start-goal)*100,0,100);
    else if(now===goal)pct=100;
  } else if (latest && +p.goalWeight && +latest.weight === +p.goalWeight) pct = 100;
  $('#goalPercent').textContent = `${Math.round(pct)}%`;
  $('#goalRing').style.strokeDashoffset = String(314 - 3.14*pct);

  let delta7 = null;
  if (ws.length) {
    const targetDate = addDays(ws.at(-1).date,-7);
    const prior = [...ws].reverse().find(x=>x.date<=targetDate);
    if (prior) delta7 = +latest.weight - +prior.weight;
  }
  $('#weekDelta').textContent = delta7===null?'—':`${delta7>0?'+':''}${num(delta7)} kg`;
  $('#weekDelta').className = delta7===null?'':delta7>0.05?'up':'down';

  const mealsToday = state.meals.filter(m=>(m.time||'').slice(0,10)===todayStr());
  $('#todayMeals').textContent = `${mealsToday.length} 餐`;
  const cals = mealsToday.reduce((s,m)=>s+(+m.calories||0),0);
  $('#todayCalories').textContent = cals?`约 ${Math.round(cals)} kcal`:'尚未记录热量';
  $('#streakDays').textContent = `${calcStreak()} 天`;
  drawMiniChart();
  renderDashboardAdvice();
  renderTimeline();
}
function calcStreak() {
  const days = new Set([
    ...state.weights.map(x=>x.date),
    ...state.measures.map(x=>x.date),
    ...state.meals.map(x=>(x.time||'').slice(0,10))
  ]);
  let cursor = todayStr();
  if (!days.has(cursor)) cursor = addDays(cursor,-1);
  let n=0;
  while(days.has(cursor)){ n++; cursor=addDays(cursor,-1); }
  return n;
}
function renderTimeline() {
  const items = [
    ...state.weights.map(x=>({kind:'weight',date:x.date,time:x.date,title:`体重 ${num(x.weight)} kg`,sub:x.note||'身体记录'})),
    ...state.measures.map(x=>({kind:'measure',date:x.date,time:x.date,title:'围度数据已更新',sub:[x.waist&&`腰围 ${x.waist}cm`,x.chest&&`胸围 ${x.chest}cm`,x.hips&&`臀围 ${x.hips}cm`].filter(Boolean).join(' · ')||'身体围度'})),
    ...state.meals.map(x=>({kind:'meal',date:(x.time||'').slice(0,10),time:x.time,title:`${mealTypeNames[x.type]||'餐食'} · ${x.calories?Math.round(x.calories)+' kcal':'已记录'}`,sub:x.foods||x.note||'饮食照片'}))
  ].sort((a,b)=>(b.time||'').localeCompare(a.time||'')).slice(0,7);
  const box = $('#recentTimeline');
  if (!items.length) { box.innerHTML='<div class="empty-state">还没有记录。从今天的体重、围度或一餐饭开始吧。</div>'; return; }
  const icons={weight:'⚖',measure:'↕',meal:'◉'};
  const colors={weight:'#e6f4ec',measure:'#eaf1ff',meal:'#fff1df'};
  box.innerHTML = items.map(i=>`
    <div class="timeline-item">
      <div class="timeline-icon" style="background:${colors[i.kind]}">${icons[i.kind]}</div>
      <div><b>${esc(i.title)}</b><p>${esc(i.sub)}</p></div>
      <time>${fmtDateTime(i.time)}</time>
    </div>`).join('');
}
function getAdviceBundle() {
  const p=state.profile, latest=latestWeight(), meals=state.meals.slice().sort((a,b)=>(b.time||'').localeCompare(a.time||''));
  const todayMeals=meals.filter(m=>(m.time||'').slice(0,10)===todayStr());
  const advice=[];
  if(!latest) advice.push({icon:'⚖',title:'先建立体重基线',text:'今天晨起空腹称一次体重。尽量固定时间、衣着与状态，连续 7 天的数据比单次数字更有意义。'});
  else {
    const ws=sortedWeights(); const w=+latest.weight;
    const old=ws.find(x=>dayDiff(latest.date,x.date)>=28);
    const monthly=old?w-(+old.weight):null;
    if(monthly!==null && Math.abs(monthly)>0.1) advice.push({icon:'📈',title:`近一个月${monthly<0?'下降':'上升'} ${Math.abs(monthly).toFixed(1)} kg`,text:monthly<0?'节奏健康，继续以力量、蛋白质和睡眠保护肌肉。若连续两周快速下降，建议适当提高热量。':'变化可能是水分或热量盈余。先连续记录一周；若持续上升且非增肌目标，可减少含糖饮料与加餐。'});
    if(p.goal==='fatloss' && todayMeals.length<2) advice.push({icon:'🍽',title:'别让饮食记录出现空窗',text:'今天已记录 '+todayMeals.length+' 餐。优先补充蔬菜、优质蛋白和主食，不要为了“省热量”跳过正餐。'});
    if(todayMeals.some(m=>+m.calories>900)) advice.push({icon:'⚖',title:'有一餐能量较集中',text:'单餐估算超过 900 kcal 不代表失败。下一餐选择高纤维蔬菜与瘦蛋白，当天总摄入仍可保持合理。'});
  }
  if(state.meals.length>=3) {
    const recent=state.meals.slice().sort((a,b)=>(b.time||'').localeCompare(a.time||'')).slice(0,7);
    const protein=recent.reduce((s,m)=>s+(+m.protein||0),0)/Math.max(1,recent.length);
    if(protein<35) advice.push({icon:'🥩',title:'蛋白质摄入可再提高',text:'近期平均每餐蛋白约 '+Math.round(protein)+' g。每餐可加入鸡蛋、鱼虾、鸡胸、瘦牛肉、豆制品或低脂奶。'});
  } else advice.push({icon:'◉',title:'拍下下一餐',text:'照片会自动估算食物类别、份量与热量区间，帮助你发现真正影响体重的饮食模式。'});
  if(!p.height||!p.age) advice.push({icon:'👤',title:'完善身体资料',text:'填写年龄、身高和训练经验，可计算更合适的热量、蛋白质和训练量。'});
  return advice.slice(0,3);
}
function renderDashboardAdvice() {
  const list=getAdviceBundle();
  $('#adviceTitle').textContent=list[0]?.title||'先建立你的基线';
  $('#dashboardAdvice').innerHTML=list.map(a=>`<div class="advice-item"><div class="advice-icon">${a.icon}</div><div><b>${esc(a.title)}</b><p>${esc(a.text)}</p></div></div>`).join('');
}

/* ---------- 图表 ---------- */
function setupCanvas(canvas) {
  const rect=canvas.getBoundingClientRect();
  const dpr=Math.min(2,devicePixelRatio||1);
  canvas.width=Math.max(1,Math.round(rect.width*dpr));
  canvas.height=Math.max(1,Math.round(rect.height*dpr));
  const ctx=canvas.getContext('2d');
  ctx.setTransform(dpr,0,0,dpr,0,0);
  return {ctx,w:rect.width,h:rect.height};
}
function lineChart(canvas, series, opts={}) {
  if(!canvas || !canvas.offsetParent) return;
  const {ctx,w,h}=setupCanvas(canvas);
  ctx.clearRect(0,0,w,h);
  const all=series.flatMap(s=>s.data.map(p=>p.y)).filter(Number.isFinite);
  if(!all.length) return;
  let min=Math.min(...all), max=Math.max(...all);
  if(max-min<1){min-=1;max+=1}else{const pad0=(max-min)*.15;min-=pad0;max+=pad0}
  const pad={l:opts.compact?38:46,r:opts.compact?12:42,t:17,b:31};
  const X=i=>pad.l+(w-pad.l-pad.r)*(series[0].data.length<2?0:i/(series[0].data.length-1));
  const Y=(v,which=0)=>{const lo=which===1&&opts.dual?opts.min2:min,hi=which===1&&opts.dual?opts.max2:max;return pad.t+(h-pad.t-pad.b)*(1-(v-lo)/(hi-lo))};
  ctx.strokeStyle='#e8eeea';ctx.lineWidth=1;ctx.fillStyle='#97a39d';ctx.font='10px Inter, sans-serif';ctx.textAlign='right';
  for(let i=0;i<=4;i++){
    const y=pad.t+(h-pad.t-pad.b)*i/4;ctx.beginPath();ctx.moveTo(pad.l,y);ctx.lineTo(w-pad.r,y);ctx.stroke();
    const v=max-(max-min)*i/4;ctx.fillText(opts.formatY?opts.formatY(v):v.toFixed(1),pad.l-7,y+3);
  }
  const labels=series[0].data.map(p=>p.x);
  const step=Math.max(1,Math.ceil(labels.length/(w<500?4:7)));
  ctx.textAlign='center';ctx.fillStyle='#98a39e';
  labels.forEach((x,i)=>{if(i%step===0||i===labels.length-1){ctx.fillText(fmtDate(x),X(i),h-8)}});
  series.forEach((s,si)=>{
    if(!s.data.length)return;
    ctx.strokeStyle=s.color;ctx.lineWidth=si===0?2.5:2;ctx.lineJoin='round';ctx.lineCap='round';
    if(s.dashed)ctx.setLineDash([5,5]);else ctx.setLineDash([]);
    ctx.beginPath();
    s.data.forEach((p,i)=>{const y=Y(p.y,si);i?ctx.lineTo(X(i),y):ctx.moveTo(X(i),y)});
    ctx.stroke();ctx.setLineDash([]);
    if(opts.fill&&si===0){
      ctx.lineTo(X(s.data.length-1),h-pad.b);ctx.lineTo(X(0),h-pad.b);ctx.closePath();
      const g=ctx.createLinearGradient(0,pad.t,0,h-pad.b);g.addColorStop(0,'rgba(47,147,107,.22)');g.addColorStop(1,'rgba(47,147,107,0)');ctx.fillStyle=g;ctx.fill();
    }
    s.data.forEach((p,i)=>{if(s.data.length<18||i===s.data.length-1){ctx.fillStyle='#fff';ctx.strokeStyle=s.color;ctx.lineWidth=2;ctx.beginPath();ctx.arc(X(i),Y(p.y,si),3.5,0,Math.PI*2);ctx.fill();ctx.stroke()}});
  });
}
function drawMiniChart() {
  const ws=sortedWeights().slice(-30);
  const empty=$('#miniEmpty'); empty.style.display=ws.length?'none':'grid';
  if(ws.length) lineChart($('#miniChart'),[{data:ws.map(w=>({x:w.date,y:+w.weight})),color:'#2f936b'}],{compact:true,fill:true});
}

function drawWeightChart() {
  const ws=rangeWeights(), ms=rangeMeasures();
  $('#weightEmpty').style.display=ws.length?'none':'grid';
  if(!ws.length)return;
  const series=[{data:ws.map(w=>({x:w.date,y:+w.weight})),color:'#1f6b4f'}];
  const waistMap=new Map(ms.map(m=>[m.date,m.waist]));
  const waistData=ws.filter(w=>waistMap.has(w.date)).map(w=>({x:w.date,y:+waistMap.get(w.date)}));
  if(waistData.length>1)series.push({data:waistData,color:'#4e88e7',dashed:true});
  let opts={fill:true};
  if(series.length===2){
    const vals=series[1].data.map(x=>x.y);
    opts={...opts,dual:true,min2:Math.min(...vals)-2,max2:Math.max(...vals)+2,formatY:v=>v.toFixed(0)};
  }
  lineChart($('#weightChart'),series,opts);
}
function rangeWeights(){
  if(currentRange==='all')return sortedWeights();
  const last=sortedWeights().at(-1)?.date||todayStr();
  return sortedWeights().filter(w=>dayDiff(last,w.date)<=+currentRange);
}
function rangeMeasures(){
  if(currentRange==='all')return sortedMeasures();
  const last=sortedWeights().at(-1)?.date||todayStr();
  return sortedMeasures().filter(m=>dayDiff(last,m.date)<=+currentRange);
}
window.addEventListener('resize',()=>{drawMiniChart();drawWeightChart()});

/* ---------- 体重视图 ---------- */
function renderWeightView() {
  const ws=rangeWeights(), latest=ws.at(-1), all=sortedWeights();
  const first=ws[0], prior=[...all].reverse().find(x=>latest&&x.date<latest.date);
  const goal=state.profile.goalWeight?+state.profile.goalWeight:null;
  const bmi=(latest&&state.profile.height)?(+latest.weight)/Math.pow(+state.profile.height/100,2):null;
  const avg7=(()=>{if(!latest)return null;const from=addDays(latest.date,-7);const a=ws.filter(x=>x.date>=from);return a.length?a.reduce((s,x)=>s+(+x.weight),0)/a.length:null})();
  $('#weightMetrics').innerHTML=[
    ['区间起点',first?num(first.weight)+' kg':'—',first?fmtDate(first.date):'尚无记录'],
    ['最新体重',latest?num(latest.weight)+' kg':'—',latest?fmtDate(latest.date):'尚无记录'],
    ['区间变化',latest&&first?(latest.weight-first.weight>0?'+':'')+num(latest.weight-first.weight)+' kg':'—',latest&&prior?`较上次 ${latest.weight-prior.weight>0?'+':''}${num(latest.weight-prior.weight)} kg`:'等待更多数据'],
    ['身体指标',bmi?`BMI ${bmi.toFixed(1)}`:'—',avg7?`近7天均值 ${num(avg7)} kg`:'目标 '+(goal?goal+' kg':'未设置')]
  ].map(x=>`<div class="metric-card"><span>${x[0]}</span><strong>${x[1]}</strong><small>${x[2]}</small></div>`).join('');
  drawWeightChart();
  renderWeightTable();
}
function renderWeightTable() {
  const rows=[...state.weights].sort((a,b)=>b.date.localeCompare(a.date));
  const tbody=$('#weightTable');
  if(!rows.length){tbody.innerHTML='<tr><td colspan="7" style="text-align:center;color:#98a39e;padding:35px">暂无记录</td></tr>';return}
  const asc=sortedWeights();
  tbody.innerHTML=rows.map(w=>{
    const idx=asc.findIndex(x=>x.id===w.id);
    const prev=idx>0?asc[idx-1]:null;
    const diff=prev?(+w.weight-+prev.weight):null;
    return `<tr><td>${fmtDate(w.date)}</td><td><b>${num(w.weight)} kg</b></td><td class="${diff>0?'up':diff<0?'down':''}">${diff===null?'—':(diff>0?'+':'')+num(diff)+' kg'}</td><td>${w.waist?num(w.waist)+' cm':'—'}</td><td>${w.bodyFat?num(w.bodyFat)+'%':'—'}</td><td>${esc(w.note||'—')}</td><td><button class="row-delete" data-del-weight="${w.id}">删除</button></td></tr>`;
  }).join('');
  $$('[data-del-weight]').forEach(b=>b.onclick=()=>{
    if(!confirm('删除这条体重记录？'))return;
    state.weights=state.weights.filter(x=>x.id!==b.dataset.delWeight);saveState();renderAll();toast('记录已删除');
  });
}
$$('#rangeSegment button').forEach(b=>b.onclick=()=>{$$('#rangeSegment button').forEach(x=>x.classList.remove('active'));b.classList.add('active');currentRange=b.dataset.range;renderWeightView()});
$('#clearWeightBtn').onclick=()=>{if(confirm('仅保留最近 90 天的体重记录？旧记录将被删除。')){const cutoff=addDays(todayStr(),-90);state.weights=state.weights.filter(x=>x.date>=cutoff);saveState();renderAll();toast('旧记录已清理')}};

/* ---------- 体重/围度弹窗 ---------- */
function openWeightDialog(){
  const f=$('#weightForm');f.reset();f.date.value=todayStr();
  const latest=latestWeight();if(latest)f.weight.value=latest.weight;
  $('#weightDialog').showModal();
}
$('#quickWeightBtn').onclick=openWeightDialog;$('#addWeightBtn').onclick=openWeightDialog;$('#avatarBtn').onclick=()=>navigate('settings');
$('#saveWeightBtn').onclick=e=>{
  e.preventDefault();
  const f=$('#weightForm');if(!f.reportValidity())return;
  const d=Object.fromEntries(new FormData(f));
  const rec={id:uid(),date:d.date,weight:+d.weight,waist:d.waist?+d.waist:null,bodyFat:d.bodyFat?+d.bodyFat:null,note:d.note.trim()};
  const idx=state.weights.findIndex(x=>x.date===rec.date);
  if(idx>=0){if(!confirm('当天已有记录，是否覆盖？'))return;rec.id=state.weights[idx].id;state.weights[idx]=rec}else state.weights.push(rec);
  if(state.profile.name||state.profile.height)state.profile.weight=rec.weight;
  saveState();$('#weightDialog').close();renderAll();toast('体重记录已保存');
};
function openMeasureDialog(){const f=$('#measureForm');f.reset();f.date.value=todayStr();const m=sortedMeasures().at(-1);if(m)['chest','waist','hips','thigh','arm'].forEach(k=>f[k].value=m[k]??'');$('#measureDialog').showModal()}
$('#quickMeasureBtn').onclick=openMeasureDialog;
$('#measureForm').addEventListener('submit',e=>{
  if(e.submitter?.value==='cancel')return;
  e.preventDefault();const f=$('#measureForm');if(!f.reportValidity())return;
  const d=Object.fromEntries(new FormData(f));
  const rec={id:uid(),date:d.date,chest:d.chest?+d.chest:null,waist:d.waist?+d.waist:null,hips:d.hips?+d.hips:null,thigh:d.thigh?+d.thigh:null,arm:d.arm?+d.arm:null,note:d.note.trim()};
  const idx=state.measures.findIndex(x=>x.date===rec.date);
  if(idx>=0)rec.id=state.measures[idx].id;
  if(idx>=0)state.measures[idx]=rec;else state.measures.push(rec);
  saveState();$('#measureDialog').close();renderAll();toast('围度记录已保存');
});

/* ---------- 饮食照片 ---------- */
async function compressImage(file,max=1200,quality=.82){
  const bitmap=await createImageBitmap(file);
  const scale=Math.min(1,max/Math.max(bitmap.width,bitmap.height));
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
  canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
  const blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',quality));
  return {blob,width:canvas.width,height:canvas.height,dataUrl:canvas.toDataURL('image/jpeg',quality)};
}
async function handleMealFile(file){
  if(!file)return;
  if(!file.type.startsWith('image/')){toast('请选择图片文件','error');return}
  showLoading('正在压缩照片…');
  try{
    const c=await compressImage(file);
    pendingPhoto={id:uid(),blob:c.blob,dataUrl:c.dataUrl};
    $('#mealPreview').src=c.dataUrl;$('#mealImageBox').classList.add('has-image');
    hideLoading();
    openMealDialog(null);
    await analyzeCurrentMeal();
  }catch(err){hideLoading();console.error(err);toast('无法读取照片','error')}
}
$('#mealFile').addEventListener('change',e=>{handleMealFile(e.target.files[0]);e.target.value=''});
$('#captureMealBtn').onclick=()=>$('#mealFile').click();
$('#replaceImageBtn').onclick=()=>$('#mealFile').click();
$('#quickPhotoBtn').onclick=()=>{$('#mealFile').click()};

function colorStats(file){
  return new Promise((resolve,reject)=>{
    const img=new Image(),url=URL.createObjectURL(file);
    img.onload=()=>{
      const c=document.createElement('canvas'),size=96;c.width=size;c.height=size;
      const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,size,size);
      const data=ctx.getImageData(0,0,size,size).data;URL.revokeObjectURL(url);
      let n=0,r=0,g=0,b=0,green=0,red=0,yellow=0,white=0,brown=0,dark=0,colorful=0;
      for(let i=0;i<data.length;i+=4){
        const R=data[i],G=data[i+1],B=data[i+2];n++;r+=R;g+=G;b+=B;
        const mx=Math.max(R,G,B),mn=Math.min(R,G,B),d=mx-mn,s=mx?d/mx:0,hue=rgbHue(R,G,B);
        if(G>R*1.08&&G>B*1.08&&s>.12)green++;
        if(R>G*1.2&&R>B*1.15&&s>.2)red++;
        if(hue>35&&hue<70&&s>.25)yellow++;
        if(mx>185&&s<.18)white++;
        if(hue>15&&hue<45&&s>.18&&mx<210)brown++;
        if(mx<85)dark++;
        if(s>.28)colorful++;
      }
      resolve({avg:[r/n,g/n,b/n],ratios:{green:green/n,red:red/n,yellow:yellow/n,white:white/n,brown:brown/n,dark:dark/n,colorful:colorful/n}});
    };
    img.onerror=reject;img.src=url;
  });
}
function rgbHue(r,g,b){
  const mx=Math.max(r,g,b),mn=Math.min(r,g,b),d=mx-mn;
  if(!d)return 0;let h;
  if(mx===r)h=((g-b)/d)%6;else if(mx===g)h=(b-r)/d+2;else h=(r-g)/d+4;
  return (h*60+360)%360;
}
function localAnalyze(file,mealType='lunch'){
  return colorStats(file).then(st=>{
    const r=st.ratios, tags=[], foods=[], category=[];
    if(r.green>.12){tags.push('绿色蔬菜');foods.push('绿叶菜/西兰花');category.push('蔬菜');}
    if(r.red>.09){tags.push('红色食材');foods.push('番茄/红椒/瘦肉');category.push('蔬菜');}
    if(r.brown>.12){tags.push('煎烤/肉类');foods.push('肉类/豆制品');category.push('蛋白质');}
    if(r.yellow>.10){tags.push('谷物或蛋类');foods.push('米饭/玉米/鸡蛋');category.push('主食');}
    if(r.white>.18){tags.push('乳制品或主食');foods.push('米饭/奶制品');category.push('主食');}
    if(r.dark>.09){tags.push('深色酱汁');foods.push('酱汁/深色烹饪');}
    if(r.colorful>.35)tags.push('食材较丰富');
    if(!tags.length){tags.push('混合餐食');foods.push('多种食材');category.push('混合');}
    const base={breakfast:430,lunch:650,dinner:680,snack:240}[mealType]||600;
    const portion={small:.78,medium:1,large:1.28}[$('#mealForm').portion?.value||'medium'];
    const proteinBase=category.includes('蛋白质')?28:category.includes('蔬菜')?16:22;
    return {
      title:'本地图像启发式分析',source:'local',
      tags:[...new Set(tags)].slice(0,5),foods:[...new Set(foods)].slice(0,4),
      calories:Math.round(base*portion/10)*10,protein:Math.round(proteinBase*portion),
      carbs:mealType==='snack'?Math.round(24*portion):Math.round(65*portion),
      fat:Math.round(18*portion),confidence:'中等',
      note:'根据主色调、饱和度与常见食材组合估算。油脂、隐藏酱汁和真实份量会造成明显误差。'
    };
  });
}
async function remoteAnalyze(file){
  const a=state.ai;
  if(a.enabled!=='on'||!a.apiKey)throw new Error('未配置外部 AI');
  const base=a.baseUrl.replace(/\/+$/,'');
  const prompt='你是营养分析助手。分析这张食物照片，只返回严格JSON，不要Markdown。格式：{"foods":[""],"tags":[""],"calories":数字,"protein":数字,"carbs":数字,"fat":数字,"confidence":"低/中/高","note":"60字内中文说明"}。估算整份餐食，不要给医疗建议。';
  const res=await fetch(`${base}/chat/completions`,{
    method:'POST',
    headers:{'Content-Type':'application/json','Authorization':`Bearer ${a.apiKey}`},
    body:JSON.stringify({model:a.model||'gpt-4o-mini',messages:[{role:'user',content:[{type:'text',text:prompt},{type:'image_url',image_url:{url:file.dataUrl}}]}],temperature:0.2})
  });
  if(!res.ok)throw new Error(`视觉接口错误 ${res.status}`);
  const json=await res.json();
  let text=json.choices?.[0]?.message?.content||'';
  text=text.replace(/^```json|```$/gm,'').trim();
  const start=text.indexOf('{'),end=text.lastIndexOf('}');
  if(start<0||end<0)throw new Error('视觉模型未返回有效 JSON');
  const x=JSON.parse(text.slice(start,end+1));
  return {title:'外部视觉模型分析',source:'remote',tags:x.tags||[],foods:x.foods||[],calories:+x.calories||0,protein:+x.protein||0,carbs:+x.carbs||0,fat:+x.fat||0,confidence:x.confidence||'中等',note:x.note||'由外部视觉模型估算'};
}
async function analyzeCurrentMeal(){
  if(!pendingPhoto){renderAnalysis({title:'暂无照片',source:'none',tags:[],foods:[],note:'可手动填写主要食物和热量。'});return}
  $('#analysisTitle').textContent='正在识别…';$('#analysisStatus').textContent='分析中';
  $('#analysisTags').innerHTML='<span class="muted">请稍候</span>';$('#analysisResult').textContent='';
  try{
    let result;
    if(state.ai.enabled==='on'&&state.ai.apiKey){
      showLoading('正在连接视觉模型分析这一餐…');
      try{result=await remoteAnalyze(pendingPhoto)}catch(err){console.warn(err);toast('外部模型不可用，已切换本地分析');result=await localAnalyze(pendingPhoto.blob,$('#mealForm').type.value)}
      hideLoading();
    } else result=await localAnalyze(pendingPhoto.blob,$('#mealForm').type.value);
    renderAnalysis(result);
    const f=$('#mealForm');
    if(!f.calories.value)f.calories.value=result.calories||'';
    if(!f.protein.value)f.protein.value=result.protein||'';
    if(!f.carbs.value)f.carbs.value=result.carbs||'';
    if(!f.fat.value)f.fat.value=result.fat||'';
    if(!f.foods.value)f.foods.value=(result.foods||[]).join('、');
  }catch(err){hideLoading();console.error(err);renderAnalysis({title:'分析失败',source:'error',tags:[],foods:[],note:'可以手动填写这一餐的内容。'});toast('照片分析失败','error')}
}
function renderAnalysis(x){
  $('#analysisTitle').textContent=x.title||'分析完成';
  $('#analysisStatus').textContent=x.source==='remote'?'外部 AI':x.source==='local'?'本地模式':'手动';
  $('#analysisTags').innerHTML=(x.tags||[]).length?x.tags.map(t=>`<span>${esc(t)}</span>`).join(''):'<span class="muted">未识别到明确类别</span>';
  const macros=(x.calories||x.protein)?`<strong>约 ${Math.round(x.calories||0)} kcal</strong> · 蛋白 ${Math.round(x.protein||0)}g · 碳水 ${Math.round(x.carbs||0)}g · 脂肪 ${Math.round(x.fat||0)}g`:'';
  $('#analysisResult').innerHTML=`${macros}${macros?'<br>':''}${x.note?esc(x.note):''}${x.confidence?`<br>置信度：${esc(x.confidence)}`:''}`;
}
function openMealDialog(meal=null){
  editingMealId=meal?.id||null;
  const f=$('#mealForm');f.reset();
  $('#mealDialogTitle').textContent=meal?'编辑餐食':'分析这一餐';
  $('#deleteMealBtn').hidden=!meal;
  f.time.value=meal?.time||nowLocalInput();
  if(meal){
    ['type','portion','calories','protein','carbs','fat','foods','note'].forEach(k=>f[k].value=meal[k]??'');
    if(meal.photoId)photoGet(meal.photoId).then(url=>{if(url){$('#mealPreview').src=url;$('#mealImageBox').classList.add('has-image')}});
    renderAnalysis({title:meal.analysisTitle||'已保存的分析',source:meal.analysisSource||'none',tags:meal.tags||[],foods:meal.foods?[meal.foods]:[],calories:meal.calories,protein:meal.protein,carbs:meal.carbs,fat:meal.fat,note:meal.analysisNote||'手动编辑记录。'});
  }else{
    f.calories.value='';f.protein.value='';f.carbs.value='';f.fat.value='';f.foods.value='';f.note.value='';
    if(pendingPhoto){$('#mealPreview').src=pendingPhoto.dataUrl;$('#mealImageBox').classList.add('has-image');renderAnalysis({title:'准备分析',source:'local',tags:[],foods:[],note:'正在准备…'})}
    else{$('#mealImageBox').classList.remove('has-image');renderAnalysis({title:'手动记录模式',source:'none',tags:[],foods:[],note:'可随时添加照片，或直接填写食物与热量。'})}
  }
  $('#mealDialog').showModal();
}
$('#textMealBtn').onclick=()=>{pendingPhoto=null;openMealDialog()};
$('#saveMealBtn').onclick=async e=>{
  e.preventDefault();const f=$('#mealForm');if(!f.reportValidity())return;
  const d=Object.fromEntries(new FormData(f));
  const existing=state.meals.find(x=>x.id===editingMealId);
  const photoId=existing?.photoId||null;
  showLoading('正在保存餐食…');
  try{
    if(pendingPhoto){
      await photoPut({id:pendingPhoto.id,blob:pendingPhoto.blob,createdAt:Date.now()});
      if(existing?.photoId&&existing.photoId!==pendingPhoto.id)await photoDelete(existing.photoId).catch(()=>{});
    }
    const rec={id:existing?.id||uid(),type:d.type,time:d.time,portion:d.portion,calories:+d.calories||null,protein:+d.protein||null,carbs:+d.carbs||null,fat:+d.fat||null,foods:d.foods.trim(),note:d.note.trim(),photoId:pendingPhoto?.id||photoId,analysisTitle:$('#analysisTitle').textContent,analysisSource:$('#analysisStatus').textContent.includes('外部')?'remote':$('#analysisStatus').textContent.includes('本地')?'local':'none',tags:$$('#analysisTags span').map(x=>x.textContent).filter(x=>x!=='手动'),analysisNote:$('#analysisResult').textContent.trim()};
    if(existing)state.meals[state.meals.indexOf(existing)]=rec;else state.meals.push(rec);
    saveState();pendingPhoto=null;$('#mealDialog').close();hideLoading();renderAll();toast('餐食已保存');
  }catch(err){hideLoading();console.error(err);toast('保存失败：'+err.message,'error')}
};
$('#deleteMealBtn').onclick=async()=>{
  if(!editingMealId||!confirm('删除这条餐食记录及照片？'))return;
  const m=state.meals.find(x=>x.id===editingMealId);
  if(m?.photoId)await photoDelete(m.photoId).catch(()=>{});
  state.meals=state.meals.filter(x=>x.id!==editingMealId);saveState();$('#mealDialog').close();renderAll();toast('餐食已删除');
};
$$('#mealFilter button').forEach(b=>b.onclick=()=>{$$('#mealFilter button').forEach(x=>x.classList.remove('active'));b.classList.add('active');mealFilter=b.dataset.filter;renderMeals()});

async function renderMeals(){
  const list=sortedMeals().filter(m=>mealFilter==='all'||m.type===mealFilter);
  const today=state.meals.filter(m=>(m.time||'').slice(0,10)===todayStr());
  const cal=today.reduce((s,m)=>s+(+m.calories||0),0);
  const protein=today.reduce((s,m)=>s+(+m.protein||0),0);
  const avg=state.meals.length?state.meals.reduce((s,m)=>s+(+m.calories||0),0)/state.meals.length:0;
  $('#mealStats').innerHTML=[
    ['今日已记录',`${today.length} 餐`,'今天'],
    ['今日估算',`${Math.round(cal)} kcal`,'可手动调整'],
    ['今日蛋白',`${Math.round(protein)} g`,'来自估算'],
    ['平均单餐',`${Math.round(avg)} kcal`,'全部历史']
  ].map(x=>`<div class="meal-stat"><span>${x[0]}</span><strong>${x[1]}</strong><small style="color:#98a39e;font-size:9px">${x[2]}</small></div>`).join('');
  const box=$('#mealGrid');
  if(!list.length){box.innerHTML='<div class="empty-state" style="position:static;height:190px">当前筛选下没有记录</div>';return}
  const cards=[];
  for(const m of list){
    let url='';
    if(m.photoId)url=await photoGet(m.photoId).catch(()=>null);
    cards.push(`<article class="meal-card" data-meal="${m.id}">
      ${url?`<img src="${url}" alt="${esc(m.foods||'餐食照片')}">`:'<div class="no-img">🍽</div>'}
      ${m.tags?.length?`<span class="analysis-badge">✦ ${esc(m.tags[0])}</span>`:''}
      <div class="meal-card-body">
        <div class="meal-card-head"><h3>${esc(m.foods||mealTypeNames[m.type]+'记录')}</h3><span class="meal-tag">${mealTypeNames[m.type]||'加餐'}</span></div>
        <p>${esc(m.note||m.analysisNote||'点击查看详情')}</p>
        <div class="meal-meta"><span>${fmtDateTime(m.time)}</span><b>${m.calories?Math.round(m.calories)+' kcal':'—'}</b></div>
      </div>
    </article>`);
  }
  box.innerHTML=cards.join('');
  $$('.meal-card',box).forEach(c=>c.onclick=()=>openMealDialog(state.meals.find(m=>m.id===c.dataset.meal)));
}

/* ---------- 建议与训练 ---------- */
function bodyMetrics(){
  const p=state.profile,w=+(p.weight||latestWeight()?.weight),h=+p.height,age=+p.age;
  let bmr=null,tdee=null;
  if(w&&h&&age){
    bmr=p.gender==='female'?10*w+6.25*h-5*age-161:10*w+6.25*h-5*age+5;
    const mult={sedentary:1.2,light:1.375,moderate:1.55,active:1.725}[p.activity]||1.375;
    tdee=bmr*mult;
  }
  let target=tdee;
  if(target&&p.goal==='fatloss')target-=350;
  if(target&&p.goal==='muscle')target+=250;
  if(target&&p.goal==='recomp')target-=150;
  const protein=w?(p.goal==='fatloss'?w*2:p.goal==='muscle'?w*1.8:w*1.9):0;
  return {bmr,tdee,target,protein};
}
function renderPlan(){
  const p=state.profile,m=bodyMetrics(),latest=latestWeight();
  $('#planGreeting').textContent=p.goal?`${goalNames[p.goal]} · ${activityNames[p.activity]||'轻活动'}路线`:'你的身体改造路线';
  const dist=(latest&&p.goalWeight)?Math.abs(latest.weight-p.goalWeight):null;
  $('#planSummary').textContent=p.age&&p.height?(dist!==null?`距离目标 ${dist.toFixed(1)} kg。以每周 0.25–0.7 kg 的可执行速度推进，优先保证力量表现与恢复。`:'完善目标体重后获得阶段目标。'):'先填写年龄、身高、体重与目标，系统才能估算能量和训练量。';
  const protein=Math.round(m.protein||0),carbs=m.target?Math.round(m.target*.45/4):0,fat=m.target?Math.round(m.target*.25/9):0;
  $('#macroCards').innerHTML=[
    ['热量',m.target?Math.round(m.target):'—','kcal/日'],
    ['蛋白质',protein||'—','g/日'],
    ['碳水',carbs||'—','g/日'],
    ['脂肪',fat||'—','g/日']
  ].slice(0,3).map(x=>`<div class="macro-card"><strong>${x[1]}</strong><span>${x[0]} · ${x[2]}</span><i></i></div>`).join('');
  $$('.macro-card i').forEach((el,i)=>el.style.width=['62%','78%','55%'][i]);
  renderNutritionAdvice();
  renderWeekPlan();
  renderPrinciples();
}
function renderNutritionAdvice(){
  const m=bodyMetrics(),p=state.profile,latest=latestWeight();
  const arr=[];
  if(m.target)arr.push({icon:'🔥',title:`目标热量约 ${Math.round(m.target)} kcal`,text:'以 3–7 天平均体重判断趋势，不因某一天的波动调整计划。体重卡住 2–3 周再减少 100–150 kcal。'});
  else arr.push({icon:'🧮',title:'完成资料以获得热量估算',text:'需要年龄、身高、体重、活动量与目标来估算每日总消耗。'});
  if(p.goal==='fatloss')arr.push({icon:'🥗',title:'餐盘结构：1/2 蔬菜，1/4 蛋白，1/4 主食',text:'先吃蔬菜和蛋白，再吃主食；减少液体热量，保留周末一次自由餐更可持续。'});
  else if(p.goal==='muscle')arr.push({icon:'🍚',title:'围绕训练安排碳水',text:'训练前后吃足够主食，训练日略高、休息日略低；增重每周 0.25–0.5 kg 较合理。'});
  else arr.push({icon:'⚖',title:'用体重均值校准份量',text:'记录正餐与加餐，连续观察 2 周。若趋势偏离目标，每次只调整一个变量。'});
  if(latest)arr.push({icon:'💧',title:'按体重准备水分',text:'建议从每公斤体重 30–40 ml 开始；训练出汗多时适量补充电解质。'});
  $('#nutritionAdvice').innerHTML=arr.slice(0,3).map(a=>`<div class="advice-item"><div class="advice-icon">${a.icon}</div><div><b>${a.title}</b><p>${a.text}</p></div></div>`).join('');
}
function renderWeekPlan(){
  const p=state.profile;
  const plans={
    beginner:{
      fatloss:[['有氧','轻松快走/慢跑 35 分钟'],['全身A','深蹲、推、拉、核心'],['休息','散步与拉伸'],['全身B','臀腿、肩、背'],['休息','轻松有氧 25 分钟'],['力量','全身循环'],['休息','主动恢复']],
      muscle:[['上肢A','卧推、划船、肩'],['下肢A','深蹲、臀推、腿弯举'],['休息','散步与核心'],['上肢B','引体、推举、二头'],['下肢B','硬拉、弓步、小腿'],['轻有氧','20–30 分钟'],['休息','完全恢复']],
      recomp:[['全身A','深蹲、卧推、划船'],['低强度有氧','30 分钟'],['休息','主动恢复'],['全身B','硬拉、推举、高位下拉'],['核心与步数','核心 15 分钟'],['全身C','弓步、上斜卧推、划船'],['休息','散步拉伸']],
      maintain:[['力量','上下肢基础动作'],['有氧','30 分钟中低强度'],['休息','轻松活动'],['力量','复合动作 + 核心'],['有氧','间歇或球类'],['灵活性','瑜伽/拉伸'],['休息','恢复']]
    },
    intermediate:{
      fatloss:[['下肢','深蹲/硬拉变式'],['上肢推','卧推、推举、三头'],['低强度有氧','40 分钟'],['上肢拉','划船、引体、二头'],['臀腿','臀推、弓步、腿弯举'],['休息或核心','20 分钟'],['休息','主动恢复']],
      muscle:[['胸三','卧推、上斜、绳索'],['背二','划船、下拉、弯举'],['腿臀','深蹲、臀推、腿弯举'],['肩臂','推举、侧平举、臂围'],['腿后侧/小腿','硬拉、腿弯举、提踵'],['休息','可选轻有氧'],['休息','恢复']],
      recomp:[['上肢力量','卧推、划船'],['下肢力量','深蹲、臀推'],['上肢容量','推、拉辅助'],['下肢容量','单腿与臀'],['全身泵感','轻重量高次数'],['有氧与核心','30 分钟'],['休息','主动恢复']],
      maintain:[['上肢A','基础推拉'],['下肢A','深蹲硬拉'],['休息','步数 8k+'],['上肢B','肩臂与背'],['下肢B','单腿与臀'],['有氧/技能','球类或间歇'],['休息','恢复']]
    },
    advanced:{
      fatloss:[['腿','高容量深蹲'],['背','重型划船'],['休息/低有氧','恢复'],['胸肩','卧推与推举'],['后链','硬拉变式'],['全身补量','弱项训练'],['休息','完全恢复']],
      muscle:[['胸/三头','重复合 + 孤立'],['背/二头','重划船 + 引体'],['腿A','深蹲主导'],['肩/臂','推举与臂围'],['腿B/后链','硬拉主导'],['弱点容量','按需补练'],['休息','恢复']],
      recomp:[['上肢力量','低次数重负荷'],['下肢力量','深蹲硬拉'],['上肢容量','中等次数'],['下肢容量','单腿与臀'],['弱点训练','弱项优先'],['代谢收尾','低强度循环'],['休息','恢复']],
      maintain:[['力量A','推拉'],['休息','恢复'],['力量B','腿与后链'],['技能/弱点','动作技术'],['力量C','全身质量'],['有氧/活动','中低强度'],['休息','恢复']]
    }
  };
  const week=plans[p.level||'beginner'][p.goal||'fatloss'];
  const days=['一','二','三','四','五','六','日'];
  const todayIdx=(new Date().getDay()+6)%7;
  $('#weekPlan').innerHTML=week.map((x,i)=>`<div class="day-card ${i===todayIdx?'today':''}"><b>周${days[i]}</b><div class="day-icon">${i===2||i===6?'☕':'🏋'}</div><p><b style="display:block;color:#29493c">${esc(x[0])}</b>${esc(x[1])}</p></div>`).join('');
}
function renderPrinciples(){
  const p=state.profile;
  const items=[
    ['1','每周称重取 3–7 次平均值','晨起、空腹、排便后更稳定；不要因为一次水肿否定整周。'],
    ['2','训练优先完成复合动作','深蹲、硬拉、卧推、划船、推举建立主要肌群，再补孤立动作。'],
    ['3','渐进超负荷，同时控制动作质量','多数周次尝试增加 1 次、1 组或改善动作，而不是每次力竭。'],
    ['4','睡够并安排恢复','成年人通常需要 7–9 小时睡眠；连续疲劳时降低训练量。']
  ];
  if(p.goal==='fatloss')items.splice(2,0,['2.5','减脂不追求饿到极限','每周下降约体重的 0.5–1%；力量明显下降、头晕或情绪失控时应提高摄入。']);
  $('#principleList').innerHTML=items.map(x=>`<div class="principle"><span>${x[0]}</span><div><b>${x[1]}</b><p>${x[2]}</p></div></div>`).join('');
}

/* ---------- 设置与备份 ---------- */
function fillProfile(){
  const f=$('#profileForm');Object.entries(state.profile).forEach(([k,v])=>{if(f[k])f[k].value=v??''});
  const a=$('#apiForm');Object.entries(state.ai).forEach(([k,v])=>{if(a[k])a[k].value=v??''});
}
$('#profileForm').addEventListener('submit',e=>{
  e.preventDefault();const f=e.target;
  const d=Object.fromEntries(new FormData(f));
  state.profile={...state.profile,...d};
  if(!state.profile.weight&&latestWeight())state.profile.weight=latestWeight().weight;
  saveState();renderAll();toast('资料已保存，建议已更新');
});
$('#apiForm').addEventListener('submit',e=>{
  e.preventDefault();const d=Object.fromEntries(new FormData(e.target));
  state.ai={baseUrl:d.baseUrl.trim()||defaults.ai.baseUrl,apiKey:d.apiKey.trim(),model:d.model.trim()||'gpt-4o-mini',enabled:d.enabled};
  saveState();toast(state.ai.enabled==='on'?'AI 视觉分析已开启':'已使用本地照片分析');
});
async function exportData(){
  showLoading('正在打包数据与照片…');
  try{
    const photos=await photoAll();
    const photoData=[];
    for(const p of photos){
      const buf=await p.blob.arrayBuffer();
      let binary='';const bytes=new Uint8Array(buf);
      const chunk=0x8000;
      for(let i=0;i<bytes.length;i+=chunk)binary+=String.fromCharCode(...bytes.subarray(i,i+chunk));
      photoData.push({id:p.id,data:'data:image/jpeg;base64,'+btoa(binary),createdAt:p.createdAt});
    }
    const payload={app:'BodyTrack',exportedAt:new Date().toISOString(),state,photos:photoData};
    const blob=new Blob([JSON.stringify(payload)],{type:'application/json'});
    const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=`bodytrack-backup-${todayStr()}.json`;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),3000);toast('备份已导出');
  }catch(err){console.error(err);toast('导出失败','error')}finally{hideLoading()}
}
$('#exportBtn').onclick=exportData;$('#exportBtn2').onclick=exportData;
$('#importBtn').onclick=()=>$('#importFile').click();
$('#importFile').addEventListener('change',async e=>{
  const file=e.target.files[0];if(!file)return;
  try{
    const data=JSON.parse(await file.text());
    if(!data.state||!Array.isArray(data.state.weights))throw new Error('格式不正确');
    if(!confirm('导入将覆盖当前数据，继续吗？'))return;
    showLoading('正在恢复备份…');
    await photoClear();
    for(const p of data.photos||[]){
      const blob=await (await fetch(p.data)).blob();await photoPut({id:p.id,blob,createdAt:p.createdAt||Date.now()});
    }
    state={...structuredClone(defaults),...data.state,profile:{...defaults.profile,...data.state.profile},ai:{...defaults.ai,...data.state.ai}};
    saveState();hideLoading();fillProfile();renderAll();toast('备份已恢复');
  }catch(err){hideLoading();console.error(err);toast('导入失败：'+err.message,'error')}
  e.target.value='';
});
$('#resetBtn').onclick=async()=>{
  if(!confirm('确定清空全部体重、围度、餐食与照片吗？此操作不可恢复。'))return;
  if(!confirm('再次确认：真的要删除所有本地数据吗？'))return;
  await photoClear();localStorage.removeItem(KEY);state=structuredClone(defaults);fillProfile();renderAll();toast('所有数据已清空');
};

/* ---------- 全局渲染与初始化 ---------- */
function renderAll(){
  const now=new Date();
  $('#todayLabel').textContent=now.toLocaleDateString('zh-CN',{year:'numeric',month:'long',day:'numeric',weekday:'long'});
  renderDashboard();
  renderWeightView();
  renderMeals();
  renderPlan();
  fillProfile();
}
document.addEventListener('keydown',e=>{if(e.key==='Escape')$('#sidebar').classList.remove('open')});
(async function init(){
  $('#loadingOverlay').style.display='none';
  renderAll();
  for(const m of state.meals.filter(x=>x.photoId))await photoGet(m.photoId).catch(()=>{});
})();
