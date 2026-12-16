const mobileView=window.screen.width<=760||matchMedia('(max-width:760px)').matches||/Android|iPhone|iPod/i.test(navigator.userAgent)||navigator.connection?.saveData===true;
const CURRENT_ASH_MAP_ART=mobileView?'./assets/map-ash-mobile-20261216.webp':'./assets/map-ash-mixed-20261216.webp';
document.getElementById('artwork')?.setAttribute('href',CURRENT_ASH_MAP_ART);

const backendOrigin='https://spaehmsskjdjrrftnpjq.supabase.co';
const backend=backendOrigin+'/functions/v1/campaign';
const key='sb_publishable___Bwj5oSdtbZ6ayiPG7fLw_8zI8X3zL';
const tokenKey='ordos-campaign-session-v1';
function token(){try{return sessionStorage.getItem(tokenKey)||'';}catch{return '';}}
function setToken(t){if(t)sessionStorage.setItem(tokenKey,t);else sessionStorage.removeItem(tokenKey);}
function apiFetch(path,options={}){
 const headers=new Headers(options.headers);
 if(token())headers.set('x-aos-session',token());
 return fetch(backend+path,{...options,headers,cache:'no-store'});
}
function newSyncRequest(method,path){
 const x=new XMLHttpRequest();x.open(method,backend+path,false);
 if(token())x.setRequestHeader('x-aos-session',token());
 return x;
}
async function requestJson(run,ms){
 const ctrl=new AbortController();
 const timeout=setTimeout(()=>ctrl.abort(),ms);
 try{
  const response=await run(ctrl.signal);
  let data;
  try {data=await response.json();}
  catch (error){ if(ctrl.signal.aborted)throw error; if(response.ok)throw error; }
  return {response,data};
 }catch(error){
  if(ctrl.signal.aborted)throw Error('Сервер не ответил вовремя. Попробуй ещё раз.');
  if(error instanceof TypeError)throw Error('Нет связи с сервером кампании. Проверь интернет и попробуй ещё раз.');
  throw error;
 }finally{clearTimeout(timeout);}
}
function revisionFetch(){
 return requestJson(signal=>fetch(backendOrigin+'/rest/v1/ordos_revision?id=eq.1&select=revision',{headers:{apikey:key},cache:'no-store',signal}),3500);
}
function getOnlineState(){
 return requestJson(signal=>apiFetch('/api/state',{signal}),8500);
}
let connectionOK=false;
let boot={revision:0,map:null,panel:null,account:null};
try{
 const {response,data}=await getOnlineState();
 if(!response.ok||!data||!Number.isInteger(data.revision))throw Error();
 boot=data;connectionOK=true;
 if(token()&&!boot.account)setToken('');
}catch{}
let revision=boot.revision;
const canEdit=Boolean(boot.account);
let objectVisibility=boot.panel?.objectVisibility??{},liveIconCopy=boot.panel?.cardCopy??{};
let visibilitySupported=boot.objectVisibilityVersion>=1, multipleBadgesSupported=boot.objectVisibilityVersion>=2;

const absent=Symbol('missing value');
function sameValue(a,b){
 if(a===b)return true;
 if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
 const ka=Object.keys(a), kb=Object.keys(b);
 return ka.length===kb.length&&ka.every(k=>Object.hasOwn(b,k)&&sameValue(a[k],b[k]));
}
function arrayKey(path){
 if(/^panel\.(people|matches|rounds)$/.test(path))return x=>String(x.id??'');
 if(path==='panel.archive')return x=>String(x.round?.id??'');
 if(path==='panel.missionCatalog.changes')return x=>String(x.from)+':'+x.id+':'+x.rev;
 if(/^panel\.versions\.[^.]+\.live$/.test(path))return x=>String(x.from)+':'+x.rev;
 return null;
}
function mergeState(base,mine,remote){
 function merge(a,b,c,path){
  if(sameValue(a,b))return c;
  if(sameValue(a,c)||sameValue(b,c))return b;
  if(path==='panel.archiveCorrections')return c;
  if(path==='panel.audit'&&Array.isArray(b)&&Array.isArray(c)){
   return [...new Map([...c,...b].map(x=>[JSON.stringify(x),x])).values()].sort((x,y)=>String(x.at??'').localeCompare(String(y.at??''))).slice(-500);
  }
  const key=arrayKey(path);
  if(key&&[a,b,c].every(Array.isArray)){
   const all=[a,b,c].map(items=>new Map(items.map(item=>[key(item),item])));
   if(all.every((m,i)=>m.size===[a,b,c][i].length&&!m.has(''))){
    const keys=new Set([...all[2].keys(),...all[1].keys(),...all[0].keys()]);
    return [...keys].map(k=>merge(...all.map(m=>m.has(k)?m.get(k):absent),path+'.'+k)).filter(v=>v!==absent);
   }
  }
  const record=v=>v!==absent&&v!==null&&typeof v==='object'&&!Array.isArray(v);
  if((record(a)||a===absent)&&record(b)&&record(c)){
   const x=a===absent?{}:a, out=Object.create(null);
   for(const k of new Set([...Object.keys(x),...Object.keys(b),...Object.keys(c)])){
    const vals=[x,b,c].map(v=>Object.hasOwn(v,k)?v[k]:absent);
    const v=merge(...vals,path?path+'.'+k:k);
    if(v!==absent)out[k]=v;
   }
   return out;
  }
  throw Error('Тот же пункт уже изменил другой организатор. Запись не перезаписана. Скопируй свой текст, обнови данные и повтори.');
 }
 return structuredClone(merge(base,mine,remote,''));
}


let syncBase, serverKnown, nextApply=null, dirty=false, remoteRevision=revision, shownRevision=revision;
const seasonOf=panel=>panel?.campaignHistory?.length??0;
const sideCatalog=p=>[p?.extraSides??{},p?.retiredSides??{}];
const copyState=()=>structuredClone({map:{version:1,...(current===PRIMARY_MAP?territoryState():primaryTerritories)},panel:panelData});
async function sendMapState(local){
 try{
  for(let tries=0;tries<3;tries++){
   if(seasonOf(serverKnown?.panel)!==seasonOf(syncBase?.panel))throw Error('Уже начался новый сезон. Подтяни изменения.');
   if(pinnedMapId(serverKnown?.panel)!==PRIMARY_MAP)throw Error('Карту кампании поменяли. Подтяни изменения.');
   if(!sameValue(sideCatalog(syncBase?.panel),sideCatalog(serverKnown?.panel)))throw Error('Состав сторон изменился. Подтяни изменения.');
   let draft;
   try{draft=mergeState(syncBase,local,serverKnown);}catch{throw Error('Этот гекс уже изменил другой организатор. Подтяни изменения.');}
   const request=await apiFetch('/api/state',{
    method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision,...draft,activeMapId:PRIMARY_MAP}),signal:AbortSignal.timeout(8000)
   });
   if(request.status===409){
    const read=await apiFetch('/api/state',{signal:AbortSignal.timeout(8000)});
    if(!read.ok)throw Error('Не удалось получить свежую карту.');
    const fresh=await read.json();
    if(!fresh.account)throw Error('Сеанс закончился. Войди снова.');
    revision=remoteRevision=fresh.revision;
    serverKnown={map:fresh.map??syncBase.map,panel:fresh.panel??syncBase.panel};
    continue;
   }
   if(!request.ok){
    if(request.status===401||request.status===403)throw Error('Сеанс закончился. Войди снова.');
    throw Error('Сервер не подтвердил правку карты (HTTP '+request.status+').');
   }
   const saved=await request.json();
   revision=remoteRevision=shownRevision=saved.revision;
   local.panel.archiveCorrections=draft.panel.archiveCorrections=structuredClone(saved.archiveCorrections??{});
   panelData.archiveCorrections=structuredClone(local.panel.archiveCorrections);
   syncBase=local;serverKnown=draft;dirty=false;
   return sameValue(local,draft)?null:draft;
  }
  throw Error('Карту одновременно меняют. Подтяни изменения и попробуй снова.');
 }catch(error){
  if(error.name==='TimeoutError'||error instanceof TypeError)throw Error('Нет подтверждения от сервера. Подтяни изменения перед повтором.');
  throw error;
 }
}
function serverRead(){
 const x=newSyncRequest('GET','/api/state');x.send();
 if(x.status!==200)throw Error('Сервер кампании недоступен');
 return JSON.parse(x.responseText);
}
function commitState(lifecycle){
 if(!canEdit)return false;
 const local=copyState();
 try{
  for(let tries=0;tries<3;tries++){
   if(seasonOf(serverKnown?.panel)!==seasonOf(syncBase?.panel))throw Error('Уже начался новый сезон. Подтяни изменения.');
   if(!lifecycle&&pinnedMapId(serverKnown?.panel)!==PRIMARY_MAP)throw Error('Карту кампании поменяли. Подтяни изменения.');
   if(!sameValue(sideCatalog(syncBase?.panel),sideCatalog(serverKnown?.panel)))throw Error('Состав сторон изменился. Подтяни изменения.');
   if(lifecycle&&!sameValue(syncBase,serverKnown))throw Error('Подтяни последние изменения перед этим действием.');
   const draft=mergeState(syncBase??local,local,serverKnown??syncBase??local);
   const activeBefore=new Set((serverKnown?.panel.people??[]).filter(p=>!p.removed).map(p=>p.id));
   const justRemoved=new Set((draft.panel.people??[]).filter(p=>p.removed&&activeBefore.has(p.id)).map(p=>p.id));
   if(draft.panel.matches.some(g=>g.result==='Назначен'&&!draft.panel.rounds.find(r=>r.id===g.tour)?.closed&&(justRemoved.has(g.aId)||justRemoved.has(g.bId)))){
    throw Error('Другой организатор добавил назначенный матч. Подтяни изменения перед удалением участника.');
   }
   const request=newSyncRequest('PUT','/api/state');
   request.setRequestHeader('Content-Type','application/json');
   request.send(JSON.stringify({revision,...draft,lifecycle,activeMapId:lifecycle?.type==='pin-map'?lifecycle.from:PRIMARY_MAP}));
   if(request.status===409){
    const fresh=serverRead();if(!fresh.account)throw Error('Войди заново как организатор.');
    revision=fresh.revision;remoteRevision=revision;serverKnown={map:fresh.map??syncBase.map,panel:fresh.panel??syncBase.panel};
    if(lifecycle)throw Error('Другой организатор внёс изменения. Подтяни их и повтори.');
    continue;
   }
   if(request.status!==200){
    let error='Сервер не сохранил изменения (HTTP '+request.status+').';
    try{error=JSON.parse(request.responseText).error||error;}catch{}
    throw Error(error);
   }
   const saved=JSON.parse(request.responseText);
   revision=saved.revision;remoteRevision=revision;shownRevision=revision;
   if(saved.campaignHistory){
    panelData.campaignHistory=structuredClone(saved.campaignHistory);
    local.panel.campaignHistory=structuredClone(saved.campaignHistory);
    draft.panel.campaignHistory=structuredClone(saved.campaignHistory);
   }
   panelData.archiveCorrections=saved.archiveCorrections??{};
   local.panel.archiveCorrections=structuredClone(panelData.archiveCorrections);
   draft.panel.archiveCorrections=structuredClone(panelData.archiveCorrections);
   syncBase=local;serverKnown=draft;
   dirty=false;
   syncNotice('Сохранено в общем журнале');
   if(!sameValue(local,draft)){
    nextApply=draft;
    queueMicrotask(()=>{if(nextApply){const data=nextApply;nextApply=null;installState(data,true);}});
   }
   return true;
  }
  throw Error('Журнал активно меняется. Нажми «Сохранить» ещё раз.');
 }catch(error){syncNotice(error.message,true);if(shownRevision<revision){syncButton.hidden=false;mapNeedsReview=true;}return false;}
}


const MAP_GEOMETRY=[{"id": 1, "n": 1, "x": 188.4, "y": 44.0, "row": 0}, {"id": 2, "n": 2, "x": 259.1, "y": 44.0, "row": 0}, {"id": 3, "n": 3, "x": 329.8, "y": 44.0, "row": 0}, {"id": 4, "n": 4, "x": 400.5, "y": 44.0, "row": 0}, {"id": 5, "n": 5, "x": 471.2, "y": 44.0, "row": 0}, {"id": 6, "n": 6, "x": 153.05, "y": 104.7, "row": 1}, {"id": 7, "n": 7, "x": 223.75, "y": 104.7, "row": 1}, {"id": 8, "n": 8, "x": 294.45, "y": 104.7, "row": 1}, {"id": 9, "n": 9, "x": 365.15, "y": 104.7, "row": 1}, {"id": 10, "n": 10, "x": 435.85, "y": 104.7, "row": 1}, {"id": 11, "n": 11, "x": 506.55, "y": 104.7, "row": 1}, {"id": 12, "n": 12, "x": 577.25, "y": 104.7, "row": 1}, {"id": 13, "n": 13, "x": 117.7, "y": 165.4, "row": 2}, {"id": 14, "n": 14, "x": 188.4, "y": 165.4, "row": 2}, {"id": 15, "n": 15, "x": 259.1, "y": 165.4, "row": 2}, {"id": 16, "n": 16, "x": 329.8, "y": 165.4, "row": 2}, {"id": 17, "n": 17, "x": 400.5, "y": 165.4, "row": 2}, {"id": 18, "n": 18, "x": 471.2, "y": 165.4, "row": 2}, {"id": 19, "n": 19, "x": 541.9, "y": 165.4, "row": 2}, {"id": 20, "n": 20, "x": 612.6, "y": 165.4, "row": 2}, {"id": 21, "n": 21, "x": 82.35, "y": 226.1, "row": 3}, {"id": 22, "n": 22, "x": 153.05, "y": 226.1, "row": 3}, {"id": 23, "n": 23, "x": 223.75, "y": 226.1, "row": 3}, {"id": 24, "n": 24, "x": 294.45, "y": 226.1, "row": 3}, {"id": 25, "n": 25, "x": 365.15, "y": 226.1, "row": 3}, {"id": 26, "n": 26, "x": 435.85, "y": 226.1, "row": 3}, {"id": 27, "n": 27, "x": 506.55, "y": 226.1, "row": 3}, {"id": 28, "n": 28, "x": 577.25, "y": 226.1, "row": 3}, {"id": 36, "n": 29, "x": 117.7, "y": 286.8, "row": 4}, {"id": 37, "n": 30, "x": 188.4, "y": 286.8, "row": 4}, {"id": 38, "n": 31, "x": 259.1, "y": 286.8, "row": 4}, {"id": 39, "n": 32, "x": 329.8, "y": 286.8, "row": 4}, {"id": 40, "n": 33, "x": 400.5, "y": 286.8, "row": 4}, {"id": 41, "n": 34, "x": 471.2, "y": 286.8, "row": 4}, {"id": 42, "n": 35, "x": 541.9, "y": 286.8, "row": 4}, {"id": 43, "n": 36, "x": 612.6, "y": 286.8, "row": 4}, {"id": 44, "n": 37, "x": 82.35, "y": 347.5, "row": 5}, {"id": 45, "n": 38, "x": 153.05, "y": 347.5, "row": 5}, {"id": 46, "n": 39, "x": 223.75, "y": 347.5, "row": 5}, {"id": 47, "n": 40, "x": 294.45, "y": 347.5, "row": 5}, {"id": 48, "n": 41, "x": 365.15, "y": 347.5, "row": 5}, {"id": 49, "n": 42, "x": 435.85, "y": 347.5, "row": 5}, {"id": 50, "n": 43, "x": 506.55, "y": 347.5, "row": 5}, {"id": 51, "n": 44, "x": 577.25, "y": 347.5, "row": 5}, {"id": 52, "n": 45, "x": 117.7, "y": 408.2, "row": 6}, {"id": 53, "n": 46, "x": 188.4, "y": 408.2, "row": 6}, {"id": 54, "n": 47, "x": 259.1, "y": 408.2, "row": 6}, {"id": 55, "n": 48, "x": 329.8, "y": 408.2, "row": 6}, {"id": 56, "n": 49, "x": 400.5, "y": 408.2, "row": 6}, {"id": 57, "n": 50, "x": 471.2, "y": 408.2, "row": 6}, {"id": 58, "n": 51, "x": 541.9, "y": 408.2, "row": 6}, {"id": 59, "n": 52, "x": 223.75, "y": 468.9, "row": 7}, {"id": 60, "n": 53, "x": 294.45, "y": 468.9, "row": 7}, {"id": 61, "n": 54, "x": 365.15, "y": 468.9, "row": 7}, {"id": 62, "n": 55, "x": 435.85, "y": 468.9, "row": 7}, {"id": 63, "n": 56, "x": 506.55, "y": 468.9, "row": 7}];
const maps=[{"src": "./assets/map-305b2f80d8.webp", "name": "Северный рубеж", "note": "Холодная вода, хвойный лес и тёплый свет на скалах"}, {"src": "./assets/map-2853d76ba9.webp", "name": "Золотые земли", "note": "Медные леса, светлый камень и тёмная река"}, {"src": "./assets/map-4d83241e6c.webp", "name": "Туманные земли", "note": "Глубокая зелень, холодные воды и туман в долинах"}, {"src": "./assets/map-0476a4b93d.webp", "name": "Пепельный разлом", "note": "Тёмный камень и медные блики на фоне зелени"}, {"src": "./assets/map-343e2f9b80.webp", "name": "Старый атлас", "note": "Рисованный рельеф, сепия и изумрудные леса"}];

// Исходные описания и интерактивная карта
const objectEffects={"Крепость": "Точка обороны. При атаке по этому гексу играете согласованный сценарий обороны. Без автоматического бонуса к броскам или очкам.", "Руины": "Точка разведки. Спор за руины можно связать со сценарием поиска реликвии или контроля цели. Бонус к счёту отдельно не начислять.", "Врата Царств": "", "Место Силы": "Сюжетная цель на карте. Если клуб захочет награду за удержание, выбрать её и лимит отдельно. В текущем предпросмотре бонуса нет."};
const keyForObject={'Крепость':'fort-text','Руины':'ruins-text','Врата Царств':'gate-text','Место Силы':'power-text'};
const editorNames={'matches-text':'Матчи','attack-text':'Атака и оборона','territory-text':'Территории','fort-text':'Крепость','ruins-text':'Руины','gate-text':'Врата Царств','power-text':'Место Силы','event-text':'Событие','relic-text':'Реликвия','omen-text':'Знамение'};
const objectCardIcons={"fort-text":["#e7c786",1,[["Бастион","M4 27V9h5v5h5V9h5v5h5V9h4v18H4Zm9 0v-7h6v7"],["Двойная башня","M3 27V8h7v4h12V8h7v19H3Zm8 0v-5a5 5 0 0 1 10 0v5M6 17h1m18 0h1"],["Цитадель","M3 27h26V15l-7-5-6 4-6-4-7 5v12Zm10 0v-6a3 3 0 0 1 6 0v6M12 12V6h8v6m-4-6V3l6 1-6 2"],["Крепостные ворота","M4 27V7h5v5h4V7h6v5h4V7h5v20H4Zm6 0v-6a6 6 0 0 1 12 0v6M13 21h6m-6 3h6m-3-7v10"],["Донжон","M8 28h16l-2-12V5h-4v4h-4V5h-4v11L8 28Zm5 0v-6h6v6m-6-13v2m6-2v2"]]],"ruins-text":["#d7ab8b",2,[["Разбитая арка","M3 27h26M6 27V14l4-7 5-2-2 6 3 3m10 13V14l-4-7-4-2v6l-3 3m-4 13v-9l2-3m8 12v-9l-2-3"],["Две колонны","M3 27h26M6 27V8l3 2 3-4v21M20 27V13l4-5 3 3v16m-17-10H7m17 4h3"],["Обвал","M3 27h26M5 26v-6h8m-2 0 2-7h7v13m-4-13V6h9v12m-5 2h7v7m-13-7 3 3-2 4"],["Павший шпиль","M3 27h26m-21 0V15l7-9 5 6-4 3 3 4m3 8v-9l4 4v5m-14-1v-5h4v5"],["Осколки стены","M3 27h26M6 27V10h5v5h4v-3l5 4v3h6v8M6 21h7m-1-6v6m8-3v5m3 4v-4h3"]]],"gate-text":["#9fdce1",1,[["Рунная арка","M5 27V15a11 11 0 0 1 22 0v12H5Zm5 0V15a6 6 0 0 1 12 0v12m-8-10 2-3 2 3-2 4-2-4Z"],["Кольцо перехода","M10 26a11 11 0 1 1 12 0M12 24a8 8 0 1 1 8 0M5 27h22m-11-16 3 5-3 4-3-4 3-5Z"],["Раскол","M5 8v19h22V8l-5-4-4 5m-4-4-4-1-5 4Zm11 2-5 9 5-1-3 9 10-13-6 1 3-7"],["Две стелы","M4 27h5V10L6 5l-2 5v17Zm19 0h5V10l-2-5-3 5v17Zm-11-6 7-10m-7 4 7 6m-7 5h7"],["Зеркальные врата","M5 27h22V16L16 4 5 16v11Zm5 0v-9l6-7 6 7v9m-8-6 2 2 2-2-2-2-2 2Z"]]],"power-text":["#dfc2ff",1,[["Маркер цели","M5 13a11 11 0 0 1 8-8m6 0a11 11 0 0 1 8 8m0 6a11 11 0 0 1-8 8m-6 0a11 11 0 0 1-8-8m11-8 5 5-5 5-5-5 5-5ZM16 3v4m13 9h-4m-9 9v4M3 16h4"],["Рунный круг","M16 4 26 10v12l-10 6-10-6V10l10-6Zm0 6 5 6-5 6-5-6 5-6Zm-10 0 5 3m10 6 5 3m0-12-5 3m-10 6-5 3"],["Монолит","M4 26h24m-22-4h20m-16 0 1-13 5-5 5 5 1 13m-6-12v8m-3-4h6"],["Вихрь","M27 20a12 12 0 1 0-5 6m-5-17a7 7 0 1 1-7 7m9-2-3 5-3-5 3-4 3 4Z"],["Три камня","M3 26h26m-24 0 2-9 3-3 2 12m8 0 2-12 3 3 2 9m-14-12 3-9 3 9-3 5-3-5Z"]]],"event-text":["#f2aa80",1,[["Череп","M7 21a10 10 0 1 1 18 0l-4 2v4H11v-4l-4-2Zm4-6 2 2-2 2-2-2 2-2Zm10 0 2 2-2 2-2-2 2-2Zm-5 4-2 3h4l-2-3Zm-2 5v3m4-3v3"],["Череп на печати","M16 3 28 10v12l-12 7-12-7V10l12-7Zm-5 16a6 6 0 1 1 10 0l-2 1v3h-6v-3l-2-1Zm2-3h1m4 0h1"],["Треснувшая маска","M5 6h22l-2 15-9 7-9-7L5 6Zm5 8 3 2m9-2-3 2m-5 6h4m-1-16-3 6 4 4-3 6"],["Глаз","M3 16s5-8 13-8 13 8 13 8-5 8-13 8-13-8-13-8Zm13-5 3 5-3 5-3-5 3-5Zm0-7V2m0 28v-2"],["Колокол","M6 22h20l-3-4v-7a7 7 0 0 0-14 0v7l-3 4Zm7 3a3 3 0 0 0 6 0m-3-22V1"]]],"relic-text":["#f3d577",3,[["Запечатанный ковчег","M4 13h24v12H4V13Zm0 0 4-7h16l4 7M4 18h24m-14-1h4v6h-4v-6Z"],["Осколок короны","M4 8l6 5 6-8 6 8 6-5-4 16H8L4 8Zm4 12h16m-8-11-3 7 5 1-2 7"],["Реликварий","M6 27h20m-17-1V11l7-6 7 6v15H9Zm7-12 4 4-4 4-4-4 4-4Zm0-9V2"],["Запечатанный свиток","M7 7h17a3 3 0 0 1 0 6h-3v12H7a3 3 0 0 1 0-6h4V7m10 6V7m-6 6h3m-3 4h3m-3 4h3"],["Кубок","M10 5h12v10a6 6 0 0 1-12 0V5Zm0 3H5v4a5 5 0 0 0 5 5m12-9h5v4a5 5 0 0 1-5 5m-6 4v6m-6 0h12"]]],"omen-text":["#a6caae",1,[["Падающая звезда","M20 14l2 5 5 1-4 3 1 5-4-3-5 3 1-5-4-3 5-1 3-5ZM5 4l9 9M12 3l6 6M3 11l6 6"],["Лунное затмение","M26 9a11 11 0 1 0 0 14 9 9 0 0 1 0-14Zm-6 7h4m-2-2v4m5-12h3m-1-2v4"],["Дурная звезда","M16 3v26M3 16h26M7 7l18 18M25 7 7 25m9-15 6 6-6 6-6-6 6-6Z"],["Чёрное солнце","M16 8a8 8 0 1 0 0 16 8 8 0 1 0 0-16Zm0-5v2m0 22v2M3 16h2m22 0h2M7 7l2 2m14 14 2 2M7 25l2-2M23 9l2-2"],["Три знака","M16 3 28 25H4L16 3Zm0 7 3 4-3 4-3-4 3-4Zm-5 10v2m10-2v2"]]]};
const variantDefaults={"fort-text":["Укреплённая позиция на каменном выступе. Подходит для сценария обороны рубежа.","Две башни охраняют проход. В миссии их можно считать двумя отдельными целями.","Крепость с внутренним двором. Подходит для сценария штурма или удержания центра.","Ворота в укреплённой стене. Можно сделать их целью прорыва или защиты.","Одинокая главная башня. Подходит для сценария удержания одной ключевой точки."],"ruins-text":["Разрушенная арка над старой дорогой. Под ней можно разместить цель разведки.","Пара уцелевших колонн среди развалин. Их удобно использовать как ориентир для поиска.","Завал камней перекрыл проход. Может стать местом поисковой миссии.","Упавший шпиль у разрушенного здания. Подходит как ориентир для сценария с реликвией.","Остатки стены у края руин. Здесь можно поставить цель, если это нужно сценарию."],"gate-text":["Арка с рунами. Может связать две точки, если организатор объявит маршрут.","Каменное кольцо перехода. Организатор может связать его с другими вратами.","Нестабильный разлом. Подходит как цель для миссии, в которой его нужно исследовать.","Две стелы обозначают вход. Можно назначить их ориентиром для поиска выхода.","Зеркальная арка. Может быть входом в отдельный сценарий, если это объявлено заранее."],"power-text":["Круглый маркер для цели миссии. Позволяет показать точное место на карте.","Очертания рунного круга. Подходит для сценария защиты или срыва ритуала.","Высокий камень, вокруг которого можно разыграть миссию на удержание.","Место, где сгущается магический вихрь. Подходит для задания на исследование.","Три камня образуют святилище. Организатор может привязать здесь сюжетную цель."],"event-text":["Метка дополнительного события. Название и условия задаёт организатор.","Запечатанное предупреждение. Используй для события с условием, которое объявят отдельно.","Сломанная маска на месте происшествия. Подходит для тайны, которую можно разыграть по желанию.","За этим местом кто-то наблюдает. Можно отметить точку разведки для дополнительного задания.","Сигнал тревоги. Можно отметить место, куда ведёт новое объявление организатора."],"relic-text":["Закрытый сундук. Подходит для поисковой миссии или сопровождения находки.","Осколок древнего венца. Может стать целью сюжетного задания кампании.","Футляр со священной реликвией. Подходит для миссии по охране находки.","Запечатанный свиток. Организатор может отметить место, где нашли важное послание.","Кубок, который ищут обе стороны. Можно использовать как сюжетную находку."],"omen-text":["Звезда упала поблизости. Метка может указать место для разведки или поиска осколка.","Лунное затмение отмечает место необычного явления. Условия события объявляются отдельно.","Под дурной звездой замечено странное явление. Можно отметить необязательную цель.","Чёрное солнце над местностью. Подходит как знак начала сюжетного события.","Три знака появились на камнях. По ним можно отметить место загадки или поиска."]};
const baseObjectKeys=new Set(Object.values(keyForObject));
function variantId(id){
 const m=/^([a-z]+-text):([1-5])$/.exec(id);
 return m&&Object.hasOwn(objectCardIcons,m[1])?{key:m[1],n:Number(m[2])}:null;
}
function isPrimary(id){const v=variantId(id);return Object.hasOwn(keyForObject,id)||!!(v&&baseObjectKeys.has(v.key));}
function isExtra(id){const v=variantId(id);return !!(v&&!baseObjectKeys.has(v.key));}
function unpackObjects(raw){
 if(isPrimary(raw))return [raw];
 if(typeof raw!=='string'||!raw.startsWith('@'))return [''];
 const parts=raw.slice(1).split('|');
 return parts.length===2?[isPrimary(parts[0])?parts[0]:'',...new Set(parts[1].split(',').filter(isExtra))]:[''];
}
function packObjects(main,...extra){
 main=isPrimary(main)?main:'';
 const list=[...new Set(extra.filter(isExtra))];
 return list.length?'@'+main+'|'+list.join(','):main;
}
function validObjectValue(val){
 if(val==='')return true;
 const decoded=unpackObjects(val);
 return !!decoded.some(Boolean)&&packObjects(...decoded)===val;
}
const labels={"17":"Крепость","47":"Крепость","16":"Врата Царств","27":"Врата Царств","60":"Врата Царств"}, $=id=>document.getElementById(id);
const tiles=[...document.querySelectorAll('.tile')], buttons=[...document.querySelectorAll('.style')];const pinnedMapId=p=>Number.isInteger(p?.pinnedMap)&&p.pinnedMap>=0&&p.pinnedMap<maps.length?p.pinnedMap:3;
let PRIMARY_MAP=pinnedMapId(boot.panel),current=PRIMARY_MAP,last=null,mapPrefs={},archiveMapCard=null;
const grid=MAP_GEOMETRY, byId=new Map(grid.map(t=>[t.id,t])), byNumber=new Map(grid.map(t=>[t.n,t]));
const tileNodes=new Map(tiles.map(el=>[+el.dataset.n,el]));
const numberOf=id=>String(byId.get(Number(id))?.n??"—").padStart(2,"0");
function mapArtworkSrc(index,archived=false){return index===3&&!archived?CURRENT_ASH_MAP_ART:maps[index].src;}
function setMapArtwork(index){
 const src=mapArtworkSrc(index,!!visibleSnapshot&&visibleSnapshot.ashArt!=='mixed-v1'),art=$('artwork');
 art.setAttribute('preserveAspectRatio',src===CURRENT_ASH_MAP_ART?'xMidYMid slice':'xMidYMid meet');
 if(art.getAttribute('href')===src)return;
 art.setAttribute('href',src);art.setAttributeNS('http://www.w3.org/1999/xlink','href',src);
 document.querySelector('.hero').style.setProperty('--hero','url("'+new URL(src,document.baseURI).href+'")');
}
function show(i){if(!edit||mapRecord(i)?.removed)i=PRIMARY_MAP;if(!maps[i])return;useMapTerritories(i);current=i;setMapArtwork(i);displayMapCard(i);buttons.forEach((b,j)=>b.setAttribute('aria-pressed',j===i));renderObjects();}
function updateTileContent(){
 const n=selectedHex;
 if(!n)return;
 syncCard();
 $('tile-title').textContent='Гекс '+numberOf(n);
 const [main,...badges]=unpackObjects(objectAt(n)), [extra,...others]=badges, label=titleForEntry(main);
 $('tile-object').textContent=artMapId()===3&&labels[n]&&main==='Крепость'?'Главная крепость · '+names[n===17?1:2]:label||'Объект не отмечен';
 $('tile-effect').textContent=main?copyForEntry(main):'';
 $('tile-effect').hidden=!$('tile-effect').textContent;
 $('tile-badge-info').hidden=!extra;
 $('tile-badge-title').textContent=titleForEntry(extra);
 $('tile-badge-effect').textContent=copyForEntry(extra);
 $('tile-badge-effect').hidden=!$('tile-badge-effect').textContent;
 const more=$('tile-more-badges'),signature=JSON.stringify(others.map(id=>[id,copyForEntry(id)]));
 if(more.dataset.entries!==signature){
  more.dataset.entries=signature;
  more.replaceChildren(...others.map(id=>{
   const d=document.createElement('details'), summary=document.createElement('summary'),p=document.createElement('p');
   summary.textContent=titleForEntry(id);p.textContent=copyForEntry(id)||'Описание не открыто.';
   d.append(summary,p);return d;
  }));
 }
}
function card(n){
 if(!byId.has(n))return;
 last=tiles.find(t=>+t.dataset.n===n);
 selectedHex=n;slotKey='main';actionBadge='';
 const [placed]=unpackObjects(objectAt(n));
 groupKey=variantId(placed)?.key??keyForObject[placed]??'fort-text';
 updateTileContent();
 tiles.forEach(x=>x.classList.toggle('selected',+x.dataset.n===n));
 $('jump').value=n;
 if(!$('territory').open){$('territory').showModal();$('territory').scrollTop=0;}
}
buttons.forEach((b,i)=>b.addEventListener('click',()=>{if(edit){show(i);refresh()}}));
tiles.forEach(t=>{
 const n=+t.dataset.n;
 for(const ev of ['pointerenter','focus'])t.addEventListener(ev,()=>{hotHex=n});
 t.addEventListener('click',e=>tileAction(n,e.shiftKey));
 t.addEventListener('keydown',e=>{if(e.key===' '||e.key==='Enter'){e.preventDefault();tileAction(n,e.shiftKey)}});
});
for(const t of grid){const o=document.createElement('option');o.value=t.id;o.textContent='Гекс '+numberOf(t.id);$('jump').append(o);}
$('jump').addEventListener('change',e=>card(+e.target.value));
for(const id of ['tile-back','tile-close'])$(id).onclick=()=>{if($('territory').open)$('territory').close()};
$('territory').addEventListener('close',()=>{if($('territory').open)return;selectedHex=0;$('jump').value='';tiles.forEach(x=>x.classList.remove('selected'));last?.focus({preventScroll:true});});






// Сетка, владения и локальное состояние карты
const sectionLayer=$('border-layer'), NAMESPACE='http://www.w3.org/2000/svg';
const lowerExample=new Set([45,46,47,48,49,53,59]);
const upperExample=new Set([...lowerExample].map(i=>64-i));
const vectors=[[35.35,-60.7],[70.7,0],[35.35,60.7],[-35.35,60.7],[-70.7,0],[-35.35,-60.7]];
const hexGeometry=new Map(grid.map(t=>[t.id,{
 points:Array.from({length:6},(_,i)=>vertex(t,i).join(',')).join(' '),
 neighbors:vectors.map(([dx,dy])=>grid.find(x=>Math.abs(x.x-t.x-dx)<2&&Math.abs(x.y-t.y-dy)<2)?.id)
}]));
let zoneStamp=null,marksStamp=null;
function svgNode(t, attrs){const node=document.createElementNS(NAMESPACE,t);Object.entries(attrs).forEach(([k,v])=>node.setAttribute(k,String(v)));return node;}
function vertex(t,i){const a=Math.PI*i/3;return [+(t.x+39.6*Math.sin(a)).toFixed(2),+(t.y-39.6*Math.cos(a)).toFixed(2)];}
let playOwners=new Map(), preview=null, visibleSnapshot=null;
let layer='owned', edit=false, objectPlacement=false, slotKey='main', groupKey='fort-text', actionBadge='', selectedHex=0, brush='off',hotHex=0,copy=null,objects={}, undoStack=[],redoStack=[];
const defaults=Object.fromEntries([...upperExample].map(id=>[id,1]).concat([...lowerExample].map(id=>[id,2])));
let starts={}, results={}, startConfigured=boot.map?.startConfigured===true;
function safeAssignments(input){
 return Object.fromEntries(Object.entries(input||{}).filter(([id,val])=>/^([1-9]|[1-5][0-9]|6[0-3])$/.test(id)&&Number.isInteger(val)&&val>=0&&val<=8));
}
try{
 const saved=boot.map;
 if(saved&&saved.version===1){starts=safeAssignments(saved.starts);startConfigured ||= Object.keys(starts).length>0;results=safeAssignments(saved.results);objects=Object.fromEntries(Object.entries(saved.objects||{}).filter(([id,val])=>/^([1-9]|[1-5][0-9]|6[0-3])$/.test(id)&&validObjectValue(val)))}
}catch{/* Invalid map state is not applied. */}
const territoryState=()=>({starts,results,objects,startConfigured});
let primaryTerritories=territoryState();
function useMapTerritories(index){
 if(index===current)return;
 if(current===PRIMARY_MAP)primaryTerritories=territoryState();
 const saved=index===PRIMARY_MAP?primaryTerritories:panelData.mapTerritories?.[index];
 ({starts,results,objects,startConfigured}=structuredClone(saved??{starts:{},results:{},objects:{},startConfigured:false}));
 undoStack=[];redoStack=[];
}
function bindTerritories(){
 if(current===PRIMARY_MAP)primaryTerritories=territoryState();
 else (panelData.mapTerritories??={})[current]=territoryState();
}
let mapBatch=null,mapWrite=false,mapNeedsReview=false;
const brushQueue=new Map();
function mapBusy(){return !!mapBatch||mapWrite;}
function showMapWrite(text,failed=false){
 syncNotice(text,failed);
 $('brush-status').textContent=text;
 $('edit-status').textContent=text;
}
function drawMapChange(){
 playOwners=battlesThrough(tourValue);
 refresh();
}
function createMapBatch(old,history=null){
 mapNeedsReview=false;mapBatch={old,history,timer:0};
 $('tour').disabled=true;
 showMapWrite('Правка карты ждёт сохранения…');
}
async function flushMap(){
 const batch=mapBatch;if(!batch||mapWrite)return;
 clearTimeout(batch.timer);
 mapWrite=true;
 let committed=false;
 showMapWrite('Сохраняю карту…');
 const auditBefore=panelData.audit.slice();
 try{
  const prev=JSON.parse(batch.old);
  const oldOverrides=(prev[4]??{})[tourValue]??{};
  const newOverrides=panelData.territoryOverrides?.[tourValue]??{};
  const affected=grid.filter(t=>[starts,results,objects].some((entry,i)=>entry[t.id]!==prev[i][t.id])||
    oldOverrides[t.id]!==newOverrides[t.id]).map(t=>numberOf(t.id));
  if(affected.length)audit(batch.history?'Изменена история карты':'Изменена карта','Гексы '+affected.join(', '));
  bindTerritories();
  const remote=await sendMapState(copyState());
  committed=true;
  if(remote)installState(remote,true);
  else if(batch.history){
   const {from,to}=batch.history;
   from.pop();to.push(batch.old);
  }else{
   undoStack.push(batch.old);if(undoStack.length>120)undoStack.shift();redoStack=[];
  }
  syncButton.hidden=true;
  drawMapChange();
  showMapWrite('Карта сохранена в общем журнале.');
 }catch(error){
  panelData.audit=auditBefore;
  restoreMapSnapshot(batch.old);
  bindTerritories();drawMapChange();
  mapNeedsReview=true;
  showMapWrite('Правка не подтверждена. '+error.message+(brushQueue.size?' Клики в очереди не применены.':''),true);
  syncButton.hidden=false;
 }finally{
  const queued=[...brushQueue];brushQueue.clear();
  mapBatch=null;mapWrite=false;$('tour').disabled=false;
  if(committed&&queued.length)apply(()=>{
   for(const [id,value] of queued)if(value!==owner(id))setOwner(id,value);
  },true);
 }
}
window.addEventListener('beforeunload',event=>{
 if(mapBusy()){event.preventDefault();event.returnValue='';}
});
document.addEventListener('click',event=>{
 if(!mapBusy()||!event.target.closest?.('#organizer, #open-organizer, .inline-edit, [data-edit-card], .style, #tile-pair, #edit-toggle, #place-map-objects, .bar form, #online-sync + button'))return;
 event.preventDefault();event.stopImmediatePropagation();
},true);
const owner=(id)=>(current===PRIMARY_MAP?playOwners.get(id):undefined)??(visibleSnapshot?.results??results)[id]??(visibleSnapshot?.starts??starts)[id]??(showExample()?defaults[id]:0)??0;
const codes=['','A','B','C','D','E','F','G','H'];
const defaultSideName=['Нейтрально','Сторона А','Сторона Б','Сторона В','Сторона Г','Сторона Д','Сторона Е','Сторона Ж','Сторона З'];
const palette=['','#47a8f3','#ff9a4f','#4de3a1','#c597f7','#f2d955','#ef83a3','#63ddec','#e4e6ed'];
const edge=['','#a6dcff','#ffd0a1','#a5ffce','#e6cbff','#fff2ab','#ffc4d8','#c1f9ff','#fff'];
const names=defaultSideName.slice();
let currentSides=[1,2], layoutSides='';
const sideId=code=>codes.indexOf(code);
const sideName=code=>names[sideId(code)]||String(code??'');
const supportedSide=id=>Number.isInteger(id)&&id>=0&&id<=8;
const activeSides=()=>[1,2,...Object.keys(panelData.extraSides??{}).map(Number).filter(x=>x>=3&&supportedSide(x)).sort((a,b)=>a-b)];

function sideRemovalBlock(panel,map,id){
 const code='ABCDEFGH'[id-1];
 if((panel?.people??[]).some(p=>!p.removed&&p.side===code))return 'Сначала переведи участников в другую сторону.';
 const matches=panel?.matches??[];
 if(matches.some(g=>g.result==='Назначен'&&(Number(g.aSide)===id||Number(g.bSide)===id)))return 'Есть назначенные или начатые бои. Сначала заверши их или переназначь пару.';
 const baseline={...map?.starts,...map?.results},latest={...baseline};
 const owns=o=>Object.values(o??{}).some(x=>Number(x)===id);
 const rounds=panel?.rounds??[],firstOpen=rounds.find(r=>!r.closed)?.id??rounds.at(-1)?.id??1;
 let currentOwner=!rounds.length&&owns(latest);
 for(const r of rounds){
  for(const g of matches.filter(g=>g.tour===r.id)){
   const winner=g.result==='Победа А'?Number(g.aSide??1):g.result==='Победа Б'?Number(g.bSide??2):0;
   if(g.hex&&winner)latest[g.hex]=winner;
  }
  Object.assign(latest,panel.territoryOverrides?.[r.id]??{});
  if(r.id>=firstOpen&&owns(latest))currentOwner=true;
 }
 if(currentOwner||Object.values(panel?.mapTerritories??{}).some(scope=>owns({...scope?.starts,...scope?.results})))
  return 'Сначала передай или обнули владения этой стороны на картах.';
 return '';
}
function sideHasHistory(panel,id){
 const inGame=g=>Number(g.aSide)===id||Number(g.bSide)===id;
 const inMap=x=>[x?.starts,x?.results,x?.battleOwners].some(o=>Object.values(o??{}).some(v=>Number(v)===id));
 const here=p=>(p?.matches??[]).some(inGame)||(p?.archive??[]).some(x=>x.extraSides?.[id]||x.retiredSides?.[id]||inMap(x)||(x.matches??[]).some(inGame))||
  Object.values(p?.territoryOverrides??{}).some(o=>Object.values(o??{}).some(v=>Number(v)===id));
 return here(panel)||(panel?.campaignHistory??[]).some(x=>here(x.panel)||x.panel?.extraSides?.[id]||x.panel?.retiredSides?.[id]||inMap(x.map));
}

function sidePresentation(snapshot){
 const extra=snapshot?snapshot.extraSides:panelData.extraSides;
 const ab=snapshot?.sideNames??panelData.sideNames;
 const ids=[1,2,...Object.keys(extra??{}).map(Number).filter(x=>x>=3&&supportedSide(x)).sort((a,b)=>a-b)];
 return [ids,ids.map(id=>(id<=2?ab?.[id-1]:extra?.[id])||defaultSideName[id])];
}
function syncSideLayout(){
 const stamp=JSON.stringify(currentSides.map(id=>[id,names[id]]));
 if(stamp===layoutSides)return;
 layoutSides=stamp;
 const assign=$('assign-side');assign.replaceChildren(...[0,...currentSides].map(id=>new Option(names[id],id)));
 for(const node of document.querySelectorAll('[data-extra-brush]'))node.remove();
 for(const id of currentSides){
  let b=document.querySelector('[data-brush="'+id+'"]');
  if(!b){b=document.createElement('button');b.type='button';b.className='btn brush';b.dataset.brush=id;b.dataset.extraBrush='';b.onclick=()=>chooseBrush(String(id));document.querySelector('[data-brush="0"]').before(b);}
  const dot=document.createElement('span'),kbd=document.createElement('kbd');dot.className='side-dot';dot.style.background=palette[id];kbd.textContent=id;b.replaceChildren(dot,document.createTextNode(' '+names[id]+' '),kbd);
 }
}
const showExample=()=>current===PRIMARY_MAP&&!preview&&!visibleSnapshot&&!startConfigured&&!Object.keys(results).length;
function side(t){return owner(t.id)}
function syncCard(){
 if(!selectedHex)return;
 const currentOwner=owner(selectedHex);
 $('tile-zone').textContent='Зона: '+names[currentOwner]+'.';
 $('tile-editor').hidden=!edit;
 $('tile-back').textContent=edit&&!objectPlacement?'← К карте без сохранения':'← К карте';
 $('tile-back').setAttribute('aria-label',edit?'К карте без сохранения':'К карте');
 $('assign-label').textContent='Владелец';
 $('assign-side').value=String(currentOwner);
 $('save-tile').textContent='Сохранить гекс';
 const manual=panelData.territoryOverrides?.[tourValue];
 $('undo-result').hidden=current===PRIMARY_MAP&&Object.hasOwn(manual??{},selectedHex)?false:!Object.hasOwn(results,selectedHex);
 $('undo-result').textContent='Отменить ручное владение';
 $('tile-ownership-tools').hidden=objectPlacement;
 const [main,...badges]=unpackObjects(objectAt(selectedHex));
 if(!badges.includes(actionBadge))actionBadge=badges[0]??'';
 setPickerValues(main,actionBadge);
 updateObjectPicker();
 $('move-target').value='';
 $('edit-status').textContent='';
 battleTarget(selectedHex);
}
function artMapId(){
 const id=visibleSnapshot?.map;
 return maps[id]&&Number.isInteger(id)?id:current;
}
function refresh(){
 const mode=2;
 $('style-picker').hidden=!edit;
 if(edit)buttons.forEach((b,i)=>{const img=b.querySelector('img');if(!mapRecord(i).removed&&!img.hasAttribute('src'))img.src=mapArtworkSrc(i);});
 if((!edit&&current!==PRIMARY_MAP)||mapRecord(current)?.removed)show(PRIMARY_MAP);
 setMapArtwork(artMapId());
 syncSideLayout();
 const zones=new Map(grid.map(t=>[t.id,side(t)]));
 const stamp=[...zones.values()].join(',');
 for(const t of grid){
  const tile=tileNodes.get(t.id),label='Гекс '+numberOf(t.id)+', '+names[zones.get(t.id)];
  if(tile&&tile.getAttribute('aria-label')!==label)tile.setAttribute('aria-label',label);
 }
 if(zoneStamp!==stamp){
  zoneStamp=stamp;
  const fills=svgNode('g',{}),outlines=svgNode('g',{});
  for(const t of grid){
   const s=zones.get(t.id);
   if(!s)continue;
   const {points,neighbors}=hexGeometry.get(t.id);
   fills.append(svgNode('polygon',{points,fill:palette[s],class:'territory-fill','data-zone':s,'data-hex':t.id,stroke:edge[s],'stroke-opacity':'.72','stroke-width':'.9'}));
   neighbors.forEach((neighbor,i)=>{
    if(zones.get(neighbor)===s)return;
    const [x1,y1]=vertex(t,i),[x2,y2]=vertex(t,(i+1)%6);
    const line={x1,y1,x2,y2,'stroke-linecap':'round','data-zone':s};
    outlines.append(svgNode('line',{...line,stroke:'#111922','stroke-width':4.8}));
    outlines.append(svgNode('line',{...line,stroke:edge[s],class:'territory-edge'}));
   });
  }
  sectionLayer.replaceChildren(fills,outlines);
 }
 const counts=Array(9).fill(0);for(const t of grid){const id=side(t);if(supportedSide(id))counts[id]++}
 const neutral=$('count-n').parentElement,key=neutral.parentElement;
 key.querySelectorAll('[data-extra-key]').forEach(x=>x.remove());
 for(const id of currentSides.filter(i=>i>2)){
  const group=document.createElement('span'),dot=document.createElement('i'),label=document.createElement('b'),count=document.createElement('strong');
  group.dataset.extraKey=id;group.title=names[id];dot.className='side-dot';dot.style.background=palette[id];label.textContent=names[id];count.className='zone-total';count.textContent=counts[id];group.append(dot,label,count);key.insertBefore(group,neutral);
 }
 $('count-a').textContent=names[1];$('count-a').parentElement.title=names[1];
 $('total-a').textContent=counts[1];
 $('count-b').textContent=names[2];$('count-b').parentElement.title=names[2];
 $('total-b').textContent=counts[2];
 $('count-n').textContent='Нейтрально';
 $('total-n').textContent=counts[0];
 $('map-layer-caption').textContent=showExample()?'Владение · стартовая схема':'Владение';
 const placement=!!(edit&&objectPlacement);
 $('edit-toggle').setAttribute('aria-pressed',String(edit&&!placement));
 $('edit-toggle').textContent=edit&&!placement?'Закрыть редактор карты':'Редактор карты';
 $('place-map-objects').hidden=!canEdit||!!preview;
 $('place-map-objects').setAttribute('aria-pressed',String(placement));
 $('place-map-objects').textContent=placement?'Завершить расстановку':'Расставить объекты';
 $('place-map-help').hidden=!placement;
 $('brush-bar').hidden=!edit||placement; $('mapbox').classList.toggle('paint',edit&&brush!=='off');
 document.querySelectorAll('.brush').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.brush===brush)));
 $('undo').disabled=!undoStack.length; $('redo').disabled=!redoStack.length;
 renderObjects();
 $('border-note').textContent=placement?'Расстановка объектов не меняет сторону гекса.':edit?(layer==='start'?'Выбери гекс и назначь стартовую сторону. Изменения сохраняются в общем журнале.':'Выбери гекс, чтобы изменить владельца или объект. Результат боя в журнале сохранится.'):(showExample()?'Синий — сторона А, оранжевый — сторона Б. Реальная стартовая разметка ещё не задана.':layer==='start'?'Показана сохранённая стартовая разметка.':counts.slice(1).every(n=>n===0)?'Владений на этот тур пока нет.':'Показаны владения на выбранный тур.');
 if(selectedHex)updateTileContent();
}
{
 const box=$('mapbox'),svg=box.querySelector('svg'),plus=$('map-zoom-in'),minus=$('map-zoom-out'),reset=$('map-zoom-reset'),level=$('map-zoom-level');
 const original=svg.viewBox.baseVal,W=original.width,H=original.height;
 let zoom=1,left=0,top=0,drag=null,touch=null,blockClickUntil=0;
 const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
 const middle=()=>{const r=svg.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}};
 const point=({x,y})=>new DOMPoint(x,y).matrixTransform(svg.getScreenCTM().inverse());
 function draw(){
  const w=W/zoom,h=H/zoom;
  left=clamp(left,0,W-w);top=clamp(top,0,H-h);
  svg.setAttribute('viewBox',`${left} ${top} ${w} ${h}`);
  box.classList.toggle('map-magnified',zoom>1);
  minus.disabled=reset.disabled=zoom<=1;plus.disabled=zoom>=4;
  level.textContent=Math.round(zoom*100)+'%';
 }
 function scale(next,from=middle(),to=from){
  const z=clamp(next,1,4),p=point(from),q=point(to),ratio=zoom/z;
  left=p.x-(q.x-left)*ratio;top=p.y-(q.y-top)*ratio;zoom=z;draw();
 }
 plus.onclick=()=>scale(zoom*1.25);
 minus.onclick=()=>scale(zoom/1.25);
 reset.onclick=()=>scale(1);
 svg.addEventListener('wheel',e=>{
  if(e.ctrlKey||e.metaKey||!e.deltaY||!e.cancelable)return;
  if(e.deltaY>0&&zoom<=1)return;
  e.preventDefault();
  const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?120:1);
  scale(zoom*Math.exp(-clamp(dy,-160,160)*.0024),{x:e.clientX,y:e.clientY});
 },{passive:false});
 svg.addEventListener('pointerdown',e=>{
  if(e.pointerType==='touch'||e.button!==0||zoom<=1)return;
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
 });
 svg.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId||!e.buttons)return;
  if(!drag.moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6)return;
  if(!drag.moved){drag.moved=true;svg.setPointerCapture(e.pointerId);box.classList.add('map-panning')}
  scale(zoom,drag,{x:e.clientX,y:e.clientY});drag.x=e.clientX;drag.y=e.clientY;
 });
 const stopDrag=e=>{
  if(!drag||drag.id!==e.pointerId)return;
  if(drag.moved)blockClickUntil=performance.now()+350;
  box.classList.remove('map-panning');drag=null;
 };
 for(const name of ['pointerup','pointercancel','lostpointercapture'])svg.addEventListener(name,stopDrag);
 svg.addEventListener('pointerleave',e=>{if(drag&&!drag.moved)stopDrag(e)});
 const touchPoint=t=>({x:t.clientX,y:t.clientY});
 const two=(a,b)=>({x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2,d:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)});
 svg.addEventListener('touchstart',e=>{
  if(e.touches.length>=2){if(e.cancelable)e.preventDefault();touch={...two(e.touches[0],e.touches[1]),moved:true};}
  else if(e.touches.length===1){touch={...touchPoint(e.touches[0]),moved:false};}
 },{passive:false});
 svg.addEventListener('touchmove',e=>{
  if(!touch)return;
  if(e.touches.length>=2){
   if(e.cancelable)e.preventDefault();
   const pos=two(e.touches[0],e.touches[1]);
   if(pos.d>=5&&touch.d>=5)scale(zoom*pos.d/touch.d,touch,pos);
   touch={...pos,moved:true};return;
  }
  if(e.touches.length!==1||zoom<=1)return;
  const pos=touchPoint(e.touches[0]);
  if(!touch.moved&&Math.hypot(pos.x-touch.x,pos.y-touch.y)<6)return;
  if(e.cancelable)e.preventDefault();
  scale(zoom,touch,pos);touch={...pos,moved:true};
 },{passive:false});
 const stopTouch=e=>{
  if(touch?.moved){blockClickUntil=performance.now()+350;if(e.cancelable)e.preventDefault();}
  touch=e.touches.length===1?{...touchPoint(e.touches[0]),moved:true}:null;
 };
 svg.addEventListener('touchend',stopTouch,{passive:false});
 svg.addEventListener('touchcancel',stopTouch,{passive:false});
 svg.addEventListener('click',e=>{
  if(e.detail&&performance.now()<blockClickUntil){e.preventDefault();e.stopImmediatePropagation();}
 },true);
 for(const id of ['tour','style-picker'])$(id)?.addEventListener('change',()=>scale(1));
 $('map-current-view').addEventListener('click',()=>scale(1));
 draw();
}
$('edit-toggle').addEventListener('click',()=>{if(!canEdit||preview||mapBusy())return;edit=objectPlacement?true:!edit;objectPlacement=false;brush='off';refresh()});
function setOwner(id,side){
 if(current!==PRIMARY_MAP){results[id]=side;return;}
 const overrides=(panelData.territoryOverrides??={})[tourValue]??={};
 overrides[id]=side;
}
$('save-tile').addEventListener('click',()=>{
 if(!edit||objectPlacement||!selectedHex)return;
 const side=+$('assign-side').value;
 if(side!==0&&!activeSides().includes(side))return;
 const previous=owner(selectedHex);
 apply(()=>{
  if(side!==previous)setOwner(selectedHex,side);
 });
});
$('undo-result').addEventListener('click',()=>{
 if(!edit||objectPlacement||!selectedHex)return;
 apply(()=>{
  const manual=panelData.territoryOverrides?.[tourValue];
  if(current===PRIMARY_MAP&&Object.hasOwn(manual??{},selectedHex)){delete manual[selectedHex];return;}
  delete results[selectedHex];
 });
});

// Кисть, перенос объектов, история действий и горячие клавиши
function objectAt(n){
 const values=visibleSnapshot?.objects??objects, raw=Object.hasOwn(values,n)?values[n]:(artMapId()===3?labels[n]||'':'');
 if(canEdit&&!preview)return raw;
 const [main,...extras]=unpackObjects(raw);
 return packObjects(entryMode(main)==='hidden'?'':main,...extras.filter(entry=>entryMode(entry)!=='hidden'));
}
function entryMode(id){
 if(!id)return 'public';
 let key=id;
 const old=keyForObject[id];
 if(old){
  const copy=visibleSnapshot?(visibleSnapshot.cardCopy??{}):liveIconCopy;
  const n=Number(copy['icon:'+old]);
  key=old+':'+(Number.isInteger(n)&&n>=1&&n<=5?n:objectCardIcons[old][1]);
 }
 const mode=objectVisibility[key];
 return mode==='hidden'||mode==='description'?mode:'public';
}
function guestMode(){return !canEdit||!!preview;}
function visibilityLabel(mode){return mode==='hidden'?'Скрыт от игроков':mode==='description'?'Описание скрыто':'Видно игрокам';}
function hasVisibleDescription(id){return !guestMode()||entryMode(id)==='public';}
const markers={'Крепость':'fort','Руины':'ruins','Врата Царств':'gate','Место Силы':'power'};
function renderObjects(){
 const marks=$('object-marks'), ids=grid.map(t=>objectAt(t.id));
 const stamp=JSON.stringify(ids);
 if(marksStamp===stamp)return;
 marksStamp=stamp;
 marks.replaceChildren();
 function draw(t,id,x,y,r){
  const found=variantId(id);
  const title=found?editorNames[found.key]+' · '+objectCardIcons[found.key][2][found.n-1][0]:id;
  const g=svgNode('g',{'data-map-object':id,'data-object-hex':t.id});
  const label=svgNode('title',{});label.textContent=title;
  g.append(label,svgNode('circle',{cx:x,cy:y,r,fill:'#131a15',stroke:found?objectCardIcons[found.key][0]:'#e9cf9c','stroke-width':1.2}));
  const size=r===13?22:17;
  if(found){
   const [c,,opts]=objectCardIcons[found.key];
   const symbol=svgNode('svg',{x:x-size/2,y:y-size/2,width:size,height:size,viewBox:'0 0 32 32','aria-hidden':'true'});
   symbol.append(svgNode('path',{d:opts[found.n-1][1],fill:'none',stroke:c,'stroke-width':2.2,'stroke-linecap':'round','stroke-linejoin':'round'}));
   g.append(symbol);
  }else if(markers[id])g.append(svgNode('use',{x:x-size/2,y:y-size/2,width:size,height:size,href:'#'+markers[id]}));
  marks.append(g);
 }
 // Use a lower arc so the hex number stays clear at the top.
 grid.forEach((t,index)=>{
  const [main,...extras]=unpackObjects(ids[index]),n=extras.length;
  if(main)draw(t,main,t.x,t.y+1,n>=2?12:13);
  if(!n)return;
  if(!main&&n===1){draw(t,extras[0],t.x,t.y+5,13);return;}
  if(main&&n===1){draw(t,extras[0],t.x+21,t.y+10,9);return;}
  const options=main?
   {2:[[-23,3],[23,3]],3:[[-23,3],[0,25],[23,3]],4:[[-23,0],[-13,21],[13,21],[23,0]],
    5:[[-23,-1],[-19,17],[0,25],[19,17],[23,-1]]}:
   {2:[[-13,5],[13,5]],3:[[-16,2],[0,19],[16,2]],4:[[-13,-1],[13,-1],[-13,20],[13,20]],
    5:[[-23,-1],[-19,17],[0,25],[19,17],[23,-1]]};
  const slots=options[Math.min(n,5)];
  slots.forEach(([dx,dy],i)=>{
   const x=t.x+dx,y=t.y+dy;
   if(n>5&&i===2){
    marks.append(svgNode('circle',{cx:x,cy:y,r:8.5,fill:'#131a15',stroke:'#e9cf9c','stroke-width':1.2}));
    const count=svgNode('text',{x,y:y+3.1,fill:'#f7e6bc','font-size':9,'text-anchor':'middle','pointer-events':'none','data-extra-count':n-4});
    count.textContent='+'+(n-4);marks.append(count);
   }else{
    const id=extras[n>5&&i>2?i-1:i];
    draw(t,id,x,y,n<4&&!main?10:8);
   }
  });
 });
}
const snapshot=()=>JSON.stringify([starts,results,objects,startConfigured,current===PRIMARY_MAP?panelData.territoryOverrides??{}:null]);
function restoreMapSnapshot(value){
 const [savedStarts,savedResults,savedObjects,savedConfig,overrides]=JSON.parse(value);
 starts=savedStarts;results=savedResults;objects=savedObjects;startConfigured=savedConfig;
 if(current===PRIMARY_MAP)panelData.territoryOverrides=overrides??{};
}
function apply(fn,batchBrush=false){
 if(mapWrite||(mapBatch&&!batchBrush)||mapSaving||missionSaving)return false;
 const old=snapshot();const seed=showExample()?defaults:null;fn();if(old===snapshot())return false;
 if(seed&&JSON.stringify(JSON.parse(old)[1])!==JSON.stringify(results)){starts={...seed,...starts};startConfigured=true;}
 if(JSON.stringify(JSON.parse(old)[0])!==JSON.stringify(starts))startConfigured=true;
 if(!mapBatch){
  createMapBatch(old);
  if(batchBrush)mapBatch.timer=setTimeout(flushMap,180);
 }
 drawMapChange();
 showMapWrite('Сохраняю карту…');
 if(!batchBrush)void flushMap();
 return true;
}
function historyStep(from,to){
 if(!edit||mapBusy()||mapSaving||missionSaving||!from.length)return;
 const old=snapshot();restoreMapSnapshot(from.at(-1));
 createMapBatch(old,{from,to});drawMapChange();
 void flushMap();
}
$('undo').onclick=()=>historyStep(undoStack,redoStack);
$('redo').onclick=()=>historyStep(redoStack,undoStack);
function chooseBrush(v){brush=v;if(v!=='off')tiles.forEach(x=>x.classList.remove('selected'));refresh();$('brush-status').textContent=v==='off'?'Кисть выключена. Клик по гексу откроет карточку.':'Выбрано: '+names[+v]+'. Клик по гексу сразу применяет цвет.';}
document.querySelectorAll('.brush').forEach(b=>b.onclick=()=>chooseBrush(b.dataset.brush));
$('place-map-objects').onclick=()=>{
 if(!canEdit||preview||mapBusy()||mapSaving||missionSaving)return;
 objectPlacement=!(edit&&objectPlacement);edit=objectPlacement;brush='off';refresh();
 if(objectPlacement){$('mapbox').scrollIntoView({block:'nearest'});}
};
function tileAction(n,open){
 if(!edit||brush==='off'||open){card(n);return}
 const v=+brush;
 if(mapWrite){brushQueue.set(n,v);showMapWrite('Сохраняю карту. Следующие гексы в очереди: '+brushQueue.size+'.');return}
 apply(()=>{if(v!==owner(n))setOwner(n,v)},true);
}
document.addEventListener('keydown',e=>{
 if(!edit||objectPlacement||$('territory').open||!$('organizer').hidden||/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)||e.target.isContentEditable)return;
 const ctrl=e.ctrlKey||e.metaKey,k=e.code;
 if(!ctrl&&/^Digit[0-8]$/.test(k)&&(+k.at(-1)===0||currentSides.includes(+k.at(-1)))){e.preventDefault();chooseBrush(k.at(-1));return}
 if(!ctrl&&e.key==='Escape'){chooseBrush('off');return}
 if(!ctrl)return;
 if(k==='KeyZ'){e.preventDefault();e.shiftKey?$('redo').click():$('undo').click();}
 if(k==='KeyY'){e.preventDefault();$('redo').click();}
 if(!hotHex)return;
 if(k==='KeyC'&&!getSelection()?.toString()){
  e.preventDefault();copy={side:layer==='start'?(starts[hotHex]??0):owner(hotHex),layer,object:objectAt(hotHex)};
  $('brush-status').textContent='Настройки гекса '+numberOf(hotHex)+' скопированы.';
 }
 if(k==='KeyV'&&copy){
  e.preventDefault();
  if(copy.layer!==layer){$('brush-status').textContent='Переключись на тот же вид карты, чтобы вставить настройки.';return}
  apply(()=>{if(copy.side!==owner(hotHex))setOwner(hotHex,copy.side);objects[hotHex]=copy.object});
 }
});
function mayEditObject(){return canEdit&&edit&&!preview&&selectedHex&&!mapBusy()&&!mapSaving&&!missionSaving;}
function saveObjectLayer(replacement){
 if(!mayEditObject())return false;
 const n=selectedHex,[main,...badges]=unpackObjects(objectAt(n));
 if(slotKey==='extra'){
  if(replacement!==''&&!isExtra(replacement))return false;
  if(replacement&&badges.includes(replacement)){$('edit-status').textContent='Эта метка уже на гексе.';return false;}
  if(!replacement&&!badges.includes(actionBadge))return false;
  if(replacement&&!multipleBadgesSupported&&badges.length){$('edit-status').textContent='Сервер пока поддерживает только одну метку.';return false;}
  const next=replacement?[...badges,replacement]:badges.filter(id=>id!==actionBadge);
  if(replacement)actionBadge=replacement;
  return apply(()=>{objects[n]=packObjects(main,...next)});
 }
 if(replacement!==''&&!isPrimary(replacement))return false;
 if(main===replacement){$('edit-status').textContent='Значок не изменился.';return false;}
 return apply(()=>{objects[n]=packObjects(replacement,...badges)});
}
$('save-object').onclick=()=>saveObjectLayer($(slotKey==='extra'?'assign-badge':'assign-object').value);
$('remove-object').onclick=()=>saveObjectLayer('');
$('move-object').onclick=()=>{
 if(!mayEditObject())return;
 const source=selectedHex,extra=slotKey==='extra',[main,...badges]=unpackObjects(objectAt(source));
 const to=byNumber.get(+$('move-target').value)?.id, value=extra&&badges.includes(actionBadge)?actionBadge:(!extra?main:'');
 if(!value||!to||to===source){$('edit-status').textContent='Введи номер другого гекса от 01 до 56.';return;}
 const [target,...dest]=unpackObjects(objectAt(to));
 if(extra?dest.includes(value)||(!multipleBadgesSupported&&dest.length):!!target){
  $('edit-status').textContent=extra?'Эту метку нельзя добавить к уже стоящим на целевом гексе.':'На целевом гексе уже есть основной объект.';return;
 }
 if(apply(()=>{
   objects[source]=extra?packObjects(main,...badges.filter(id=>id!==value)):packObjects('',...badges);
   objects[to]=extra?packObjects(target,...dest,value):packObjects(value,...dest);
 })){
  card(to);if(extra){actionBadge=value;setPickerLayer('extra');}
  $('edit-status').textContent='Сохраняю перенос…';
 }
};
refresh();

show(current);

// Настройки организатора, туры, версии миссий и правил, архив
const initialPanel=()=>({people:[],matches:[],rounds:Array.from({length:6},(_,i)=>({id:i+1,start:'',end:'',reason:'',closed:false})),teamA:5,teamB:5,roundCount:6,versions:{missions:{draft:null,live:[]},rules:{draft:null,live:[]}},archive:[]});
let panelData=initialPanel(),activePanel=null,roundId=1,tourValue=1;
try{const p=boot.panel;if(p?.rounds?.length&&p?.versions&&Array.isArray(p.archive))panelData=p}catch{}

const escHTML=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function storePanel(){return commitState()}
const fallbackCampaignName=document.querySelector('[data-campaign-name]').textContent;
const fallbackBrandDesign=+(document.body.dataset.brandDesign||1);
const fallbackEmblem=+(document.body.dataset.brandEmblem||0);
const emblemNames=['Маленькая корона','Обсидиановое затмение','Изумрудный разлом','Затмение','Пепельный герб','Врата Пепла'];
const campaignTitle=panel=>typeof panel?.campaignName==='string'&&panel.campaignName.trim()?panel.campaignName.slice(0,90):fallbackCampaignName;
const campaignStyle=panel=>[1,2,3].includes(panel?.brandDesign)?panel.brandDesign:fallbackBrandDesign;
const campaignEmblem=panel=>[0,1,2,3,4,5].includes(panel?.brandEmblem)?panel.brandEmblem:fallbackEmblem;
function applyCampaignBrand(name=campaignTitle(panelData),style=campaignStyle(panelData)){
 for(const el of document.querySelectorAll('[data-campaign-name]'))el.textContent=name;
 document.body.dataset.brandDesign=style;document.body.dataset.brandEmblem=campaignEmblem(panelData);
 document.title=name+' | Age of Sigmar';
}
function campaignSettings(){
 return '<h3>Название кампании</h3><p class="note">Здесь меняется название кампании, а не карты. Ссылка, туры и результаты останутся прежними.</p><form id="campaign-name-form"><label>Название <input id="campaign-name-input" maxlength="90" required value="'+escHTML(campaignTitle(panelData))+'"></label><label>Оформление шапки <select id="campaign-brand-style">'+['В стиле сайта','Золотой заголовок','С маленькой короной'].map((name,i)=>'<option value="'+(i+1)+'"'+(campaignStyle(panelData)===i+1?' selected':'')+'>'+name+'</option>').join('')+'</select></label><label id="campaign-emblem-field">Эмблема <select id="campaign-emblem">'+emblemNames.map((name,i)=>'<option value="'+i+'"'+(campaignEmblem(panelData)===i?' selected':'')+'>'+name+'</option>').join('')+'</select></label><div class="campaign-brand-preview" id="campaign-name-preview"></div><button type="submit" class="btn primary">Сохранить для всех</button></form>';
}
function wireCampaignSettings(msg){
 const form=$('campaign-name-form'),input=$('campaign-name-input'),selector=$('campaign-brand-style'),emblem=$('campaign-emblem'),output=$('campaign-name-preview');
 const show=()=>{output.dataset.previewDesign=selector.value;output.dataset.previewEmblem=emblem.value;$('campaign-emblem-field').hidden=selector.value!=='3';output.textContent=input.value.trim()||'Название кампании';};
 input.addEventListener('input',show);selector.addEventListener('change',show);emblem.addEventListener('change',show);show();
 form.onsubmit=e=>{
  e.preventDefault();if(!canEdit||preview)return;
  const name=input.value.replace(/\s+/gu,' ').trim(),style=+selector.value,badge=+emblem.value;
  if(!name||name.length>90||![1,2,3].includes(style)||!Object.hasOwn(emblemNames,badge))return msg('Проверь название и оформление шапки.');
  if(name===campaignTitle(panelData)&&style===campaignStyle(panelData)&&badge===campaignEmblem(panelData))return msg('Ничего не изменилось.');
  const before={campaignName:panelData.campaignName,brandDesign:panelData.brandDesign,brandEmblem:panelData.brandEmblem};
  panelData.campaignName=name;panelData.brandDesign=style;panelData.brandEmblem=badge;
  if(!tallyChanges('Изменено название кампании',name,before)){
   if(before.campaignName===undefined)delete panelData.campaignName;
   if(before.brandDesign===undefined)delete panelData.brandDesign;
   if(before.brandEmblem===undefined)delete panelData.brandEmblem;
   return msg('Не удалось сохранить название. Подтяни изменения и попробуй снова.');
  }
  msg('Название изменено для всех.');
 };
}
const tourOptions=(currentRound)=>panelData.rounds.map(r=>'<option value="'+r.id+'"'+(r.id===currentRound?' selected':'')+'>Тур '+r.id+(r.closed?' · в архиве':'')+'</option>').join('');
const getRound=id=>panelData.rounds.find(r=>r.id===id);
const liveFor=(kind,id)=>panelData.versions[kind].live.filter(x=>x.from<=id).sort((a,b)=>a.from-b.from||a.rev-b.rev).at(-1)||null;
const dateShift=(iso,n)=>{const a=new Date(iso+'T00:00:00Z');a.setUTCDate(a.getUTCDate()+n);return a.toISOString().slice(0,10)};
const fmt=z=>z?z.split('-').reverse().join('.'):'не назначена';
function contentSeed(kind){return panelData.versions[kind].draft||liveFor(kind,tourValue)||ruleBaseline()}
function panelSection(kind,reveal=false){
 if(kind?.startsWith('card:')){const [,key,n]=kind.split(':');return openCardEditor(key,Number(n)||null,!!n)}
 activePanel=kind;
 const d=$('panel-content');d.hidden=!kind;
 document.querySelectorAll('#organizer [data-panel]').forEach(e=>e.setAttribute('aria-expanded',String(e.dataset.panel===kind)));
 if(!kind){d.textContent='';return}
 const head='<div class="panel-actions"><button type="button" id="panel-back" class="btn">← Назад</button></div>';
 let content='';
 if(kind==='campaign')content=campaignSettings();
 if(kind==='rounds'){
  const r=getRound(roundId)||panelData.rounds[0];roundId=r.id;
  content='<h3>Туры и составы</h3><p class="note">Даты показывают расписание. Туры не переключаются по дате. Выбор номера здесь открывает его настройки. Для игроков следующий тур откроется после закрытия текущего. Если оставить окончание пустым, тур продлится 14 дней.</p><form id="round-config"><div class="panel-row"><label>Игроков на стороне А <input id="team-a" type="number" min="1" max="99" required value="'+panelData.teamA+'"></label><label>На стороне Б <input id="team-b" type="number" min="1" max="99" required value="'+panelData.teamB+'"></label><label>Всего туров <input id="round-count" type="number" min="1" max="24" required value="'+panelData.rounds.length+'"></label><button class="btn">Сохранить</button></div></form><hr><label>Тур <select id="panel-round">'+tourOptions(roundId)+'</select></label>';
  content+='<p><button type="button" class="btn" id="round-export">Скачать данные тура (JSON)</button></p>';
  content+='<details><summary>Новая кампания</summary><p class="note">Текущий сезон останется в архиве. Новый начнётся с тура 1 без результатов и захватов. Настройки, команды и начальная разметка останутся.</p><button type="button" class="btn" id="campaign-restart">Начать заново</button></details>';
  if(r.closed){
   const error=roundReopenError(panelData,r.id);
   content+='<div class="panel-line" id="round-archive-state"><strong>В архиве</strong><p class="note">Сохранение дат не открывает тур. Чтобы снова назначать бои, верни тур из архива.</p><div class="panel-actions"><button type="button" class="btn primary" id="round-reopen"'+(error?' disabled':'')+'>Вернуть тур из архива</button><button type="button" class="btn" id="round-preview">Посмотреть снимок</button></div>'+(error?'<p class="note">'+escHTML(error)+'</p>':'<p class="note">Матчи и исходный снимок сохранятся.</p>')+'</div>';
   if(correctionTour!==r.id)content+='<p><button type="button" class="btn" id="round-correct">Изменить даты или записи архива</button></p>';
  }
  if(!r.closed||correctionTour===r.id)content+='<form id="round-dates"><div class="panel-row"><label>Начало <input id="round-start" type="date" required value="'+r.start+'"></label><label>Окончание <input id="round-end" type="date" value="'+r.end+'"></label></div><label>Причина продления <input id="round-reason" maxlength="200" value="'+escHTML(r.reason)+'" placeholder="Нужна при продлении"></label><button class="btn '+(r.closed?'':'primary')+'">'+(r.closed?'Сохранить только даты':'Сохранить даты')+'</button></form>'+(r.closed?'<p class="note">Исправление тура '+r.id+'. Сохраняй изменения в каждом разделе.</p><div class="panel-actions"><button type="button" class="btn" id="round-correct-matches">Редактировать матчи</button><button type="button" class="btn" id="round-correct-missions">Редактировать миссии</button><button type="button" class="btn" id="round-correct-end">Завершить исправления</button></div>':'<p><button class="btn" id="round-close">Закрыть тур и создать снимок</button></p>');
 }
 if(kind==='people'||kind==='matches')content=formatExtra(kind);
 if(kind==='missions')content=missionManager();
 if(kind==='rules'){
   const v=panelData.versions[kind],h=kind==='missions'?'Миссии':'Правила',draft=contentSeed(kind);
   const start=v.draft?.from??tourValue;
   content='<h3>'+h+'</h3><p class="note">Существующая версия не затирается. Черновик видит только организатор. Опубликованная версия появится с выбранного тура.</p><form id="content-editor"><label>Название <input id="draft-title" required maxlength="120" value="'+escHTML(draft?.title||'')+'"></label><div class="rule-text-field"><div class="rule-text-label"><label for="draft-text">Текст</label><button class="btn" type="button" id="rule-expand" aria-label="Развернуть редактор текста" title="Развернуть редактор текста" aria-haspopup="dialog">…</button></div><textarea id="draft-text" maxlength="18000">'+escHTML(draft?.text||'')+'</textarea></div>' +formatFilePicker('rules','Вложения регламента')+'<label>Вступает в силу с тура <select id="draft-from">'+tourOptions(start)+'</select></label><div class="panel-actions"><button class="btn" id="draft-save" type="submit">Сохранить черновик</button><button class="btn primary" id="draft-publish" type="button">Применить версию</button></div></form><h3>История версий</h3>'+(v.live.length?v.live.map(x=>'<div class="panel-line">Версия '+x.rev+' · с тура '+x.from+' · '+escHTML(x.title)+'</div>').join(''):'<p class="note">Новых версий ещё нет.</p>');
 }
 if(kind==='maps')content=mapManager();
 if(kind==='object-guide')content=organizerObjectGuide();
 if(kind==='history'){
  const logs=[...(panelData.audit||[])].reverse();
  content='<h3>История действий</h3><p class="note">История действий организаторов.</p>'+(logs.length?logs.map(x=>'<div class="manage-row"><strong>'+escHTML(x.action)+'</strong><span>'+escHTML(new Date(x.at).toLocaleString('ru-RU'))+' · '+escHTML(x.actor||'')+' · '+escHTML(x.detail)+'</span></div>').join(''):'<p>Записей пока нет.</p>');
 }
 if(kind==='archive'){
  content='<h3>Архив</h3><p class="note">Снимок сохраняет карту, даты, миссии и правила. В архив входят также матчи этого тура.</p>'+(panelData.archive.length?panelData.archive.map(x=>'<div class="panel-line">Тур '+x.round.id+' · '+fmt(x.round.start)+' → '+fmt(x.round.end)+' <button class="btn" data-snapshot="'+x.round.id+'">Открыть снимок</button></div>').join(''):'<p>Пока пусто. Закрой пробный тур в «Туры и составы».</p>')+'<section id="organizer-history"></section>';
 }
 d.innerHTML=head+'<div class="panel-body">'+content+'<p id="panel-msg" role="status"></p></div>';
 $('panel-back').onclick=()=>panelSection(null);
 const msg=x=>{$('panel-msg').textContent=x};
 if(kind==='campaign')wireCampaignSettings(msg);
 if(kind==='maps')wireMapManager(msg,reveal);
 if(kind==='object-guide'){
  d.querySelectorAll('[data-object-edit]').forEach(x=>x.onclick=()=>openCardEditor(x.dataset.objectEdit,+x.dataset.variant||null,true));
  wireObjectBulk(d);
  if(reveal)revealEditor($('object-guide-title'));
 }
 if(kind==='people'||kind==='matches')wireExtra(kind,msg);
 if(reveal&&kind==='people')revealEditor($('people-form'),$('people-name'));
 if(reveal&&kind==='matches')revealEditor($('games-form')||$('games-tour'),$('game-result')||$('game-hex')||$('games-tour'));
 const stored=x=>msg(storePanel()?x:'Применено, но этот браузер не сохранил данные после закрытия.');
 if(kind==='rounds'){
  $('round-export').onclick=exportRound;
  $('campaign-restart').onclick=()=>runLifecycle({type:'restart'},msg);
  const reopen=$('round-reopen');
  if(reopen&&!reopen.disabled)reopen.onclick=()=>runLifecycle({type:'reopen',id:roundId},msg);
  $('round-config').onsubmit=e=>{
   e.preventDefault();const n=+$('round-count').value;
   if(panelData.rounds.slice(n).some(t=>t.closed||t.start)||panelData.matches.some(g=>g.tour>n)||panelData.versions.rules.live.some(x=>x.from>n)||panelData.versions.rules.draft?.from>n||missionCatalog.changes.some(x=>x.from>n)||Object.values(missionCatalog.drafts).some(x=>x.from>n)){msg('Нельзя удалить тур с датами, сохранённой версией или архивом.');return}
   panelData.teamA=+$('team-a').value;panelData.teamB=+$('team-b').value;
   while(panelData.rounds.length<n)panelData.rounds.push({id:panelData.rounds.length+1,start:'',end:'',reason:'',closed:false});
   panelData.rounds.length=n;roundId=Math.min(roundId,n);panelSection(kind);renderPublic();stored('Настройки сохранены. Формат матчей: 1 на 1.');
  };
  $('panel-round').onchange=e=>{roundId=+e.target.value;panelSection(kind)};
  const correct=$('round-correct');
  if(correct)correct.onclick=()=>{
   if(!canEdit||!getRound(roundId)?.closed)return;
   correctionTour=roundId;tourValue=roundId;renderPublic();panelSection('rounds');
  };
  const showSnapshot=$('round-preview');
  if(showSnapshot)showSnapshot.onclick=()=>beginPreview(roundId,true);
  const editMatches=$('round-correct-matches');
  if(editMatches)editMatches.onclick=()=>{tourValue=correctionTour;renderPublic();panelSection('matches');};
  const editMissions=$('round-correct-missions');
  if(editMissions)editMissions.onclick=()=>{missionTour=correctionTour;panelSection('missions');};
  const finish=$('round-correct-end');
  if(finish)finish.onclick=()=>{
   correctionTour=null;tourValue=[...publicTours()].at(-1)??1;roundId=tourValue;
   renderPublic();panelSection('rounds');$('panel-msg').textContent='Исправления завершены.';
  };
  const dates=$('round-dates');
  if(dates)dates.onsubmit=e=>{
   e.preventDefault();const r=getRound(roundId),newStart=$('round-start').value,newEnd=$('round-end').value||dateShift(newStart,14),reason=$('round-reason').value.trim();
   if(newEnd<newStart){msg('Окончание не может быть раньше начала.');return}
   if(!r.closed&&r.end&&newEnd>r.end&&(!reason||reason===r.reason)){msg('Укажи новую причину продления тура.');return}
   const before=structuredClone(r),previousEnd=r.end;
   r.start=newStart;r.end=newEnd;r.reason=reason;
   if(!storePanel()){Object.assign(r,before);msg('Даты не сохранены. Введённые значения оставлены в форме.');return;}
   panelSection(kind);renderPublic();
   msg(r.closed?'Даты сохранены. Тур остался в архиве.':previousEnd&&newEnd>previousEnd?'Тур продлён. Даты других туров не изменились.':'Даты сохранены.');
  };
  $('round-dates')?.insertAdjacentHTML('beforebegin','<div class="round-picks">'+panelData.rounds.map(t=>'<button type="button" class="btn" data-pick="'+t.id+'" aria-pressed="'+(t.id===roundId)+'">Тур '+t.id+'</button>').join('')+'</div>');
  d.querySelectorAll('[data-pick]').forEach(b=>b.onclick=()=>{roundId=+b.dataset.pick;panelSection(kind)});
  const closer=$('round-close');
  if(closer)closer.onclick=()=>{
   const r=getRound(roundId);
   if(!r.start||!r.end){msg('Сначала сохрани даты тура.');return}
   if(panelData.matches.some(g=>g.tour===r.id&&g.result==='Назначен')){msg('В туре есть пары без результата. Заверши их или удали до закрытия.');return}
   if(closer.dataset.confirm!=='yes'){closer.dataset.confirm='yes';closer.textContent='Подтвердить закрытие';msg('Будет сохранён неизменяемый снимок тура в архиве.');return}
   r.closed=true;if(!panelData.archive.some(x=>x.round.id===r.id))panelData.archive.push(structuredClone({round:r,matches:panelData.matches.filter(x=>x.tour===r.id),cardCopy:panelData.cardCopy,people:panelData.people,ashArt:'mixed-v1',map:PRIMARY_MAP,mapCard:activeMapData(),gridVersion:2,sideNames:structuredClone(panelData.sideNames??[]),extraSides:structuredClone(panelData.extraSides??{}),retiredSides:structuredClone(panelData.retiredSides??{}),...(current===PRIMARY_MAP?territoryState():primaryTerritories),battleOwners:Object.fromEntries(battlesThrough(r.id)),missions:missionsAt(r.id),rules:liveFor('rules',r.id),teamA:panelData.teamA,teamB:panelData.teamB}));audit('Тур закрыт','Тур '+r.id);const next=panelData.rounds.find(t=>!t.closed);if(next){tourValue=next.id;roundId=next.id;}panelSection('rounds');renderPublic();stored(next?'Тур '+r.id+' закрыт. Игрокам доступен тур '+next.id+'.':'Тур '+r.id+' закрыт. Все туры завершены.');
  };
 }
 if(kind==='missions'){wireMissionManager(msg);if(reveal)revealEditor($('mission-new')||$('panel-content'))}
 if(kind==='rules'){
  wireContentEditor(kind,panelData.versions[kind],contentSeed(kind),msg,stored);
  $('rule-expand').onclick=openLargeRuleEditor;
  if(reveal)revealEditor($('content-editor'),$('draft-title'));
 }
 if(kind==='archive'){
  d.querySelectorAll('[data-snapshot]').forEach(x=>x.onclick=()=>beginPreview(+x.dataset.snapshot,true));
  renderCampaignHistory(d.querySelector('#organizer-history'),true);
 }
}

function roundReopenError(panel,id){
 if(!panel?.rounds.some(r=>r.id===id&&r.closed)||!panel.archive.some(x=>x.round.id===id))return 'Этот тур нельзя вернуть из архива.';
 if(panel.rounds.some(r=>r.id>id&&r.closed))return 'Сначала нужно вернуть более поздний закрытый тур.';
 if(panel.matches.some(g=>g.tour>id))return 'В следующих турах уже есть матчи. Можно исправить записи закрытого тура без его возврата.';
 if(Object.keys(panel.territoryOverrides??{}).some(r=>+r>id&&Object.keys(panel.territoryOverrides[r]).length))return 'В следующих турах уже есть изменения карты.';
 return '';
}
function runLifecycle(action,msg){
 if(!canEdit||preview)return;
 if(mapSaving||mapBusy()||missionSaving)return msg('Дождись сохранения текущих изменений.');
 const restarting=action.type==='restart';
 const error=restarting?'':roundReopenError(panelData,action.id);
 if(error)return msg(error);
 if(!confirm(restarting?'Начать новый сезон с тура 1? Текущий сезон будет сохранён в архиве.':'Снова открыть тур '+action.id+'? Записи и снимок сохранятся.'))return;
 const backup=structuredClone(panelData),mapBackup=structuredClone(primaryTerritories);
 const mapNow=structuredClone(current===PRIMARY_MAP?territoryState():primaryTerritories);
 if(restarting){
  panelData.rounds=panelData.rounds.map(r=>({id:r.id,start:'',end:'',reason:'',closed:false}));
  panelData.matches=[];panelData.archive=[];panelData.archiveCorrections={};panelData.territoryOverrides={};
  if(panelData.mapTerritories)for(const m of Object.values(panelData.mapTerritories))if(m)m.results={};
  mapNow.results={};primaryTerritories=mapNow;
  if(current===PRIMARY_MAP)results={};
 } else getRound(action.id).closed=false;
 audit(restarting?'Новая кампания':'Тур возвращён',restarting?'Начат новый сезон':'Тур '+action.id);
 if(!commitState(action)){
  panelData=backup;primaryTerritories=mapBackup;
  if(current===PRIMARY_MAP)results=structuredClone(mapBackup.results??{});
  renderPublic();msg('Изменения не сохранены. Проверь сообщение о синхронизации.');
  return;
 }
 correctionTour=null;editingGame=null;preferredHex=0;
 tourValue=roundId=restarting?1:action.id;
 renderPublic();panelSection('rounds');
 $('panel-msg').textContent=restarting?'Новая кампания начата. Предыдущий сезон в архиве.':'Тур '+action.id+' снова открыт.';
}
function renderCampaignHistory(box,organizer){
 if(!box)return;
 const items=panelData.campaignHistory??[];
 if(!items.length)return;
 const title=document.createElement('h3');title.textContent='Предыдущие кампании';box.append(title);
 for(const season of [...items].reverse()){
  const entry=document.createElement('details'),head=document.createElement('summary');
  head.textContent=(season.panel?.campaignName||'Прошлая кампания')+' · '+new Date(season.at).toLocaleDateString('ru-RU');entry.append(head);
  for(const round of season.panel?.rounds??[]){
   const games=(season.panel.matches??[]).filter(g=>g.tour===round.id);
   if(!round.start&&!round.closed&&!games.length)continue;
   const line=document.createElement('p');
   line.textContent='Тур '+round.id+' · '+games.map(g=>g.a+' / '+g.b+' · '+gameOutcome(g)).join('; ');
   entry.append(line);
  }
  if(organizer){
   const b=document.createElement('button');b.type='button';b.className='btn';b.textContent='Скачать данные кампании (JSON)';
   b.onclick=()=>{const url=URL.createObjectURL(new Blob([JSON.stringify(season,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='ordos-campaign-'+season.at.slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);};
   entry.append(b);
  }
  box.append(entry);
 }
}

let correctionTour=null;
const canChangeRound=id=>canEdit&&!preview&&Boolean(getRound(id))&&(!getRound(id).closed||correctionTour===id);
function archiveFor(id){
 const initial=panelData.archive.find(snapshot=>snapshot.round.id===id);
 if(!initial)return null;
 return {...initial,...panelData.archiveCorrections?.[id]};
}
function publicTours(){
 const current=panelData.rounds.find(r=>!r.closed);
 return new Set(panelData.rounds.filter(r=>r.closed||r===current).map(r=>r.id));
}
function renderPublic(){
 applyCampaignBrand();
 if((!canEdit||preview)&&!publicTours().has(tourValue))tourValue=[...publicTours()].at(-1)??1;
 tourValue=Math.max(1,Math.min(tourValue,panelData.rounds.length));
 visibleSnapshot=preview?.snap??((!canEdit||preview)&&getRound(tourValue)?.closed?archiveFor(tourValue):null);
 const [ids,labels]=sidePresentation(visibleSnapshot);currentSides=ids;for(let i=1;i<=8;i++)names[i]=defaultSideName[i];
 const retired={...panelData.retiredSides,...visibleSnapshot?.retiredSides};
 for(const [id,n] of Object.entries(retired??{}))if(+id>=3&&supportedSide(+id))names[id]=n;
 ids.forEach((id,i)=>names[id]=labels[i]);
 playOwners=visibleSnapshot?new Map(Object.entries(visibleSnapshot.battleOwners||{}).map(([id,v])=>[+id,v])):battlesThrough(tourValue);
 refresh();displayMapCard(current);
 const tour=$('tour');tourValue=Math.min(tourValue,panelData.rounds.length);tour.innerHTML=canEdit&&!preview?tourOptions(tourValue):tourOptions(tourValue).replace(/<option value="(\d+)"[^>]*>[^<]*<\/option>/g,(option,id)=>publicTours().has(+id)?option:'');
 const r=visibleSnapshot?.round??getRound(tourValue);
 const liveRound=panelData.rounds.find(t=>!t.closed),status=$('map-view-status'),explain=$('map-view-detail'),back=$('map-current-view');
 status.textContent=visibleSnapshot?'Архив · тур '+visibleSnapshot.round.id:'Текущая карта';
 status.hidden=false;
 status.dataset.archive=String(!!visibleSnapshot);
 explain.hidden=!visibleSnapshot;
 explain.textContent=visibleSnapshot?'Это сохранённый снимок. Новые отметки видны на текущей карте.':'';
 back.hidden=!visibleSnapshot||!liveRound;
 const dates=r?.start&&r?.end?'с '+fmt(r.start)+' по '+fmt(r.end):
   r?.start?'с '+fmt(r.start)+', дата окончания не назначена':r?.end?'до '+fmt(r.end)+', дата начала не назначена':'даты пока не назначены';
 $('match-dates').textContent='Тур '+tourValue+': '+dates+(r?.closed?' · в архиве':'');
 renderFullRules();
 renderMissionCatalog();
 renderJournal();renderArchive();renderCardCopies();renderRosters();
}
$('map-current-view').onclick=()=>{
 const active=panelData.rounds.find(t=>!t.closed);
 if(!active)return;
 if(preview)endPreview(false);
 tourValue=roundId=active.id;
 renderPublic();
 safePanelFocus($('jump'));
};
function ruleBaseline(){return JSON.parse($('rule-baseline').textContent)}
function renderFullRules(){
 const rule=liveFor('rules',tourValue)??visibleSnapshot?.rules??ruleBaseline();
 const container=$('rule-version'),heading=document.createElement('h3');
 heading.textContent=rule.title;container.replaceChildren(heading);
 if(rule.text){
  const copy=document.createElement('p');copy.className='panel-text';copy.textContent=rule.text;container.append(copy);
 }
 if(rule.files?.length){
  const list=document.createElement('ul'),status=document.createElement('p');
  list.className='mission-downloads';status.setAttribute('role','status');
  fillDownloadList(list,status,rule.files,true);container.append(list,status);
 }
}
function renderArchive(){
 const box=$('public-archive');box.replaceChildren();
 const query=$('archive-search').value.trim().toLocaleLowerCase('ru');
 if(!panelData.archive.length){box.textContent='Снимков пока нет. Они появятся после закрытия тура.';}
 else for(const entry of panelData.archive){
  const x=archiveFor(entry.round.id)??entry;
  const games=(x.matches||[]).filter(g=>!query||(g.a+' '+g.b).toLocaleLowerCase('ru').includes(query));
  if(query&&!games.length)continue;
  const row=document.createElement('div');row.className='panel-line';row.append('Тур '+x.round.id+' · '+fmt(x.round.start)+' → '+fmt(x.round.end)+' ');
  const b=document.createElement('button');b.type='button';b.className='btn';b.textContent='Открыть снимок';b.onclick=()=>{if(preview)endPreview(false);beginPreview(x.round.id,false)};row.append(b);if(games.length){const p=document.createElement('p');p.className='matched-note';p.textContent=games.map(g=>g.a+' / '+g.b+' · '+gameOutcome(g)).join('; ');row.append(p)}box.append(row);
 }
 if(query&&panelData.archive.length&&!box.childElementCount)box.textContent='Совпадений в архиве нет.';
 if(!query)renderCampaignHistory(box,false);
}
function beginPreview(id,fromPanel){
 if(preview)endPreview(false);
 const snap=id?archiveFor(id):null;if(id&&!snap)return;
 preview={snap,fromPanel,save:{starts,results,objects,current,layer,tourValue,edit}};
 archiveMapCard=snap?(snap.mapCard||{name:(maps[snap.map]||maps[PRIMARY_MAP]).name,description:'',files:[]}):null;
 edit=false;show(PRIMARY_MAP);
 if(snap){
  ({starts,results,objects}=structuredClone(snap));layer='owned';tourValue=snap.round.id;
 }
 edit=false;brush='off';closeOrganizer();
 for(const el of ['open-organizer','edit-toggle'])$(el).hidden=true;
 if(snap){$('tour').disabled=true;buttons.forEach(b=>b.disabled=true);}
 $('player-label').textContent=snap?'Архив · тур '+snap.round.id+' · только просмотр':'Просмотр как игрок · без правок';
 $('player-bar').hidden=false;refresh();renderPublic();location.hash=snap?'map':'player-bar';
}
function endPreview(returnPanel){
 const p=preview;if(!p)return;
 ({starts,results,objects,layer,tourValue,edit}=p.save);preview=null;archiveMapCard=null;
 show(p.save.current);for(const el of ['open-organizer','edit-toggle'])$(el).hidden=false;
 $('tour').disabled=false;buttons.forEach(b=>b.disabled=false);$('player-bar').hidden=true;refresh();renderPublic();
 if(returnPanel&&p.fromPanel){openOrganizer();panelSection(p.snap?'archive':null);}
 else if(returnPanel)location.hash='map';syncDirect();
}

// Боковая панель, участники, журнал и фильтр боёв
let organizerMode=canEdit;
function syncDirect(){document.querySelectorAll('.inline-edit').forEach(b=>b.hidden=!canEdit||!organizerMode||!!preview)}
let panelInvoker=null;
function safePanelFocus(el){if(el?.isConnected)el.focus({preventScroll:true});}
function openOrganizer(){
 if(!canEdit){openOnlineLogin();return;}
 if($('organizer').hidden&&document.activeElement?.closest?.('button'))panelInvoker=document.activeElement;
 $('organizer').hidden=false;$('open-organizer').setAttribute('aria-expanded','true');
 updateBarOffset();
 organizerMode=true;syncDirect();
}
function closeOrganizer(){dirty=false;$('organizer').hidden=true;$('open-organizer').setAttribute('aria-expanded','false');syncDirect()}
$('open-organizer').addEventListener('click',()=>{$('organizer').hidden?(openOrganizer(),panelSection(null)):closeOrganizer()});
// Replace the old dialog listener with the explicit toggle above.
$('panel-close').onclick=()=>{closeOrganizer();safePanelFocus(panelInvoker||$('open-organizer'));};
document.querySelectorAll('.inline-edit').forEach(b=>b.onclick=()=>{openOrganizer();panelSection(b.dataset.edit,true)});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('territory').open&&!$('rule-expanded').open&&!$('organizer').hidden){closeOrganizer();safePanelFocus(panelInvoker||$('open-organizer'))}});
$('archive-search').addEventListener('input',renderArchive);
$('my-player').addEventListener('change',renderPublic);
const resultLabels=['Назначен','Победа А','Победа Б','Ничья'];
const gameSide=(game,which)=>Number(game?.[which+'Side'])||(which==='a'?1:2);
const winnerOf=game=>game.result==='Победа А'?gameSide(game,'a'):game.result==='Победа Б'?gameSide(game,'b'):0;
const gameOutcome=game=>game.result==='Победа А'?'Победа: '+game.a:game.result==='Победа Б'?'Победа: '+game.b:game.result;
let editingPerson=null,editingGame=null,removeGame=null,resetGame=null,preferredHex=0;
function freshId(type){return type+'-'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+Math.random().toString(36).slice(2))}
function applyLegacy(){
 panelData.people??=[];panelData.matches??=[];panelData.audit??=[];
 for(const a of panelData.people)a.id??=freshId('p');
 for(const g of panelData.matches){
  g.id??=freshId('g');
  g.aId??=panelData.people.find(p=>p.name===g.a&&p.side==='A')?.id||'';
  g.bId??=panelData.people.find(p=>p.name===g.b&&p.side==='B')?.id||'';
  g.hex??=0;
  if(!resultLabels.includes(g.result))g.result='Назначен';
 }
}
function battlesThrough(tour){
 const latest=new Map();
 for(const round of panelData.rounds.filter(r=>r.id<=tour)){
  for(const game of panelData.matches.filter(game=>game.tour===round.id)){
   const winner=winnerOf(game);
   if(winner&&byId.has(game.hex))latest.set(game.hex,winner);
  }
  for(const [id,side] of Object.entries(panelData.territoryOverrides?.[round.id]??{})){
   if(byId.has(+id)&&supportedSide(side))latest.set(+id,side);
  }
 }
 return latest;
}
function audit(action,detail){
 panelData.audit.push({at:new Date().toISOString(),actor:boot.account?.login,action,detail});
 if(panelData.audit.length>500)panelData.audit.splice(0,panelData.audit.length-500);
}
function tallyChanges(action,detail,before){
 const logs=panelData.audit.slice();
 audit(action,detail);
 const ok=storePanel();
 if(!ok){Object.assign(panelData,before);panelData.audit=logs;}
 renderPublic();
 return ok;
}
// A match result takes precedence over an existing manual value for the same
// tile and tour. Keep the prior value so reversing the result can restore it.
function releaseMatchClaim(g){
 const claim=g?.beforeResultOwner;
 if(!claim||claim.hex!==g.hex)return;
 const owners=(panelData.territoryOverrides??={})[g.tour]??={};
 if(!Object.hasOwn(owners,g.hex))owners[g.hex]=claim.side;
 delete g.beforeResultOwner;
}
function claimMatchOwnership(g){
 if(!winnerOf(g)||!g.hex)return;
 const owners=panelData.territoryOverrides?.[g.tour];
 if(!Object.hasOwn(owners??{},g.hex))return;
 g.beforeResultOwner={hex:g.hex,side:owners[g.hex]};
 delete owners[g.hex];
}
function beforeMatchChange(){
 return {matches:structuredClone(panelData.matches),territoryOverrides:structuredClone(panelData.territoryOverrides)};
}
function describeGame(g){
 return (g.hex?'Гекс '+numberOf(g.hex)+' · ':'Гекс не указан · ')+g.a+' против '+g.b+' · '+gameOutcome(g);
}
function battleTarget(source){
 const box=$('tile-battle');
 if(!box)return;
 const list=visibleSnapshot?.matches??panelData.matches;
 const g=list.find(g=>g.tour===tourValue&&g.hex===source);
 box.textContent=g?'Тур '+tourValue+': '+g.a+' против '+g.b+' · '+gameOutcome(g):'';
 $('tile-pair').hidden=!edit||objectPlacement||!!preview||!!getRound(tourValue)?.closed;
 $('tile-pair').textContent=g?'Редактировать пару за этот гекс':'Назначить бой за этот гекс';
 $('tile-pair').onclick=()=>{
  if(!edit||preview||!byId.has(source)||getRound(tourValue)?.closed)return;
  editingGame=g?.id||null;preferredHex=source;
  $('territory').close();openOrganizer();panelSection('matches',true);
 };
}
function formatExtra(kind){
 if(kind==='people'){
  const picked=panelData.people.find(p=>p.id===editingPerson);
  const rows=panelData.people.filter(p=>!p.removed).map(p=>{
   const id=escHTML(p.id);
   return '<div class="manage-row"><span><strong>'+escHTML(p.name)+'</strong> · '+escHTML(sideName(p.side))+'</span>'+
    '<div class="panel-actions"><button type="button" class="btn" data-person-edit="'+id+'">Изменить</button>'+
    '<button type="button" class="btn" data-person-delete="'+id+'" aria-expanded="false">Удалить из состава</button></div>'+
    '<div class="person-confirm" hidden><p class="note"></p><div class="panel-actions">'+
    '<button type="button" class="btn primary" data-person-confirm>Подтвердить удаление</button>'+
    '<button type="button" class="btn" data-person-keep>Отмена</button></div></div></div>';
  }).join('');
  return '<h3>Участники</h3><p class="note">Удаление из состава не стирает сыгранные матчи.</p><form id="people-form"><label>Имя или ник <input id="people-name" maxlength="60" required value="'+escHTML(picked?.name)+'"></label><label>Сторона <select id="people-side">'+activeSides().map(id=>'<option value="'+codes[id]+'"'+(picked?.side===codes[id]?' selected':'')+'>'+escHTML(names[id])+'</option>').join('')+'</select></label><div class="panel-actions"><button class="btn primary">'+(picked?'Сохранить участника':'Добавить участника')+'</button>'+(picked?'<button type="button" class="btn" id="people-cancel">Отмена</button>':'')+'</div></form><hr>'+ (rows||'<p class="note">Участников нет.</p>');
 }
 const g=panelData.matches.find(x=>x.id===editingGame&&x.tour===tourValue);
 const option=(value,label,selected)=>'<option value="'+escHTML(value)+'"'+(selected?' selected':'')+'>'+escHTML(label)+'</option>';
 const playerOptions=which=>{
  const id=g?.[which+'Id'],slot=which==='a'?1:2,many=activeSides().length>2;
  const list=panelData.people.filter(p=>(!p.removed&&(many||sideId(p.side)===slot))||p.id===id);
  if(g?.[which]&&!list.some(p=>p.id===id))list.push({id:'legacy-'+which,name:g[which],removed:true,side:codes[gameSide(g,which)]});
  return list.map(p=>option(p.id,p.name+(many?' · '+sideName(p.side):'')+(p.removed?' (вне состава)':''),p.id===id||p.id==='legacy-'+which)).join('');
 };
 const locked=!canChangeRound(tourValue);
 const visible=panelData.matches.filter(x=>x.tour===tourValue);
 const pendingActions=x=>x.result!=='Назначен'?'':(x.startedAt?'<strong class="note" role="status">Идёт бой</strong>':(!getRound(x.tour)?.closed?'<button type="button" class="btn" data-game-start="'+escHTML(x.id)+'">Начать бой</button>':''))+'<button type="button" class="btn primary" data-game-result="'+escHTML(x.id)+'">Внести результат</button>';
 const rows=visible.map(x=>'<div class="manage-row"><span>'+escHTML(describeGame(x))+'</span>'+(!locked?'<div class="panel-actions">'+pendingActions(x)+'<button type="button" class="btn" data-game-edit="'+escHTML(x.id)+'">' +(x.result==='Назначен'?'✎ Изменить пару':'✎ Изменить результат')+'</button><button type="button" class="btn" data-game-delete="'+escHTML(x.id)+'">'+(removeGame===x.id?'Подтвердить удаление':'Удалить пару')+'</button>'+(!getRound(x.tour)?.closed&&x.result!=='Назначен'?'<button type="button" class="btn" data-game-reset="'+escHTML(x.id)+'">'+(resetGame===x.id?'Подтвердить сброс':'Сбросить результат')+'</button>':'')+(removeGame===x.id||resetGame===x.id?'<button type="button" class="btn" data-game-cancel-action>Отмена</button>':'')+'</div>':'')+'</div>').join('');
 const form=locked?'<p class="note">Тур закрыт. Записи доступны только для просмотра.</p>':
  '<form id="games-form"><h4>'+(g?'Редактировать запись':'Назначить бой 1 на 1')+'</h4><label>Гекс <select id="game-hex"><option value="">Выбери гекс</option>'+grid.map(t=>option(t.id,'Гекс '+numberOf(t.id),t.id===(g?.hex||preferredHex))).join('')+'</select></label><div class="panel-row"><label>Игрок 1 <select id="game-a" required><option value="">Выбери игрока</option>'+playerOptions('a')+'</select></label><label>Игрок 2 <select id="game-b" required><option value="">Выбери игрока</option>'+playerOptions('b')+'</select></label></div>'+(g||getRound(tourValue)?.closed?'<label>Результат <select id="game-result">'+resultLabels.filter(r=>!getRound(tourValue)?.closed||r!=='Назначен').map(r=>option(r,r==='Победа А'?'Победа: '+(g?.a??'игрок 1'):r==='Победа Б'?'Победа: '+(g?.b??'игрок 2'):r,g?.result===r)).join('')+'</select></label>':'<p class="note">Сначала сохрани пару. После игры открой её и выбери победителя.</p>')+
  '<div class="panel-actions"><button class="btn primary">'+(g?'Сохранить запись':'Назначить бой')+'</button>'+(g?'<button class="btn" type="button" id="game-cancel">Отмена</button>':'')+'</div></form>';
 return '<h3>Пары и результаты</h3><label>Тур <select id="games-tour">'+tourOptions(tourValue)+'</select></label><div class="match-rows">'+(rows||'<p class="note">В этом туре пока нет пар.</p>')+'</div>'+form+
  '<p><button class="btn" id="games-people">Перейти к участникам</button></p>';
}
function wireExtra(kind,msg){
 const reset=()=>{editingGame=null;preferredHex=0;removeGame=null;resetGame=null};
 const refreshPane=(message,ok=true)=>{panelSection(kind);$('panel-msg').textContent=ok?message:'Сервер не подтвердил сохранение. Проверь связь и подтяни изменения.'};
 if(kind==='people'){
  $('people-cancel')?.addEventListener('click',()=>{editingPerson=null;panelSection(kind)});
  $('panel-content').querySelectorAll('[data-person-edit]').forEach(b=>b.onclick=()=>{editingPerson=b.dataset.personEdit;panelSection(kind,true)});
  $('panel-content').querySelectorAll('[data-person-delete]').forEach(button=>{
   const box=button.closest('.manage-row').querySelector('.person-confirm');
   const yes=box.querySelector('[data-person-confirm]'),no=box.querySelector('[data-person-keep]');
   const id=button.dataset.personDelete;
   const pending=()=>panelData.matches.filter(g=>g.result==='Назначен'&&!getRound(g.tour)?.closed&&(g.aId===id||g.bId===id));
   let approved=[];
   const close=()=>{box.hidden=true;button.setAttribute('aria-expanded','false');};
   button.onclick=()=>{
    if(!box.hidden){close();return;}
    $('panel-content').querySelectorAll('[data-person-delete][aria-expanded=true]').forEach(e=>{
     e.setAttribute('aria-expanded','false');e.closest('.manage-row').querySelector('.person-confirm').hidden=true;
    });
    approved=pending().map(g=>g.id);
    box.querySelector('.note').textContent=approved.length?
     'Будут отменены назначенные матчи: '+approved.length+'. Сыгранные матчи останутся в журнале.':
     'Участник исчезнет из состава. Сыгранные матчи останутся в журнале.';
    box.hidden=false;button.setAttribute('aria-expanded','true');safePanelFocus(yes);
    const pane=$('organizer'),view=pane.getBoundingClientRect(),target=box.getBoundingClientRect();
    if(target.bottom>view.bottom-12)pane.scrollTop+=target.bottom-view.bottom+14;
   };
   no.onclick=()=>{close();safePanelFocus(button)};
   yes.onclick=()=>{
    const p=panelData.people.find(x=>x.id===id);
    if(!p||p.removed)return;
    const currentPending=pending().map(g=>g.id);
    if(!sameValue(currentPending,approved)){close();msg('Назначенные матчи изменились. Проверь список и подтверди снова.');return}
    const before=structuredClone({people:panelData.people,matches:panelData.matches});
    p.removed=true;panelData.matches=panelData.matches.filter(g=>!currentPending.includes(g.id));
    editingPerson=null;
    refreshPane('Участник удалён из состава.',tallyChanges('Участник удалён из состава',p.name+(approved.length?' · отменено пар: '+approved.length:''),before));
   };
  });
  $('people-form').onsubmit=e=>{
   e.preventDefault();const name=$('people-name').value.trim(),side=$('people-side').value;
   if(!name||!activeSides().includes(sideId(side))||panelData.people.some(p=>p.id!==editingPerson&&!p.removed&&p.name.toLowerCase()===name.toLowerCase())){msg('Укажи новый непустой ник.');return}
   const old=panelData.people.find(p=>p.id===editingPerson&&!p.removed);
   if(old&&old.side!==side&&panelData.matches.some(g=>g.result==='Назначен'&&!getRound(g.tour)?.closed&&(g.aId===old.id||g.bId===old.id))){msg('Сначала замени участника в его назначенных боях.');return}
   const detail=old?(old.name+' → '+name+' · '+side):name+' · '+side;
   const before=structuredClone({people:panelData.people,matches:panelData.matches});
   if(old){
    old.name=name;old.side=side;
    for(const g of panelData.matches)if(g.result==='Назначен'&&!getRound(g.tour)?.closed){
     if(g.aId===old.id)g.a=name;
     if(g.bId===old.id)g.b=name;
    }
   }else panelData.people.push({id:freshId('p'),name,side});
   editingPerson=null;
   refreshPane(old?'Участник обновлён.':'Участник добавлен.',tallyChanges(old?'Участник изменён':'Участник добавлен',detail,before));
  };
 }
 if(kind==='matches'){
  $('games-people').onclick=()=>panelSection('people');
  $('games-tour').onchange=()=>{
   tourValue=+$('games-tour').value;reset();renderPublic();panelSection(kind);
  };
  $('game-cancel')?.addEventListener('click',()=>{reset();panelSection(kind)});
  $('panel-content').querySelectorAll('[data-game-edit],[data-game-result]').forEach(b=>b.onclick=()=>{
   editingGame=b.dataset.gameEdit||b.dataset.gameResult;preferredHex=0;removeGame=null;panelSection(kind,true);
  });
  $('panel-content').querySelectorAll('[data-game-start]').forEach(b=>b.onclick=()=>{
   const g=panelData.matches.find(x=>x.id===b.dataset.gameStart&&x.tour===tourValue);
   if(!g||g.startedAt||g.result!=='Назначен'||!canChangeRound(g.tour)||getRound(g.tour)?.closed)return;
   const before={matches:structuredClone(panelData.matches)};
   g.startedAt=new Date().toISOString();
   refreshPane('Бой начат. После игры нажми «Внести результат».',tallyChanges('Начат бой тура '+g.tour,describeGame(g),before));
  });
  $('panel-content').querySelectorAll('[data-game-delete]').forEach(b=>b.onclick=()=>{
   const id=b.dataset.gameDelete,g=panelData.matches.find(x=>x.id===id);
   if(!g||!canChangeRound(g.tour))return;
   if(removeGame!==id){removeGame=id;resetGame=null;refreshPane('Подтверди удаление пары и результата. Владение гексом будет пересчитано.');return}
   const before=beforeMatchChange();
   releaseMatchClaim(g);
   panelData.matches=panelData.matches.filter(x=>x.id!==id);reset();
   refreshPane('Пара удалена. Карта пересчитана.',tallyChanges('Удалена пара тура '+g.tour,describeGame(g),before));
  });
  $('panel-content').querySelectorAll('[data-game-cancel-action]').forEach(b=>b.onclick=()=>{
   resetGame=removeGame=null;panelSection(kind);
  });
  $('panel-content').querySelectorAll('[data-game-reset]').forEach(b=>b.onclick=()=>{
   const id=b.dataset.gameReset,g=panelData.matches.find(x=>x.id===id&&x.tour===tourValue);
   if(!g||!canChangeRound(g.tour)||getRound(g.tour)?.closed||g.result==='Назначен')return;
   if(resetGame!==id){resetGame=id;removeGame=null;refreshPane('Подтверди сброс результата. Игроки и гекс останутся в паре.');return}
   const before=beforeMatchChange(),previous=describeGame(g);
   releaseMatchClaim(g);g.result='Назначен';delete g.startedAt;layer='owned';reset();
   refreshPane('Результат сброшен. Пара сохранена, карта пересчитана.',tallyChanges('Сброшен результат тура '+g.tour,previous,before));
  });
  const form=$('games-form');
  if(!form)return;
  form.onsubmit=e=>{
   e.preventDefault();const tour=tourValue,old=panelData.matches.find(x=>x.id===editingGame&&x.tour===tour);
   if(!canChangeRound(tour)){msg('Открой тур на исправление в календаре.');return}
   const hex=+$('game-hex').value,result=$('game-result')?.value||'Назначен';
   if((!hex&&!old?.id)||(!hex&&old?.hex)|| (hex&&!byId.has(hex))){msg('Выбери гекс на карте.');return}
   function resolve(which){
    const val=$('game-'+which).value,oldId=old?.[which+'Id'];
    const p=panelData.people.find(x=>x.id===val);
    // Played records retain the original affiliations even if a player switched sides.
    if(old?.[which]&&old.result!=='Назначен'&&(val===oldId||val==='legacy-'+which))return {id:oldId||'',name:old[which],side:gameSide(old,which)};
    if(p&&!p.removed&&activeSides().includes(sideId(p.side)))return {id:p.id,name:p.name,side:sideId(p.side)};
    if(old?.[which]&&(val===oldId||val==='legacy-'+which))return {id:oldId||'',name:old[which],side:gameSide(old,which)};
    return null;
   }
   const a=resolve('a'),b=resolve('b');
   if(!a||!b||(a.id&&a.id===b.id)||a.name===b.name||a.side===b.side){msg('Выбери двух игроков из разных сторон.');return}
   if(hex&&panelData.matches.some(g=>g.tour===tour&&g.id!==old?.id&&g.hex===hex)){msg('За этот гекс уже назначен бой в этом туре.');return}
   if(panelData.matches.some(g=>g.tour===tour&&g.id!==old?.id&&[a,b].some(p=>(p.id&&[g.aId,g.bId].includes(p.id))||[g.a,g.b].includes(p.name)))){msg('Один из игроков уже записан в этом туре.');return}
   if(!resultLabels.includes(result))return;
   if(getRound(tour).closed&&result==='Назначен'){msg('Для закрытого тура укажи итог матча.');return}
   const update={id:old?.id||freshId('g'),tour,hex,aId:a.id,bId:b.id,a:a.name,b:b.name,aSide:a.side,bSide:b.side,result};
   const previous=old?describeGame(old):'',before=beforeMatchChange();
   if(old&&(old.hex!==hex||!winnerOf(update)))releaseMatchClaim(old);
   if(old)Object.assign(old,update);else panelData.matches.push(update);
   if(old&&result==='Назначен'&&before.matches.find(g=>g.id===old.id)?.result!=='Назначен')delete old.startedAt;
   claimMatchOwnership(old??update);
   if(old)layer='owned';
   reset();
   refreshPane(old?'Запись сохранена. Владение пересчитано.':'Пара назначена. Владение пока не меняется.',tallyChanges(old?'Изменена запись тура '+tour:'Назначен бой тура '+tour,previous?(previous+' → '+describeGame(update)):describeGame(update),before));
  };
 }
}
function matchList(games,order,player=''){
 const list=document.createElement('ol');list.className='campaign-match-list';
 for(const game of games){
  const card=document.createElement('li');card.className='campaign-match-card';
  const heading=document.createElement('div'),number=document.createElement('strong'),hex=document.createElement('span');
  heading.className='campaign-match-heading';number.textContent='Матч '+order.get(game);
  hex.className='campaign-match-hex';hex.textContent=game.hex?'Гекс '+numberOf(game.hex):'Гекс не назначен';heading.append(number,hex);
  const players=document.createElement('div'),nameA=document.createElement('b'),vs=document.createElement('span'),nameB=document.createElement('b');
  players.className='campaign-match-players';nameA.className='match-side-a';nameA.textContent=game.a;
  vs.textContent='против';nameB.className='match-side-b';nameB.textContent=game.b;players.append(nameA,vs,nameB);
  const result=document.createElement('p');result.className='campaign-match-result';
  nameA.style.color=edge[gameSide(game,'a')];nameB.style.color=edge[gameSide(game,'b')];
  const winner=names[winnerOf(game)];
  result.textContent=winnerOf(game)&&winner?'Победа · '+winner:(game.result==='Назначен'&&game.startedAt?'Идёт бой':game.result||'Назначен');
  card.append(heading,players);
  if(player){
   const opponent=document.createElement('p');opponent.textContent='Соперник: '+(game.a===player?game.b:game.a);card.append(opponent);
  }
  card.append(result);list.append(card);
 }
 return list;
}
function renderJournal(){
 const journal=$('journal-list'),summary=$('match-note');
 const games=(visibleSnapshot?.matches??panelData.matches).filter(game=>game.tour===tourValue);
 const order=new Map(games.map((game,index)=>[game,index+1]));
 const picker=$('my-player'),who=picker.value;
 const participants=[...new Set(games.flatMap(game=>[game.a,game.b]))].sort((a,b)=>a.localeCompare(b,'ru'));
 picker.replaceChildren(new Option('Все участники этого тура',''),...participants.map(name=>new Option(name,name)));
 if(participants.includes(who))picker.value=who;
 const selected=games.filter(game=>!picker.value||game.a===picker.value||game.b===picker.value);
 journal.replaceChildren(games.length?matchList(games,order):'Тур '+tourValue+': записей пока нет.');
 summary.replaceChildren(selected.length?matchList(selected,order,picker.value):'Тур '+tourValue+': подходящих пар пока нет.');
}
function exportRound(){
 const r=getRound(roundId);if(!r)return;
 const saved=archiveFor(r.id);
 const data=saved||{round:r,people:panelData.people,matches:panelData.matches.filter(x=>x.tour===r.id),starts,results,objects,battleOwners:Object.fromEntries(battlesThrough(r.id)),gridVersion:2,mapCard:activeMapData(),rules:liveFor('rules',r.id),missions:missionsAt(r.id)};
 const blob=new Blob([JSON.stringify({format:'ordos-demo-round',version:1,data},null,2)],{type:'application/json'});
 const link=document.createElement('a'),url=URL.createObjectURL(blob);
 link.href=url;link.download='rubezh-tour-'+r.id+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
}

$('organizer').querySelectorAll('[data-panel]').forEach(b=>b.onclick=()=>panelSection(activePanel===b.dataset.panel?null:b.dataset.panel,true));
$('panel-map').onclick=()=>{closeOrganizer();edit=true;objectPlacement=false;brush='off';refresh();location.hash='map';syncDirect();};
$('editor-back').onclick=()=>{edit=false;objectPlacement=false;brush='off';refresh();openOrganizer();panelSection(null)};
$('player-open').onclick=()=>beginPreview(null,true);
$('player-back').onclick=()=>endPreview(true);
$('tour').addEventListener('change',()=>{const chosen=+$('tour').value;if(getRound(chosen)?.closed){
 if(canEdit&&!preview){tourValue=roundId=chosen;renderPublic();openOrganizer();panelSection('rounds');return;}
 }if((!canEdit||preview)&&!publicTours().has(chosen)){renderPublic();return;}tourValue=chosen;editingGame=null;removeGame=null;preferredHex=0;renderPublic();if(activePanel==='matches'&&!$('organizer').hidden)panelSection('matches')});

// Редактирование отдельных карточек и список участников
const cardNodes=[...document.querySelectorAll('[data-card-copy]')];
const originalCopy=Object.fromEntries(cardNodes.map(x=>[x.dataset.cardCopy,x.textContent.trim()]));
const objectButtons=[...document.querySelectorAll('[data-object-card]')];
const iconOverride=key=>'icon:'+key;
function cardSource(){return visibleSnapshot?(visibleSnapshot.cardCopy??{}):(panelData.cardCopy??{});}
function iconVariant(key){
 const cfg=objectCardIcons[key];
 const value=Number(cardSource()[iconOverride(key)]);
 return Number.isInteger(value)&&value>=1&&value<=5?value:cfg[1];
}
function objectIcon(key,variant){
 const [color,,opts]=objectCardIcons[key],path=opts[variant-1][1];
 return '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="'+path+'" stroke="'+color+'" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}
for(const button of objectButtons)button.addEventListener('click',()=>{
 const show=button.getAttribute('aria-expanded')!=='true';
 for(const item of objectButtons){
  const on=show&&button===item&&!item.hidden;
  item.setAttribute('aria-expanded',String(on));
  $(item.getAttribute('aria-controls')).hidden=!on;
 }
});
const variantButtons=[...document.querySelectorAll('[data-variant-button]')];
function setVariantOpen(button,visible){
 button.setAttribute('aria-expanded',String(visible));
 $(button.getAttribute('aria-controls')).hidden=!visible;
}
for(const button of variantButtons)button.addEventListener('click',()=>{
 const on=button.getAttribute('aria-expanded')!=='true';
 const siblings=button.parentElement.querySelectorAll('[data-variant-button]');
 for(const item of siblings)setVariantOpen(item,on&&item===button&&!item.hidden);
});
function updateBarOffset(){
 const rect=document.querySelector('header.bar').getBoundingClientRect();
 document.documentElement.style.setProperty('--bar-offset',Math.max(0,rect.bottom)+'px');
}
window.addEventListener('scroll',()=>{if(!$('organizer').hidden)updateBarOffset()},{passive:true});
window.addEventListener('resize',updateBarOffset);
function displayCopy(key){
 const source=cardSource();
 return typeof source[key]==='string'?source[key]:(originalCopy[key]??'');
}
function variantCopyId(key,n){return 'object-copy:'+key+':'+n;}
function titleForEntry(id){
 const v=variantId(id);
 if(v)return editorNames[v.key]+' · '+variantLabel(v.key,v.n);
 const legacy=keyForObject[id];
 return legacy?id+' · '+variantLabel(legacy):'';
}
function copyForEntry(id){
 if(!hasVisibleDescription(id))return '';
 const v=variantId(id);
 if(v){
  const stored=cardSource()[variantCopyId(v.key,v.n)];
  return typeof stored==='string'?stored:variantDefaults[v.key][v.n-1];
 }
 return keyForObject[id]?displayCopy(keyForObject[id]):'';
}
function renderCardCopies(){
 liveIconCopy=panelData.cardCopy??{};
 for(const p of cardNodes){
  const k=p.dataset.cardCopy,legacy=baseObjectKeys.has(k)?editorNames[k]:null;
  p.textContent=legacy&&!hasVisibleDescription(legacy)?'':displayCopy(k);
  p.hidden=!p.textContent;
 }
 for(const item of objectButtons){
  const k=item.dataset.objectCard,variant=iconVariant(k);
  const [color,,opts]=objectCardIcons[k];
  const eligible=opts.map((_,i)=>i+1).filter(n=>!guestMode()||entryMode(k+':'+n)!=='hidden');
  item.hidden=eligible.length===0;
  if(item.hidden){
   item.setAttribute('aria-expanded','false');
   $(item.getAttribute('aria-controls')).hidden=true;
  }
  const glyph=eligible.includes(variant)?variant:eligible[0];
  if(glyph)item.querySelector('path').setAttribute('d',opts[glyph-1][1]);
  const legend=document.querySelector('[data-object-legend="'+k+'"]');
  if(legend){
   legend.hidden=!glyph;
   if(glyph&&legend.dataset.glyph!==String(glyph)){
    legend.querySelector('svg').outerHTML=objectIcon(k,glyph);
    legend.dataset.glyph=String(glyph);
   }
  }
  const symbol=({ 'fort-text':'fort','ruins-text':'ruins','gate-text':'gate','power-text':'power' })[k];
  if(symbol){
   const path=$(symbol)?.querySelector('path');
   if(path){
    path.setAttribute('d',opts[variant-1][1]);
    path.setAttribute('transform','translate(-16 -16)');
    path.setAttribute('stroke',color);
    path.setAttribute('stroke-width','2');
   }
  }
  const placeholder=document.querySelector('[data-no-object-copy="'+k+'"]');
  placeholder.hidden=!!displayCopy(k);
  for(const entry of document.querySelectorAll('[data-entry-copy^="'+k+':"]')){
   const code=entry.dataset.entryCopy, button=variantButtons.find(b=>b.dataset.variantButton===code), mode=entryMode(code);
   button.hidden=guestMode()&&mode==='hidden';
   if(button.hidden)setVariantOpen(button,false);
   const tag=button.querySelector('[data-variant-state]');
   tag.textContent=visibilityLabel(mode);tag.hidden=guestMode()||mode==='public';
   entry.textContent=button.hidden?'':!hasVisibleDescription(code)?'Описание скрыто организатором.':copyForEntry(code)||'Описание не задано.';
  }
 }
 $('no-public-objects').hidden=!guestMode()||objectButtons.some(b=>!b.hidden);
}
function variantLabel(key,pick=iconVariant(key)){
 return '№ '+pick+' · '+objectCardIcons[key][2][pick-1][0];
}
function allObjectIds(){return Object.keys(objectCardIcons).flatMap(key=>objectIdsFor(key));}
function objectIdsFor(scope){return scope==='all'?allObjectIds():Object.hasOwn(objectCardIcons,scope)?objectCardIcons[scope][2].map((_,i)=>scope+':'+(i+1)):[];}
function objectBulkControls(scope){
 const all=scope==='all', ids=objectIdsFor(scope);
 const shown=ids.filter(id=>entryMode(id)==='public').length,hidden=ids.filter(id=>entryMode(id)==='hidden').length;
 const button=(mode,text,disabled)=>'<button class="btn" type="button" id="object-bulk-'+scope+'-'+mode+'" data-bulk-object="'+mode+'" '+(disabled||!visibilitySupported?'disabled':'')+'>'+text+'</button>';
 return '<div class="object-bulk-row" data-object-scope="'+scope+'"><div class="object-bulk-actions">'+
  button('public',all?'Показать все значки':'Показать ряд',shown===ids.length)+
  button('hidden',all?'Скрыть все значки':'Скрыть ряд',hidden===ids.length)+
  '<button class="btn" type="button" data-bulk-cancel hidden>Отмена</button></div><p class="note bulk-object-note">Открыто с описаниями: '+shown+' из '+ids.length+'.'+(hidden?' Скрыто: '+hidden+'.':'')+'</p>'+
  '<p class="note" role="status" data-bulk-status hidden></p></div>';
}
function wireObjectBulk(root){
 let pending=null;
 function reset(){
  if(!pending)return;
  pending.button.textContent=pending.label;pending.cancel.hidden=true;
  pending.status.textContent='';pending.status.hidden=true;pending=null;
 }
 for(const row of root.querySelectorAll('[data-object-scope]')){
  const scope=row.dataset.objectScope, ids=objectIdsFor(scope), status=row.querySelector('[data-bulk-status]'),cancel=row.querySelector('[data-bulk-cancel]');
  cancel.onclick=()=>{const anchor=pending?.button;reset();safePanelFocus(anchor);};
  for(const button of row.querySelectorAll('[data-bulk-object]')){
   button.onclick=()=>{
    if(!visibilitySupported||!canEdit||preview||mapBusy()||mapSaving||missionSaving)return;
    const mode=button.dataset.bulkObject;
    if(!ids.length||!['public','hidden'].includes(mode))return;
    if(pending?.button!==button){
     reset();
     pending={button,cancel,status,label:button.textContent};
     cancel.hidden=false;status.hidden=false;
     button.textContent=mode==='public'?'Подтвердить показ':'Подтвердить скрытие';
     status.textContent=mode==='public'?'Игроки увидят значки и их описания сразу, в том числе уже поставленные отметки.':'Значки и описания исчезнут у игроков. Расстановка и тексты сохранятся.';
     return;
    }
    const before=panelData.objectVisibility, flags={...before};
    for(const id of ids){if(mode==='public')delete flags[id];else flags[id]='hidden';}
    panelData.objectVisibility=objectVisibility=flags;
    if(!storePanel()){
     if(before===undefined)delete panelData.objectVisibility;else panelData.objectVisibility=before;
     objectVisibility=before??{};
     status.textContent='Не удалось сохранить видимость. Расстановка не изменена.';
     return;
    }
    const top=$('organizer').scrollTop;
    renderCardCopies();
    panelSection('object-guide');
    $('organizer').scrollTop=top;
    const newRow=$('panel-content').querySelector('[data-object-scope="'+scope+'"]');
    const result=newRow.querySelector('[data-bulk-status]');
    result.hidden=false;
    result.textContent=mode==='public'?'Значки и описания открыты игрокам.':'Значки и описания скрыты от игроков.';
    safePanelFocus(newRow.querySelector('button:not(:disabled):not([hidden])'));
   };
  }
 }
}
function organizerObjectGuide(){
 return '<h3 id="object-guide-title">Значки и описания</h3><p class="note">Управляй видимостью всего справочника, отдельного ряда или одного значка.</p>'+objectBulkControls('all')+
  Object.keys(objectCardIcons).map((key,i)=>{
   const [,,opts]=objectCardIcons[key];
   const buttons=opts.map(([title],n)=>'<button type="button" class="btn object-guide-option" data-object-edit="'+key+'" data-variant="'+(n+1)+'" aria-label="'+escHTML(editorNames[key]+' № '+(n+1)+' '+title)+'" title="'+escHTML(title)+'">'+objectIcon(key,n+1)+'<span>№ '+(n+1)+'</span>'+(entryMode(key+':'+(n+1))==='public'?'':'<span class="note">'+visibilityLabel(entryMode(key+':'+(n+1)))+'</span>')+'</button>').join('');
   return '<div class="object-guide-row"><div class="object-guide-title"><div><strong>'+editorNames[key]+'</strong><p class="note">'+(i>=4?'Дополнительные метки':'Постоянные объекты')+'</p></div></div>'+objectBulkControls(key)+'<div class="object-guide-options">'+buttons+'</div></div>';
  }).join('');
}
function groupsFor(slot){return Object.keys(objectCardIcons).filter(key=>baseObjectKeys.has(key)===(slot==='main'));}
function setPickerValues(main,extra){
 for(const [id,value,slot] of [['assign-object',main,'main'],['assign-badge',extra,'extra']]){
  const select=$(id);
  if(select.children.length===1){
   for(const key of groupsFor(slot)){
    if(slot==='main'){
     const legacy=editorNames[key];
     select.add(new Option(legacy,legacy));
    }
    for(let i=1;i<=5;i++)select.add(new Option(editorNames[key]+' '+variantLabel(key,i),key+':'+i));
   }
  }
  select.value=value;
 }
}
function setPickerLayer(slot){
 slotKey=slot;const field=$(slot==='extra'?'assign-badge':'assign-object');
 if(slot==='extra'&&actionBadge)field.value=actionBadge;
 const selected=field.value;
 groupKey=variantId(selected)?.key??keyForObject[selected]??groupsFor(slot)[0];updateObjectPicker();
}
function updateObjectPicker(){
 const box=$('hex-object-picker'),choice=$('hex-object-choice'),controls=$('object-layer-controls'), group=$('object-placement-group');
 const on=!!(edit&&canEdit&&!preview&&selectedHex);
 const desc=$('hex-object-description');
 [box,choice,controls].forEach(el=>el.hidden=!on);
 if(!on){desc.hidden=true;return;}
 const extra=slotKey==='extra', select=$(extra?'assign-badge':'assign-object'), selected=select.value;
 const groups=groupsFor(slotKey);
 if(!groups.includes(groupKey))groupKey=groups[0];
 if(group.dataset.layer!==slotKey){
  group.replaceChildren(...groups.map(k=>new Option(editorNames[k],k)));group.dataset.layer=slotKey;
 }
 group.value=groupKey;
 $('object-layer-main').setAttribute('aria-pressed',String(!extra));$('object-layer-extra').setAttribute('aria-pressed',String(extra));
 const ids=objectCardIcons[groupKey][2].map((x,i)=>groupKey+':'+(i+1));
 if(keyForObject[selected]===groupKey)ids.unshift(selected);
 const stamp=JSON.stringify(ids);
 if(box.dataset.items!==stamp){
  box.replaceChildren(...ids.map(id=>{
   const v=variantId(id),b=document.createElement('button');b.type='button';b.className='btn hex-object-option';b.dataset.objectValue=id;
   const n=v?.n??iconVariant(groupKey);
   b.innerHTML=objectIcon(groupKey,n)+'<span>'+escHTML(objectCardIcons[groupKey][2][n-1][0])+'<small>'+escHTML((v?'№ '+n:'Сохранённая раньше отметка'))+'</small></span>';
   b.onclick=()=>{select.value=id;updateObjectPicker()};
   return b;
  }));
  box.dataset.items=stamp;
 }
 for(const b of box.children)b.setAttribute('aria-pressed',String(b.dataset.objectValue===selected));
 const [main,...badges]=unpackObjects(objectAt(selectedHex)), placed=extra?actionBadge:main;
 const bag=$('hex-existing-badges');
 bag.hidden=!extra||!badges.length;
 const bagStamp=JSON.stringify([badges,actionBadge]);
 if(extra&&bag.dataset.entries!==bagStamp){
  bag.dataset.entries=bagStamp;
  bag.replaceChildren(...badges.map(id=>{
   const v=variantId(id),b=document.createElement('button');b.type='button';b.className='btn';b.dataset.badgeAction=id;
   b.setAttribute('aria-pressed',String(id===actionBadge));
   b.innerHTML=objectIcon(v.key,v.n)+'<span>'+escHTML(objectCardIcons[v.key][2][v.n-1][0])+'</span>';
   b.onclick=()=>{actionBadge=id;select.value=id;updateObjectPicker();bag.querySelector('[aria-pressed=true]')?.focus();};return b;
  }));
 }
 $('object-slot-placed').textContent=extra?(badges.length?'Меток на гексе: '+badges.length+'. Выбери метку, чтобы убрать или перенести её.':'На гексе нет дополнительной метки.'):(placed?'На гексе: '+titleForEntry(placed)+'.':'На гексе нет основного объекта.');
 const pending=selected&&!(extra?badges.includes(selected):selected===placed);
 choice.textContent=pending?'Для сохранения: '+titleForEntry(selected)+'.':'';
 choice.hidden=!choice.textContent;
 desc.hidden=!selected;
 if(desc.dataset.entry!==selected){desc.dataset.entry=selected;desc.open=true;}
 $('hex-entry-copy').textContent=selected?copyForEntry(selected)||'Описание не задано.':'';
 const mode=entryMode(selected), tag=$('hex-entry-visibility');
 tag.textContent=visibilityLabel(mode);tag.hidden=!selected||mode==='public';
 $('save-object').textContent=extra?'Добавить метку':'Сохранить объект';
 $('save-object').disabled=!pending;
 $('remove-object').textContent=extra?'Убрать метку':'Убрать объект';
 $('remove-object').hidden=!placed;
 $('move-object-panel').hidden=!placed;
 $('move-object').textContent=extra?'Перенести метку':'Перенести объект';
}
$('object-layer-main').onclick=()=>setPickerLayer('main');
$('object-layer-extra').onclick=()=>setPickerLayer('extra');
$('object-placement-group').onchange=e=>{groupKey=e.target.value;updateObjectPicker()};
function openCardEditor(key,preset=null,fromGuide=false){
 if(!canEdit||!organizerMode||preview||!Object.hasOwn(originalCopy,key))return;
 activePanel='card:'+key+(preset?':'+preset:'');
 document.querySelectorAll('#organizer [data-panel]').forEach(x=>x.setAttribute('aria-expanded','false'));
 const content=$('panel-content');content.hidden=false;
 const config=objectCardIcons[key], variant=config&&[1,2,3,4,5].includes(preset)?preset:null;
 const storage=variant?variantCopyId(key,variant):key;
 const readText=()=>variant?copyForEntry(key+':'+variant):displayCopy(key);
 const current=readText();
 const heading=editorNames[key]+(variant?' · '+variantLabel(key,variant):'');
 const entry=variant?key+':'+variant:null;
 const choice=entry?entryMode(entry):'public';
 const vis=entry?'<fieldset class="variant-visibility"><legend>Кто видит значок</legend><label for="entry-visibility">Видимость для игроков</label><select id="entry-visibility" '+(!visibilitySupported?'disabled':'')+'>'+
    [['public','Показывать значок и описание'],['description','Показывать только значок'],['hidden','Скрыть значок и описание']].map(([value,label])=>'<option value="'+value+'" '+(choice===value?'selected':'')+'>'+label+'</option>').join('')+
    '</select><button class="btn" type="button" id="entry-visibility-save" '+(!visibilitySupported?'disabled':'')+'>Сохранить видимость</button><p class="note">'+(visibilitySupported?'Это не удаляет ни текст, ни отметки на гексах.':'Видимость недоступна, пока сервер кампании не обновится.')+'</p></fieldset>':'';
 content.innerHTML='<div class="panel-body"><button class="btn" type="button" id="panel-back">← Назад</button><h3>'+escHTML(heading)+'</h3><p class="note">Изменится только это описание. Расстановка и другие значки не изменятся.</p>'+vis+'<form id="card-edit-form"><label>Текст для игроков<textarea id="card-new" maxlength="4000">'+escHTML(current)+'</textarea></label><div class="panel-actions"><button class="btn primary" type="submit">Сохранить</button><button class="btn" type="button" id="card-clear">Удалить описание</button></div></form><p id="panel-msg" role="status"></p></div>';
 $('panel-back').onclick=()=>panelSection(fromGuide?'object-guide':null,fromGuide);
 const form=$('card-edit-form'),clear=$('card-clear'),field=$('card-new');
 const status=$('panel-msg');
 if(entry)$('entry-visibility-save').onclick=()=>{
  if(!visibilitySupported||!canEdit||!organizerMode||preview||mapBusy()||mapSaving||missionSaving)return;
  const value=$('entry-visibility').value;
  if(!['public','description','hidden'].includes(value))return;
  if(value===entryMode(entry)){status.textContent='Видимость не изменилась.';return;}
  const before=panelData.objectVisibility, flags={...before};
  if(value==='public')delete flags[entry];else flags[entry]=value;
  panelData.objectVisibility=objectVisibility=flags;
  if(!storePanel()){
   if(before===undefined)delete panelData.objectVisibility;else panelData.objectVisibility=before;
   objectVisibility=before??{};
   status.textContent='Не удалось сохранить видимость. '+($('online-sync')?.textContent??'');
   return;
  }
  renderCardCopies();
  status.textContent=visibilityLabel(value)+'.';
 };
 let confirming=false;
 function resetConfirmation(){confirming=false;clear.textContent='Удалить описание';}
 form.oninput=resetConfirmation;
 const set=v=>{
   if(!canEdit||!organizerMode||preview||$('organizer').hidden)return false;
   if(v===readText()){
    status.textContent='Нет изменений.';resetConfirmation();return true;
   }
   const y=window.scrollY,x=window.scrollX, panelTop=$('organizer').scrollTop;
   const before=panelData.cardCopy, textChanged=v!==readText();
   const changes={...before};
   if(textChanged)changes[storage]=v;
   panelData.cardCopy=changes;
   if(!storePanel()){
    if(before===undefined)delete panelData.cardCopy;else panelData.cardCopy=before;
    status.textContent='Не удалось сохранить. '+($('online-sync')?.textContent??'');
    return false;
   }
   renderCardCopies();
   if($('territory').open)updateTileContent();
   $('organizer').scrollTop=panelTop;
   if(window.scrollY!==y||window.scrollX!==x)window.scrollTo({top:y,left:x,behavior:'instant'});
   status.textContent=textChanged&&!v?'Описание удалено. Значок остался.':'Карточка сохранена.';
   resetConfirmation();
   clear.disabled=!v;
   return true;
 };
 form.onsubmit=e=>{e.preventDefault();set(field.value.trim());};
 clear.disabled=!current;
 clear.onclick=()=>{
  if(!confirming){confirming=true;clear.textContent='Подтвердить удаление';status.textContent='Будет удалён только текст. Значок останется.';return}
  if(set(''))field.value='';
 };
 revealEditor(form,field);
}
document.querySelectorAll('[data-edit-card]').forEach(b=>b.onclick=()=>{openOrganizer();panelSection('card:'+b.dataset.editCard+(b.dataset.editVariant?':'+b.dataset.editVariant:''))});
function renderRosters(){
 $('roster-title-a').textContent=names[1];$('roster-title-b').textContent=names[2];
 const list=(visibleSnapshot?(visibleSnapshot.people??[]):panelData.people).filter(p=>!p.removed);
 const container=$('roster-a').parentElement.parentElement;
 container.querySelectorAll('[data-extra-roster]').forEach(x=>x.remove());
 for(const side of currentSides){
  let el=side<=2?$(side===1?'roster-a':'roster-b'):null;
  if(!el){const box=document.createElement('div'),heading=document.createElement('h3');box.className='box';box.dataset.extraRoster=side;heading.textContent=names[side];heading.style.color=edge[side];el=document.createElement('div');box.append(heading,el);container.append(box);}
  el.replaceChildren();const group=list.filter(p=>p.side===codes[side]);
  if(!group.length){el.textContent='Пока никого нет';continue}
  const ul=document.createElement('ul');
  for(const p of group){const li=document.createElement('li');li.textContent=p.name;ul.append(li);}
  el.append(ul);
 }
 $('roster-tip').hidden=!!preview;
}

const FILE_LIMIT=10*1024*1024, MISSION_TOTAL=30*1024*1024, FILE_COUNT=8;
const acceptMissionExtensions=/\.(?:png|jpe?g|gif|webp|avif|heic|heif|pdf|docx?|xlsx)$/i;
let missionSaving=false;
async function storeMissionFiles(files){
 for(const [id,entry] of files){
  let bytes;
  try{bytes=await entry.bytes;}
  catch{throw Error('Не удалось прочитать «'+entry.name+'». Выбери файл заново.');}
  let response;
  try{response=await apiFetch('/api/files/'+encodeURIComponent(id),{method:'PUT',body:bytes});}
  catch{throw Error('Нет связи с сервером при загрузке «'+entry.name+'».');}
  if(!response.ok){
   const details=await response.json().catch(()=>({}));
   throw Error('«'+entry.name+'»: '+(details.error||'ошибка загрузки')+' (HTTP '+response.status+').');
  }
  files.delete(id);
 }
}
async function downloadMissionFile(entry){
 const response=await apiFetch('/api/files/'+encodeURIComponent(entry.id));
 if(!response.ok)throw Error('Вложение недоступно.');
 const url=URL.createObjectURL(await response.blob());
 const a=document.createElement('a');a.href=url;a.download=entry.name;
 document.body.append(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),30_000);
}
const friendlySize=n=>n>=1024*1024?(n/(1024*1024)).toLocaleString('ru',{maximumFractionDigits:1})+' МБ':Math.ceil(n/1024)+' КБ';
function renderDownloadList(sectionId,listId,statusId,list){
 const section=$(sectionId),box=$(listId),status=$(statusId);
 section.hidden=!list.length;fillDownloadList(box,status,list);
}
async function renderOfficePreview(out,entry){
 try{
  const response=await apiFetch('/api/files/'+encodeURIComponent(entry.id)+'?preview=office');
  if(!response.ok)throw Error();
  const data=await response.json();
  out.replaceChildren();
  for(const src of data.images){
   const image=document.createElement('img');image.className='mission-attachment-preview';
   image.alt=entry.name;image.src=src;out.append(image);
  }
  for(const line of data.text.filter(Boolean)){
   const paragraph=document.createElement('p');paragraph.textContent=line;out.append(paragraph);
  }
  for(const sheet of data.sheets){
   const title=document.createElement('strong');title.textContent=sheet.name;
   const table=document.createElement('table');
   for(const values of sheet.rows){
    const row=table.insertRow();
    for(const value of values)row.insertCell().textContent=value;
   }
   out.append(title,table);
  }
  if(!out.childElementCount)out.textContent='В документе нет данных для предпросмотра.';
 }catch{out.textContent='Предпросмотр недоступен. Файл можно скачать.';}
}
async function loadInline(el,entry){
 try{
  const r=await apiFetch('/api/files/'+encodeURIComponent(entry.id)+'?preview=1',{signal:AbortSignal.timeout(20000)});
  if(!r.ok)return false;
  const b=await r.blob(),mime=b.type;
  if(!/^image\/(?:png|jpeg|gif|webp|avif)$/.test(mime)&&mime!=='application/pdf')return false;
  const url=URL.createObjectURL(b);el.src=url;setTimeout(()=>URL.revokeObjectURL(url),120000);
  return true;
 }catch{return false;}
}
function fillDownloadList(box,status,list,showImages=false){
 box.replaceChildren();status.textContent='';
 for(const entry of list){
  const item=document.createElement('li'),b=document.createElement('button');
  b.type='button';b.className='btn';b.textContent='Скачать '+entry.name+' · '+friendlySize(entry.size);
  b.onclick=async()=>{
   b.disabled=true;
   try{await downloadMissionFile(entry);status.textContent=''}
   catch{status.textContent='Не удалось скачать «'+entry.name+'». Проверь, доступно ли вложение для этого тура.'}
   finally{b.disabled=false}
  };
  if(showImages&&/\.(?:pdf|png|jpe?g|gif|webp|avif|docx|xlsx)$/i.test(entry.name)){
   const preview=document.createElement('details');
   const label=document.createElement('summary');label.textContent='Предпросмотр '+entry.name;
   preview.append(label);item.append(preview);
   let initialized=false;
   preview.addEventListener('toggle',()=>{
    if(!preview.open||initialized||!preview.isConnected)return;
    initialized=true;
    if(/\.(?:docx|xlsx)$/i.test(entry.name)){
     const content=document.createElement('div');content.textContent='Загружаю предпросмотр…';
     preview.append(content);void renderOfficePreview(content,entry);return;
    }
    const pdf=/\.pdf$/i.test(entry.name);
    const media=document.createElement(pdf?'iframe':'img');
    media.className=pdf?'mission-document-preview':'mission-attachment-preview';
    if(pdf)media.title=entry.name;else media.alt=entry.name;
    const hint=document.createElement('p');hint.textContent='Загружаю предпросмотр…';
    preview.append(hint);
    void loadInline(media,entry).then(ok=>{
     if(!preview.isConnected)return;
     if(!ok){hint.textContent='Предпросмотр недоступен. Файл можно скачать.';return;}
     hint.replaceWith(media);
    });
   });
  }
  item.append(b);box.append(item);
 }
}
function revealEditor(anchor,field=anchor){
 const panel=$('organizer');
 if(!anchor||!field||panel.hidden)return;
 const panelTop=panel.getBoundingClientRect().top;
 const before=anchor.getBoundingClientRect().top;
 panel.scrollTop+=before-panelTop-14;
 safePanelFocus(field);
}
function formatFilePicker(prefix,title){
 return '<fieldset class="file-picker"><legend>'+escHTML(title)+'</legend><label>Добавить файлы <input id="'+prefix+'-input" type="file" multiple accept=".png,.jpg,.jpeg,.gif,.webp,.avif,.heic,.heif,.pdf,.doc,.docx,.xlsx"></label><p class="note">Фото, PDF, Word или Excel. До 10 МБ на файл, до 30 МБ на версию.</p><ul id="'+prefix+'-selected"></ul><p id="'+prefix+'-file-status" role="status"></p></fieldset>';
}
function formatMissionPicker(){return formatFilePicker('mission','Вложения миссии')}
function mountFilePicker(prefix,initial){
 const list=[...(initial||[])],queue=new Map(), input=$(prefix+'-input'), status=$(prefix+'-file-status'), box=$(prefix+'-selected');
 function redraw(){
  box.replaceChildren();
  if(!list.length){const li=document.createElement('li');li.textContent='Файлы не прикреплены.';box.append(li)}
  for(const entry of list){
   const li=document.createElement('li'), label=document.createElement('span'), b=document.createElement('button');
   label.textContent=entry.name+' · '+friendlySize(entry.size);b.type='button';b.className='btn';b.textContent='Убрать';b.setAttribute('aria-label','Убрать '+entry.name);
   b.onclick=()=>{const k=list.indexOf(entry);if(k>=0)list.splice(k,1);queue.delete(entry.id);redraw()};
   li.append(label,b);box.append(li);
  }
 }
 redraw();
 input.onchange=()=>{
  const skipped=[];
  for(const file of input.files){
   const name=file.name.replace(/[\x00-\x1f\x7f]/g,'').trim();
   if(!acceptMissionExtensions.test(name)||!file.size){skipped.push(name+': неподдерживаемый тип или пустой файл');continue}
   if(file.size>FILE_LIMIT){skipped.push(name+': больше 10 МБ');continue}
   if(list.filter(x=>x.name!==name).length>=FILE_COUNT||list.filter(x=>x.name!==name).reduce((n,r)=>n+r.size,0)+file.size>MISSION_TOTAL){skipped.push(name+': превышен лимит версии');continue}
   const previous=list.findIndex(x=>x.name===name);
   if(previous>=0){queue.delete(list[previous].id);list.splice(previous,1)}
   const id=freshId('mission-file');
   // Read the selected file before an editor can change its on-disk contents.
   const bytes=file.arrayBuffer();bytes.catch(()=>{});
   list.push({id,name,size:file.size});queue.set(id,{name,bytes});
  }
  input.value='';redraw();status.textContent=skipped.join('. ');
 };
 return {list,queue,status};
}
let ruleEditorOrigin=null;
function openLargeRuleEditor(){
 const original=$('draft-text'),button=$('rule-expand'),popup=$('rule-expanded'),large=$('rule-expanded-text');
 if(!canEdit||activePanel!=='rules'||!original||!button||popup.open)return;
 ruleEditorOrigin={original,button};
 large.value=original.value;large.maxLength=original.maxLength;
 popup.showModal();
 large.focus({preventScroll:true});
 large.setSelectionRange(original.selectionStart??0,original.selectionEnd??0);
 large.scrollTop=0;
}
$('rule-expanded-apply').onclick=()=>{
 const origin=ruleEditorOrigin,large=$('rule-expanded-text');
 if(!origin?.original.isConnected)return $('rule-expanded').close();
 if(large.value.length>origin.original.maxLength)return large.reportValidity();
 origin.original.value=large.value;
 $('rule-expanded').close();
};
$('rule-expanded-cancel').onclick=()=> $('rule-expanded').close();
$('rule-expanded-close').onclick=()=> $('rule-expanded').close();
$('rule-expanded').addEventListener('close',()=>{
 const origin=ruleEditorOrigin;
 ruleEditorOrigin=null;
 if(origin?.button.isConnected)safePanelFocus(origin.button);
});
function wireContentEditor(kind,version,seed,msg){
 const form=$('content-editor'),picker=mountFilePicker('rules',seed?.files);
 let saving=false;
 async function commit(publish){
  if(saving||!form.reportValidity())return;
  const f={title:$('draft-title').value.trim(),text:$('draft-text').value.trim(),from:+$('draft-from').value,files:[...picker.list]};
  if(!f.title||(!f.text&&!f.files.length)){msg('Введи название и текст или прикрепи файл.');return}
  if(!getRound(f.from)){msg('Выбери тур.');return}
  const controls=[...form.querySelectorAll('button,input,textarea,select')];
  saving=true;controls.forEach(control=>control.disabled=true);
  try{
   await storeMissionFiles(picker.queue);
   const oldDraft=version.draft,oldLive=version.live;
   if(publish){version.live=[...oldLive,{...f,rev:oldLive.length+1}];version.draft=null;}
   else version.draft=f;
   if(!storePanel()){
    version.draft=oldDraft;version.live=oldLive;
    throw Error('Сервер не сохранил регламент. Обнови страницу и повтори.');
   }
   if(publish){panelSection(kind);renderPublic();}
   msg(publish?'Регламент опубликован с тура '+f.from+'.':'Черновик регламента сохранён.');
  }catch(error){msg(error.message||'Не удалось сохранить регламент.');}
  finally{saving=false;controls.forEach(control=>control.disabled=false);}
 }
 form.onsubmit=e=>{e.preventDefault();void commit(false);};
 $('draft-publish').onclick=()=>void commit(true);
}
function mapRecord(i){
 const base=maps[i],opts=mapPrefs[i]||{};
 if(!base)return null;
 return {name:opts.name??base.name,description:opts.description??'',files:opts.files||[],removed:i!==PRIMARY_MAP&&opts.removed===true};
}
function activeMapData(){
 const {name,description,files}=mapRecord(PRIMARY_MAP);
 return {name,description,files};
}
function displayMapCard(i){
 const data=archiveMapCard||visibleSnapshot?.mapCard||mapRecord(i);
 if(!data)return;
 const title=$('style-name');title.textContent=data.name;title.parentElement.title='Карта: '+data.name;
 const note=$('map-description');
 note.textContent=data.description||'';note.hidden=!data.description;
 renderDownloadList('map-files','map-downloads','map-download-status',data.files||[]);
 for(const [index,b] of buttons.entries()){
  const m=mapRecord(index);
  b.hidden=m.removed;b.querySelector('span').textContent=String(index+1).padStart(2,'0')+' '+m.name;
 }
}
let editMap=null,removeMap=null,mapSaving=false;
function hasCampaignPlay(panel){
 return Boolean(panel?.matches?.length||panel?.archive?.length||panel?.rounds?.some(r=>r.closed));
}
const pinMessage='Сменить карту можно до первого матча или после запуска нового сезона.';
function loadMapScope(map){
 ({starts,results,objects,startConfigured}=structuredClone(map??{starts:{},results:{},objects:{},startConfigured:false}));
 starts??={};results??={};objects??={};
}
function pinMap(id,msg){
 if(!canEdit||preview||mapBusy()||mapSaving||missionSaving||id===PRIMARY_MAP||!maps[id]||mapRecord(id).removed)return;
 if(hasCampaignPlay(panelData))return msg(pinMessage);
 if(!confirm('Сделать «'+mapRecord(id).name+'» основной картой? Её увидят все игроки.'))return;
 const prevId=PRIMARY_MAP,oldCurrent=current,oldLive=territoryState(),oldPrimary=primaryTerritories,oldP=structuredClone(panelData);
 const perMap=panelData.mapTerritories??={};
 if(current!==PRIMARY_MAP)perMap[current]=territoryState();
 perMap[prevId]=structuredClone(current===prevId?territoryState():primaryTerritories);
 const next=structuredClone(perMap[id]??{starts:{},results:{},objects:{},startConfigured:false});
 delete perMap[id];
 // Existing drafts stay with their own map; active match ownership must never transfer.
 panelData.territoryOverrides={};
 panelData.pinnedMap=id; PRIMARY_MAP=current=id;
 loadMapScope(next);primaryTerritories=territoryState();
 audit('Закреплена карта',mapRecord(id).name);
 if(!commitState({type:'pin-map',id,from:prevId})){
  panelData=oldP;PRIMARY_MAP=prevId;current=oldCurrent;primaryTerritories=oldPrimary;loadMapScope(oldLive);
  return msg('Карта не закреплена. Проверь сообщение о синхронизации.');
 }
 undoStack=[];redoStack=[];brush='off';edit=false;selectedHex=0;
 show(id);renderPublic();panelSection('maps');$('panel-msg').textContent='Карта закреплена. Игроки увидят «'+mapRecord(id).name+'».';
}
function mapManager(){
 const rows=[],removed=[];
 maps.forEach((base,i)=>{
  const m=mapRecord(i);
  if(m.removed){
   removed.push('<div class="manage-row"><span>'+escHTML(m.name)+'</span><button type="button" class="btn" data-map-restore="'+i+'">Вернуть</button></div>');
   return;
  }
  rows.push('<div class="manage-row"><span><strong>'+escHTML(m.name)+'</strong>'+(i===PRIMARY_MAP?' · закреплена для игроков':' · видна только организаторам')+'</span><div class="panel-actions"><button type="button" class="btn" data-map-edit="'+i+'">Изменить</button>'+(i!==PRIMARY_MAP?'<button type="button" class="btn" data-map-pin="'+i+'"'+(hasCampaignPlay(panelData)?' disabled':'')+'>Закрепить для игроков</button><button type="button" class="btn" data-map-delete="'+i+'">'+(removeMap===i?'Подтвердить удаление':'Удалить из списка')+'</button>':'')+'</div></div>');
 });
 const m=editMap===null?null:mapRecord(editMap);
 const form=m&&!m.removed?'<form id="map-edit-form"><h4>Редактирование карты</h4><label>Название <input id="map-edit-name" required maxlength="80" value="'+escHTML(m.name)+'"></label><label>Описание <textarea id="map-edit-description" maxlength="4000" rows="4">'+escHTML(m.description)+'</textarea></label>'+formatFilePicker('map','Файлы с описанием карты')+'<div class="panel-actions"><button type="submit" class="btn primary">Сохранить карту</button><button type="button" class="btn" id="map-edit-cancel">Отмена</button></div></form>':'';
 const locked=hasCampaignPlay(panelData);
 const currentMap='<div class="campaign-map-current"><strong>Игроки видят: '+escHTML(mapRecord(PRIMARY_MAP).name)+'</strong><p class="note">'+(locked?'Смена карты недоступна, пока у текущего сезона есть матчи или закрытый тур. Можно выбрать другую карту в новом сезоне.':'Чтобы сменить карту, нажми «Закрепить для игроков» напротив другой. Прежняя открепится сама.')+'</p></div>';
 return '<h3>Карты кампании</h3>'+currentMap+form+rows.join('')+(removed.length?'<details><summary>Удалённые из списка · '+removed.length+'</summary>'+removed.join('')+'</details>':'')+'<hr><h3>Стороны</h3><form id="side-names"><label>Название стороны А <input name="a" maxlength="60" required value="'+escHTML(names[1])+'"></label><label>Название стороны Б <input name="b" maxlength="60" required value="'+escHTML(names[2])+'"></label>'+activeSides().filter(id=>id>2).map(id=>'<label>Сторона <span class="side-dot" style="background:'+palette[id]+'"></span> <input name="side-'+id+'" maxlength="60" required value="'+escHTML(names[id])+'"></label>').join('')+'<button class="btn">Сохранить названия сторон</button></form>'+ ((activeSides().length+Object.keys(panelData.retiredSides??{}).length)<8?'<form id="side-add-form"><label>Новая сторона <input id="side-add-name" maxlength="60" required></label><button class="btn" type="submit">Добавить сторону</button></form>':'')+sideRemovalControls();
}
function sideRemovalControls(){
 const map=current===PRIMARY_MAP?territoryState():primaryTerritories;
 const rows=activeSides().filter(id=>id>2).map(id=>{
  const error=sideRemovalBlock(panelData,map,id);
  return '<div class="manage-row"><span>'+escHTML(names[id])+(error?'<br><small>'+escHTML(error)+'</small>':'')+'</span><button type="button" class="btn" data-side-remove="'+id+'"'+(error?' disabled':'')+'>Удалить сторону</button></div>';
 });
 const retired=Object.entries(panelData.retiredSides??{}).map(([id,name])=>'<div class="manage-row"><span>'+escHTML(name)+' · сохранена в истории</span><button type="button" class="btn" data-side-restore="'+id+'">Вернуть сторону</button></div>');
 return rows.join('')+(retired.length?'<details><summary>Стороны в архиве</summary>'+retired.join('')+'</details>':'');
}
function wireMapManager(msg,autoFocus){
 const box=$('panel-content');
 const sideForm=$('side-names');
 sideForm.onsubmit=e=>{
  e.preventDefault();
  const data=new FormData(sideForm),ids=activeSides(), values=ids.map(id=>String(data.get(id===1?'a':id===2?'b':'side-'+id)??'').trim());
  if(values.some(v=>!v||v.length>60)||new Set([...values,...Object.values(panelData.retiredSides??{})].map(v=>v.toLocaleLowerCase('ru'))).size!==ids.length+Object.keys(panelData.retiredSides??{}).length){msg('У каждой стороны должно быть своё название.');return;}
  const before={sideNames:panelData.sideNames??[],extraSides:panelData.extraSides??{}};
  panelData.sideNames=values.slice(0,2);
  panelData.extraSides=Object.fromEntries(ids.slice(2).map((id,i)=>[id,values[i+2]]));
  if(!tallyChanges('Названия сторон изменены',values.join(', '),before)){msg('Сервер не сохранил названия.');return;}
  renderPublic();msg('Названия сторон сохранены.');
 };
 $('side-add-form')?.addEventListener('submit',e=>{
  e.preventDefault();const name=$('side-add-name').value.trim(),now=activeSides(),id=[3,4,5,6,7,8].find(x=>!now.includes(x)&&!panelData.retiredSides?.[x]);
  if(!id){msg('Можно добавить не более восьми сторон.');return;}
  if(!name||[...now.map(x=>names[x]),...Object.values(panelData.retiredSides??{})].some(x=>x.toLocaleLowerCase('ru')===name.toLocaleLowerCase('ru'))){msg('Введи новое название стороны.');return;}
  const before={extraSides:panelData.extraSides?structuredClone(panelData.extraSides):{}};
  (panelData.extraSides??={})[id]=name;
  if(!tallyChanges('Добавлена сторона',name,before)){msg('Сервер не сохранил сторону.');return;}
  panelSection('maps');$('panel-msg').textContent='Сторона добавлена. Теперь в неё можно записывать участников и назначать владения.';
 });
 for(const b of box.querySelectorAll('[data-side-remove],[data-side-restore]'))b.onclick=()=>{
  const restore=Boolean(b.dataset.sideRestore),id=Number(b.dataset.sideRestore||b.dataset.sideRemove);
  if(!canEdit||preview||mapBusy()||mapSaving||missionSaving)return msg('Дождись сохранения изменений.');
  if(!supportedSide(id)||id<3)return;
  const name=(restore?panelData.retiredSides:panelData.extraSides)?.[id];
  if(!name)return;
  const blocked=restore?'':sideRemovalBlock(panelData,current===PRIMARY_MAP?territoryState():primaryTerritories,id);
  if(blocked)return msg(blocked);
  if(restore&&activeSides().some(x=>names[x].toLocaleLowerCase('ru')===name.toLocaleLowerCase('ru')))return msg('Название уже занято. Переименуй действующую сторону.');
  const historical=!restore&&sideHasHistory(panelData,id);
  if(!confirm((restore?'Вернуть сторону «':'Удалить сторону «')+name+'»?'+(historical?' Записи прошлых матчей останутся.':'')))return;
  const previous={extraSides:panelData.extraSides,retiredSides:panelData.retiredSides,audit:panelData.audit.slice()};
  panelData.extraSides={...panelData.extraSides};panelData.retiredSides={...panelData.retiredSides};
  if(restore){delete panelData.retiredSides[id];panelData.extraSides[id]=name;}
  else{delete panelData.extraSides[id];if(historical)panelData.retiredSides[id]=name;}
  audit(restore?'Возвращена сторона':'Удалена сторона',name);
  if(!commitState({type:restore?'restore-side':'remove-side',id})){Object.assign(panelData,previous);return msg('Изменение не сохранено. Подтяни данные и проверь участников, бои и карту.');}
  if(!restore&&brush===String(id))chooseBrush('off');
  renderPublic();panelSection('maps');
  $('panel-msg').textContent=restore?'Сторона возвращена.':historical?'Сторона удалена из кампании, история сохранена.':'Сторона удалена. Её цвет можно использовать для новой стороны.';
 };
 const update=(action,i,m,message)=>{
  const previous=mapPrefs[i],logs=panelData.audit.slice();
  mapPrefs[i]=m;audit(action,m.name);
  if(!storePanel()){
   if(previous===undefined)delete mapPrefs[i];else mapPrefs[i]=previous;
   panelData.audit=logs;
   msg('Сервер не сохранил изменения. Проверь вход организатора и обнови страницу.');
   return false;
  }
  show(current);
  panelSection('maps');$('panel-msg').textContent=message;
  return true;
 };
 box.querySelectorAll('[data-map-pin]').forEach(b=>b.onclick=()=>pinMap(+b.dataset.mapPin,msg));
 box.querySelectorAll('[data-map-edit]').forEach(b=>b.onclick=()=>{
  editMap=+b.dataset.mapEdit;removeMap=null;panelSection('maps',true);
 });
 box.querySelectorAll('[data-map-delete]').forEach(b=>b.onclick=()=>{
  const i=+b.dataset.mapDelete,m=mapRecord(i);
  if(i===PRIMARY_MAP||!m||m.removed)return;
  if(removeMap!==i){removeMap=i;editMap=null;panelSection('maps');$('panel-msg').textContent='Подтверди удаление из списка. Карту можно вернуть.';return}
  removeMap=null;editMap=null;
  update('Карта убрана из списка',i,{...m,removed:true},'Карта убрана. Снимки туров не изменены.');
 });
 box.querySelectorAll('[data-map-restore]').forEach(b=>b.onclick=()=>{
  const i=+b.dataset.mapRestore,m=mapRecord(i);if(!m?.removed)return;
  update('Карта возвращена',i,{...m,removed:false},'Карта снова доступна организатору.');
 });
 const form=$('map-edit-form');
 if(!form)return;
 const i=editMap,m=mapRecord(i);
 const picker=mountFilePicker('map',m.files);
 if(autoFocus)revealEditor(form,$('map-edit-name'));
 $('map-edit-cancel').onclick=()=>{editMap=null;panelSection('maps')};
 form.onsubmit=async e=>{
  e.preventDefault();if(mapSaving||!form.reportValidity()||mapRecord(i)?.removed)return;
  const name=$('map-edit-name').value.trim(),description=$('map-edit-description').value.trim();
  if(!name){msg('Введи название карты.');return}
  if(maps.some((_,index)=>index!==i&&!mapRecord(index).removed&&mapRecord(index).name.toLowerCase()===name.toLowerCase())){msg('Карта с таким названием уже есть.');return}
  const files=[...picker.list],controls=[...form.querySelectorAll('button,input,textarea')];
  mapSaving=true;controls.forEach(e=>e.disabled=true);picker.status.textContent='Сохраняю…';
  try{
   await storeMissionFiles(picker.queue);
   if(mapRecord(i)?.removed)throw Error('Карта уже убрана из списка.');
   const oldEdit=editMap;editMap=null;
   if(!update('Изменена карта',i,{name,description,files,removed:false},'Название, описание и файлы карты сохранены.'))editMap=oldEdit;
  }catch(error){if(form.isConnected)msg(error.message||'Не удалось сохранить вложения карты на сервере.')}
  finally{mapSaving=false;if(form.isConnected){controls.forEach(e=>e.disabled=false);picker.status.textContent=''}}
 };
}

const baseMissions=JSON.parse($('base-missions').textContent).map((mission,index)=>({...mission,from:index+1}));
const isBuiltInMission=id=>baseMissions.some(m=>m.id===id);
let missionCatalog=panelData.missionCatalog??={changes:[],drafts:{}};
if(!missionCatalog.migrated){
 for(const x of panelData.versions.missions.live)missionCatalog.changes.push({...x,id:'legacy-published'});
 if(panelData.versions.missions.draft)missionCatalog.drafts['legacy-published']={...panelData.versions.missions.draft};
 missionCatalog.migrated=true;
}
let missionEdit=null,missionDelete=null,missionTour=null;
function missionsAt(tour,includeHidden=false){
 const latest=new Map(baseMissions.filter(x=>x.from===tour).map(x=>[x.id,{...x,published:false}]));
 for(const x of missionCatalog.changes.filter(x=>x.from===tour).sort((a,b)=>a.from-b.from||a.rev-b.rev))latest.set(x.id,{...(latest.get(x.id)||{}),...x,published:!x.deleted});
 return [...latest.values()].filter(x=>includeHidden||(!x.deleted&&x.published));
}
function historicMissions(snap){
 if(snap.missions)return snap.missions.filter(mission=>(mission.from??baseMissions.find(base=>base.id===mission.id)?.from??snap.round.id)===snap.round.id);
 return [...baseMissions.filter(x=>x.from===snap.round.id),...(snap.mission?[{...snap.mission,id:'legacy-published'}]:[])];
}
function missionDisplayTour(){
 if(getRound(missionTour))return missionTour;
 if(getRound(tourValue)&&!getRound(tourValue).closed)return tourValue;
 return panelData.rounds.find(x=>!x.closed)?.id??tourValue;
}
function missionOpenOptions(selected){return panelData.rounds.map(x=>'<option value="'+x.id+'"'+(x.id===selected?' selected':'')+'>Тур '+x.id+'</option>').join('')}
function missionManager(){
 const t=missionDisplayTour(),enabled=!!missionOpenOptions(t);
 if(!enabled)return '<h3>Миссии</h3><p>Все туры закрыты. Миссии сохранены в архиве. Для изменений добавь новый тур.</p>';
 const live=missionsAt(t,true),all=panelData.rounds.flatMap(r=>missionsAt(r.id,true)),shown=new Set(all.map(x=>x.id));
 const rows=all.map(x=>missionRow(x,false)).join('');
 const drafts=Object.entries(missionCatalog.drafts).filter(([id])=>!shown.has(id)).map(([id,f])=>missionRow({...f,id},true)).join('');
 let form='';
 if(missionEdit){
  const draft=missionCatalog.drafts[missionEdit],current=live.find(x=>x.id===missionEdit),seed=draft||current;
  const from=draft&&getRound(draft.from)&&!getRound(draft.from).closed?draft.from:t;
  form='<form id="mission-form"><h4>'+(seed?'Изменить миссию':'Новая миссия')+'</h4><label>Название <input id="draft-title" required maxlength="120" value="'+escHTML(seed?.title||'')+'"></label><label>Описание <textarea id="draft-text" maxlength="18000">'+escHTML(seed?.text||'')+'</textarea></label>'+formatFilePicker('mission','Вложения миссии')+'<label>Показать игрокам в туре <select id="draft-from">'+missionOpenOptions(from)+'</select></label><div class="panel-actions"><button class="btn primary" id="draft-publish" type="submit">'+(isBuiltInMission(missionEdit)?'Открыть игрокам':'Опубликовать миссию')+'</button><button class="btn" id="draft-save" type="button">Сохранить черновик</button><button class="btn" id="mission-cancel" type="button">Закрыть форму</button></div><p id="mission-save-status" role="status"></p></form>';
 }
 return '<h3>Миссии</h3><label>Список миссий для тура <select id="mission-tour">'+missionOpenOptions(t)+'</select></label><div class="panel-actions"><button class="btn primary" id="mission-new" type="button">+ Добавить миссию</button></div><p class="note">Встроенные миссии открывает организатор кнопкой «Открыть игрокам». Скрытие сохраняет текст и вложения в черновике. Даты и смена тура не публикуют миссии. Черновики видны только организаторам. Снимки закрытых туров не меняются.</p>'+form+'<div id="mission-manage-list">'+(rows||'<p>В этом туре нет опубликованных миссий.</p>')+(drafts?'<h4>Черновики</h4>'+drafts:'')+'</div>';
}
function missionRow(x,draftOnly){
 const id=escHTML(x.id),confirm=missionDelete===x.id&&missionTour===x.from;
 const manual=isBuiltInMission(x.id);
 const hasDraft=missionCatalog.drafts[x.id]?.from===x.from;
 const publishDisabled=x.published&&!hasDraft?' disabled':'';
 const hideDisabled=x.published?'':' disabled';
 return '<div class="manage-row"><span>'+'Тур '+x.from+' · '+escHTML(x.title??x.id)+' · '+(draftOnly?'черновик':x.published?'опубликована':manual?'скрыта до открытия':'скрыта')+(draftOnly?'':' '+(missionCatalog.drafts[x.id]?'· есть черновик':''))+'</span><div class="panel-actions"><button type="button" class="btn" data-mission-edit="'+id+'" data-mission-round="'+x.from+'">Изменить</button><button type="button" class="btn" data-mission-publish="'+id+'" data-mission-round="'+x.from+'"'+publishDisabled+'>'+(manual?'Открыть игрокам':'Опубликовать')+'</button><button type="button" class="btn" data-mission-delete="'+id+'" data-mission-round="'+x.from+'"'+hideDisabled+'>'+(confirm?'Подтвердить скрытие':'Скрыть')+'</button>'+(confirm?'<button type="button" class="btn" id="mission-keep">Отмена</button>':'')+'</div></div>';
}
function missionRev(id){return 1+Math.max(0,...missionCatalog.changes.filter(x=>x.id===id).map(x=>x.rev))}
function missionLog(action,detail){
 panelData.audit??=[];panelData.audit.push({at:new Date().toISOString(),actor:boot.account?.login,action,detail});
 if(panelData.audit.length>160)panelData.audit.splice(0,panelData.audit.length-160);
}
function missionStore(change,action,detail){
 const changes=missionCatalog.changes.slice(),drafts={...missionCatalog.drafts},oldAudit=panelData.audit?.slice()||[];
 change();
 missionLog(action,detail);
 if(storePanel())return true;
 missionCatalog.changes=changes;missionCatalog.drafts=drafts;panelData.audit=oldAudit;
 return false;
}
function wireMissionManager(msg){
 const tour=$('mission-tour');if(!tour)return;
 const t=+tour.value;
 tour.onchange=()=>{missionTour=+tour.value;missionEdit=missionDelete=null;panelSection('missions')};
 $('mission-new').onclick=()=>openMissionForm(freshId('mission'));
 const box=$('mission-manage-list');
 box.querySelectorAll('[data-mission-edit]').forEach(b=>b.onclick=()=>{missionTour=+b.dataset.missionRound;openMissionForm(b.dataset.missionEdit)});
 $('mission-keep')?.addEventListener('click',()=>{missionDelete=null;panelSection('missions')});
 box.querySelectorAll('[data-mission-publish]').forEach(button=>button.onclick=()=>{
  const id=button.dataset.missionPublish,t=+button.dataset.missionRound;
  const draft=missionCatalog.drafts[id],current=missionsAt(t,true).find(x=>x.id===id);
  const source=draft?.from===t?draft:current;
  if(missionSaving||!source||!source.title||!((source.text??'').trim()||source.files?.length)){
   missionTour=t;openMissionForm(id);return;
  }
  if(!missionStore(()=>{
   const {title,text,files}=source;
   missionCatalog.changes.push({id,from:t,title,text,files:files??[],rev:missionRev(id),deleted:false});
   if(draft?.from===t)delete missionCatalog.drafts[id];
  },'Опубликована миссия',source.title)){msg('Сервер не сохранил публикацию.');return;}
  missionTour=t;missionEdit=missionDelete=null;
  panelSection('missions');renderPublic();msg('Миссия опубликована в туре '+t+'.');
 });
 box.querySelectorAll('[data-mission-delete]').forEach(b=>b.onclick=()=>{
  const t=+b.dataset.missionRound,id=b.dataset.missionDelete,current=missionsAt(t,true).find(x=>x.id===id),draft=missionCatalog.drafts[id];
  const manual=isBuiltInMission(id);
  if(missionSaving||!current?.published)return;
  if(missionDelete!==id||missionTour!==t){
   missionTour=t;missionDelete=id;panelSection('missions');
   msg(manual?'Игроки перестанут видеть миссию. Текст и вложения останутся в черновике.':current?'Миссия будет скрыта в туре '+t+'. Черновик этой миссии тоже будет удалён.':'Черновик будет удалён.');
   revealEditor(Array.from($('mission-manage-list').querySelectorAll('[data-mission-delete]')).find(el=>el.dataset.missionDelete===id));return;
  }
  if(!missionStore(()=>{
   if(manual){
    if(!draft||draft.from!==t){const {title,text,files}=current;missionCatalog.drafts[id]={id,from:t,title,text,files:files??[]};}
    missionCatalog.changes.push({id,from:t,rev:missionRev(id),deleted:true});
    return;
   }
   if(current){
    // Remove this mission from the chosen tour onward, including scheduled versions.
    missionCatalog.changes=missionCatalog.changes.filter(x=>x.id!==id||x.from!==t);
    missionCatalog.changes.push({...current,id,from:t,rev:missionRev(id),deleted:true});
   }
   delete missionCatalog.drafts[id];
  },manual?'Миссия скрыта':'Удалена миссия',(current||draft).title)){
   msg('Не удалось сохранить удаление. Проверь доступ к локальному серверу.');revealEditor($('panel-msg'));return;
  }
  missionDelete=null;
  if(missionEdit===id)missionEdit=null;
  panelSection('missions');renderPublic();
  msg(manual?'Миссия скрыта. Текст и вложения сохранены в черновике.':current?'Миссия удалена из тура '+t+'. Архив сохранён.':'Черновик удалён.');
  revealEditor($('panel-msg'));
 });
 const form=$('mission-form');if(!form)return;
 const id=missionEdit,draft=missionCatalog.drafts[id],current=missionsAt(t,true).find(x=>x.id===id);
 const picker=mountFilePicker('mission',(draft||current)?.files);
 const status=$('mission-save-status');
 $('mission-cancel').onclick=()=>{missionEdit=null;panelSection('missions');revealEditor($('mission-new'))};
 async function save(publish){
  if(missionSaving||!form.reportValidity())return;
  const f={id,title:$('draft-title').value.trim(),text:$('draft-text').value.trim(),from:+$('draft-from').value,files:[...picker.list]};
  if(!f.title||(!f.text&&!f.files.length)){status.textContent='Введи название и описание или прикрепи файл.';return}
  if(!getRound(f.from)){status.textContent='Выбери тур.';return}
  const controls=[...form.querySelectorAll('button,input,select,textarea')];
  missionSaving=true;controls.forEach(e=>e.disabled=true);status.textContent='Сохраняю…';
  try{
   await storeMissionFiles(picker.queue);
   if(!getRound(f.from))throw Error('Тур уже закрыт или удалён.');
   if(!missionStore(()=>{
    if(publish){missionCatalog.changes.push({...f,rev:missionRev(id)});delete missionCatalog.drafts[id]}
    else missionCatalog.drafts[id]=f;
   },publish?'Опубликована миссия':'Сохранён черновик миссии',f.title))throw Error('Сервер не сохранил миссию. Проверь вход организатора и обнови страницу.');
   picker.queue.clear();
   if(publish){
    missionTour=tourValue=f.from;
    if(form.isConnected){missionEdit=null;panelSection('missions');msg('«'+f.title+'» опубликована и видна в туре '+f.from+'.');revealEditor($('panel-msg'))}
    renderPublic();
   }else if(form.isConnected)status.textContent='Черновик сохранён. Игроки его не видят.';
  }catch(e){if(form.isConnected)status.textContent=e.message||'Не удалось сохранить миссию.'}
  finally{missionSaving=false;if(form.isConnected)controls.forEach(e=>e.disabled=false)}
 }
 form.onsubmit=e=>{e.preventDefault();void save(true)};
 $('draft-save').onclick=()=>void save(false);
}
function openMissionForm(id){
 if(missionSaving)return;
 missionEdit=id;missionDelete=null;panelSection('missions');revealEditor($('mission-form'),$('draft-title'));
}
function missionView(mission,admin){
 if(!admin)return mission;
 const draft=missionCatalog.drafts[mission.id];
 if(draft?.from===mission.from)return {...draft,status:'черновик'};
 return {...mission,status:mission.published?'опубликована':'скрыта'};
}
function renderMissionCatalog(){
 const admin=canEdit&&!preview;
 const rounds=admin?panelData.rounds:panelData.rounds.filter(r=>r.id<=tourValue);
 const list=rounds.flatMap(r=>missionsAt(r.id,admin).map(mission=>missionView(mission,admin)));
 if(admin){
  for(const draft of Object.values(missionCatalog.drafts)){
   if(!list.some(mission=>mission.id===draft.id&&mission.from===draft.from))list.push({...draft,status:'черновик'});
  }
  list.sort((a,b)=>a.from-b.from);
 }
 const box=$('public-missions');
 const existing=new Map([...box.querySelectorAll(':scope > details[data-mission]')].map(e=>[e.dataset.mission,e]));
 $('mission-round-label').textContent=admin?'Все туры · обзор организатора':'Тур '+tourValue;
 $('mission-count').textContent='Миссий: '+list.length;
 if(!list.length){box.textContent='Для этого тура пока нет миссий.';return}
 if(!existing.size)box.replaceChildren();
 let cursor=box.firstElementChild;
 for(const x of list){
  const key=x.from+':'+x.id,signature=JSON.stringify(x),prev=existing.get(key);
  let d=prev;existing.delete(key);
  if(!d||d.dataset.signature!==signature){
   const title=document.createElement('summary'),text=document.createElement('p');
   d=document.createElement('details');
   d.className='mission-card';d.dataset.mission=key;d.dataset.signature=signature;d.open=prev?.open??(x.from===tourValue);
   title.textContent='Тур '+x.from+' · '+x.title+(x.status?' · '+x.status:'');text.textContent=x.text||'';text.className='panel-text';
   d.append(title);if(x.text)d.append(text);
   if(x.files?.length){
    const downloadList=document.createElement('ul'),status=document.createElement('p');
    downloadList.className='mission-downloads';status.setAttribute('role','status');
    d.append(downloadList,status);
    fillDownloadList(downloadList,status,[...new Map(x.files.map(file=>[file.id,file])).values()],true);
   }
   if(prev){if(cursor===prev)cursor=prev.nextElementSibling;prev.remove();}
  }
  if(cursor===d)cursor=cursor.nextElementSibling;
  else box.insertBefore(d,cursor);
 }
 for(const d of existing.values())d.remove();
}

mapPrefs=panelData.mapPrefs??={};
applyLegacy();
show(current);
tourValue=[...publicTours()].at(-1)??1;
renderPublic();syncDirect();

syncBase=copyState();serverKnown=structuredClone(syncBase);
const syncLine=document.createElement('span');
syncLine.id='online-sync';syncLine.setAttribute('role','status');
syncLine.style.cssText='font-size:.875rem;display:inline-flex;align-items:center;margin:.15rem .4rem;color:inherit';
$('open-organizer').after(syncLine);
const syncButton=document.createElement('button');
syncButton.type='button';syncButton.className='btn';syncButton.textContent='Подтянуть изменения';syncButton.hidden=true;
syncLine.after(syncButton);
function syncNotice(text,error=false){
 syncLine.textContent=text;syncLine.style.color=error?'#ffbfaa':'';
}
function installState(data,reopen=false){
 if(!data?.panel)return;
 const oldPanel=!$('organizer').hidden?activePanel:null;
 syncBase=structuredClone({map:data.map,panel:data.panel});serverKnown=structuredClone(syncBase);
 const nextMap=pinnedMapId(data.panel),switching=nextMap!==PRIMARY_MAP,newSeason=seasonOf(panelData)!==seasonOf(data.panel);
 panelData=structuredClone(data.panel);
 objectVisibility=panelData.objectVisibility??{};liveIconCopy=panelData.cardCopy??{};
 if(data.objectVisibilityVersion!==undefined){visibilitySupported=data.objectVisibilityVersion>=1;multipleBadgesSupported=data.objectVisibilityVersion>=2;}
 if(switching){PRIMARY_MAP=current=nextMap;brush='off';edit=false;selectedHex=0;objectPlacement=false;}
 if(newSeason){tourValue=roundId=1;correctionTour=null;editingGame=null;preferredHex=0;}
 missionCatalog=panelData.missionCatalog??={changes:[],drafts:{}};
 mapPrefs=panelData.mapPrefs??={};
 primaryTerritories=structuredClone(data.map??{starts:{},results:{},objects:{},startConfigured:false});
 const scope=current===PRIMARY_MAP?primaryTerritories:panelData.mapTerritories?.[current];
 ({starts,results,objects,startConfigured}=structuredClone(scope??{starts:{},results:{},objects:{},startConfigured:false}));
 starts??={};results??={};objects??={};
 undoStack=[];redoStack=[];
 applyLegacy();if(switching)show(PRIMARY_MAP);renderPublic();syncDirect();
 if(reopen&&oldPanel)panelSection(oldPanel);
 dirty=false;syncButton.hidden=true;
}
function editingNow(ignoreMapReview=false){
 const focus=document.activeElement;
 return $('rule-expanded').open||dirty||!!preview||mapSaving||missionSaving||mapBusy()||(!ignoreMapReview&&mapNeedsReview)||
  (canEdit&&$('territory').open&&edit)||
  (canEdit&&!$('organizer').hidden&&!!activePanel&&!!focus?.matches?.('input,textarea,select,[contenteditable=true]'));
}
let syncing=false;
async function syncTick(force=false){
 if(syncing||document.hidden&&!force)return;
 syncing=true;
 try{
  const recovering=!connectionOK;
  if(!force&&!recovering){
   // The small revision check is an optimization, not a prerequisite for recovery.
   const status=await revisionFetch().then(({response,data})=>response.ok?data?.[0]:null).catch(()=>null);
   if(Number.isInteger(status?.revision)){
    if(status.revision<revision||status.revision===shownRevision)return;
    remoteRevision=status.revision;
   }
  }
  if(editingNow()&&!force){
   if(!mapNeedsReview&&!mapBusy())syncNotice('Есть правки в другой вкладке. Открытая форма не сброшена.');
   if(!mapBusy())syncButton.hidden=false;return;
  }
  const {response,data:fresh}=await getOnlineState();
  if(!response.ok||!fresh||!Number.isInteger(fresh.revision))throw Error();
  if(fresh.revision<revision)return;
  if(editingNow()&&!force){syncButton.hidden=false;return;}
  if(canEdit&&!fresh.account){syncNotice('Сеанс закончился. Войди снова, чтобы сохранять.',true);return;}
  if(!force&&!recovering&&fresh.revision===shownRevision)return;
  connectionOK=true;
  revision=fresh.revision;remoteRevision=revision;shownRevision=revision;
  mapNeedsReview=false;installState(fresh,true);syncNotice('Обновлено из общего журнала');
 }catch{connectionOK=false;if(!mapNeedsReview&&!mapBusy()){
  syncNotice('Нет связи с журналом. Пробую подключиться снова.',true);syncButton.hidden=false;
 }}
 finally{syncing=false;}
}
syncButton.onclick=()=>{if(editingNow(true)&&!confirm('Обновить данные? Несохранённые поля открытой формы будут сброшены.'))return;dirty=false;void syncTick(true);};
for(const name of ['input','change'])document.addEventListener(name,e=>{
 if(canEdit&&e.target.matches?.('input,textarea,select,[contenteditable=true]')&&e.target.closest?.('#panel-content,#tile-editor'))dirty=true;
});
$('panel-close').addEventListener('click',()=>{dirty=false;void syncTick();});
$('tile-back').addEventListener('click',()=>{dirty=false;queueMicrotask(()=>void syncTick());});
let revisionTimer;
const revisionDelay=()=>mobileView?(canEdit?5000:10000):2500;
const canPoll=()=>!document.hidden&&navigator.onLine!==false;
function queueRevisionCheck(){
 clearTimeout(revisionTimer);
 if(canPoll())revisionTimer=setTimeout(wakeRevisionCheck,revisionDelay());
}
async function wakeRevisionCheck(){
 clearTimeout(revisionTimer);
 if(!canPoll())return;
 await syncTick();
 queueRevisionCheck();
}
window.addEventListener('focus',()=>void wakeRevisionCheck());
window.addEventListener('online',()=>void wakeRevisionCheck());
window.addEventListener('offline',()=>clearTimeout(revisionTimer));
document.addEventListener('visibilitychange',()=>void wakeRevisionCheck());
queueRevisionCheck();
syncNotice(connectionOK?'Общий журнал онлайн':'Нет связи с журналом. Карта показана без текущих правок.');
if(!connectionOK)syncButton.hidden=false;




document.getElementById('edit-toggle').hidden=!canEdit;
if (!canEdit) {
 document.getElementById('open-organizer').textContent='Вход организатора';
 const guard=document.createElement('style');guard.textContent='#edit-toggle{display:none!important}';document.head.append(guard);
} else {
 const logout=document.createElement('form');logout.onsubmit=async e=>{e.preventDefault();try{await apiFetch('/logout',{method:'POST',signal:AbortSignal.timeout(5000)});}catch{}setToken('');location.reload();};
 const button=document.createElement('button');button.className='btn';button.textContent='Выйти';button.setAttribute('aria-label','Выйти · '+boot.account.login);document.getElementById('open-organizer').textContent='Организатор';
 logout.append(button);document.getElementById('open-organizer').after(logout);
}

function openOnlineLogin(){
 const d=document.getElementById('online-login'); if(!d.open)d.showModal();
}
const loginDialog=document.createElement('dialog');loginDialog.id='online-login';loginDialog.style.cssText='max-width:min(26rem,92vw);width:100%;margin:auto;background:#182019;color:#f6e8d1;padding:1.2rem;border:1px solid #aa8f68;border-radius:12px';
loginDialog.innerHTML='<form><h2>Вход организатора</h2><p role="status" id="login-error"></p><label>Логин<input style="display:block;width:100%;min-height:44px" name="login" autocomplete="username" required maxlength="80"></label><label>Пароль<input style="display:block;width:100%;min-height:44px" name="password" type="password" autocomplete="current-password" required maxlength="256"></label><div style="display:flex;gap:.6rem;margin-top:1rem"><button class="btn primary" type="submit">Войти</button><button class="btn" type="button" id="login-cancel">Отмена</button></div></form>';
document.body.append(loginDialog);
loginDialog.querySelector('#login-cancel').onclick=()=>loginDialog.close();
loginDialog.querySelector('form').onsubmit=async e=>{
 e.preventDefault();const f=e.currentTarget, values=new FormData(f), status=f.querySelector('#login-error'), button=f.querySelector('[type=submit]');
 button.disabled=true;status.textContent='Вхожу…';
 try{
  const {response:req,data:ans}=await requestJson(signal=>apiFetch('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:values.get('login'),password:values.get('password')}),signal}),12000);
  if(!req.ok||!/^([a-f0-9]{64})$/.test(ans?.token||''))throw Error(ans?.error||(req.status>=500?'Сервер временно недоступен. Попробуй ещё раз.':'Вход не выполнен.'));
  setToken(ans.token);location.reload();
 }catch(err){status.textContent=err.message==='Failed to fetch'?'Нет связи с сервером кампании.':err.message;button.disabled=false;}
};
