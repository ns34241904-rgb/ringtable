const $=s=>document.querySelector(s),modal=$('dialog'),esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const paths=['M4 3h4l2 5-3 2q2 5 7 7l2-3 5 2v4q0 2-4 1A19 19 0 0 1 3 7q-1-4 1-4Z','M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z','M3 6h18v15H3z M7 3v5m10-5v5M3 11h18m-13 5 3 2 5-4','M3 12a9 9 0 1 0 2-6L3 9m0-5v5h5m4-2v6l4 2','M3 10l2-7h14l2 7q-2 5-6 1-3 4-6 0-4 4-6-1M5 13v8h14v-8m-9 8v-6h4v6','M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8z M13 15h4v4h-4z','M12 3v18M3 12h18','M6 6l12 12M6 18 18 6','M4 12h3m2-5v10m4-14v18m4-14v10m3-5h1']
const icon=n=>'<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[n]+'"/></svg>'
const pad=n=>String(n).padStart(2,'0'),key=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-'),day=(n=0,d=new Date())=>key(new Date(d.getFullYear(),d.getMonth(),d.getDate()+n)),now=()=>new Date().toTimeString().slice(0,5),dateText=d=>new Date(d+'T12:00').toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'short'})
function cleanLegacyDemo(d){if(!d||typeof d!=='object')return d
 if(Array.isArray(d.book))d.book=d.book.filter(b=>!(/^bk_sample_/.test(b.id||'')||(!b.phone&&b.src==='전화'&&['김하늘','이서준','박지우','최유진','정수현'].includes(b.name))))
 if(Array.isArray(d.calls))d.calls=d.calls.filter(c=>!!c.katCallId)
 for(const k of ['hello','voice','mode','from','to','delay','enabled'])delete d[k]
 return d}
const EMPTY_DB={schema:1,shop:'소담식당',open:'11:00',close:'21:00',capacity:12,menu:'들깨 칼국수 11,000원, 수육 한 접시 25,000원, 만두 8,000원',parking:'건물 지하에 2시간 무료로 주차하실 수 있습니다.',location:'소담역 2번 출구에서 도보 3분, 소담빌딩 1층입니다.',auto:true,tables:[{id:1,seats:2,name:'1번',pos:0,group:'창가'},{id:2,seats:2,name:'2번',pos:1,group:'창가'},{id:3,seats:4,name:'3번',pos:2,group:''},{id:4,seats:4,name:'4번',pos:3,group:''}],book:[],calls:[],orders:[],duration:90,rest:'',pause:'',until:'',last:'21:00',holidays:'',period:60,interval:30,party:8,extra:'유아 의자는 직원에게 확인해 주세요.'}
let authUser=null,authStores=[],authDisabled=false,activeStoreId='default'
const lsKey=()=>activeStoreId==='default'?'callseat1':'callseat1:'+activeStoreId
const lsBaseKey=()=>activeStoreId==='default'?'callseat1_base':'callseat1_base:'+activeStoreId
const stateUrl=()=>activeStoreId&&activeStoreId!=='default'?'/api/state?storeId='+encodeURIComponent(activeStoreId):'/api/state'
function emptyDb(){return JSON.parse(JSON.stringify(EMPTY_DB))}
let db=emptyDb(),hadStoredState=false
function loadSavedBase(){try{const b=JSON.parse(localStorage.getItem(lsBaseKey())||'null');if(b&&b.state&&Number.isFinite(Number(b.revision)))return {revision:Number(b.revision),state:b.state}}catch{}return null}
let serverRev=0,serverOnline=false,applyingRemote=false,pushTimer=null,pushing=false,pushAgain=false,baseState=null,savedBaseRev=null,syncReady=false
function resetClientForStore(){if(pushTimer){clearTimeout(pushTimer);pushTimer=null}db=cleanLegacyDemo(JSON.parse(localStorage.getItem(lsKey())||'null'))||emptyDb();if(!db.tables)db={...emptyDb(),...db,tables:cloneState(EMPTY_DB.tables)};hadStoredState=!!localStorage.getItem(lsKey());const b=loadSavedBase();baseState=b?b.state:null;savedBaseRev=b?b.revision:null;serverRev=0;serverOnline=false;applyingRemote=false;syncReady=false}
function saveBase(){try{if(baseState&&savedBaseRev!==null)localStorage.setItem(lsBaseKey(),JSON.stringify({revision:savedBaseRev,state:baseState}));else if(!baseState)localStorage.removeItem(lsBaseKey())}catch{}}
function saveLocal(){try{localStorage.setItem(lsKey(),JSON.stringify(db))}catch{alert('이 브라우저에는 저장할 수 없습니다.')}}
resetClientForStore()
function localId(prefix){return prefix+Date.now().toString(36)+Math.random().toString(36).slice(2,6)}
function ensureLocalIds(){db.book??=[];db.calls??=[];db.orders??=[];db.seq??={bk:0,call:0}
 for(const b of db.book){if(!b.id)b.id=localId('bk_');if(!Array.isArray(b.ids))b.ids=[];if(b.duration===undefined)b.duration=Number(db.duration||90)}
 for(const c of db.calls){if(!c.id)c.id=localId('call_');if(c.ts===undefined){const ms=Date.parse((c.date||'')+'T'+(c.time||'00:00')+':00+09:00');c.ts=Number.isNaN(ms)?0:ms}}}
function save(){ensureLocalIds();saveLocal();if(!applyingRemote)schedulePush()}
function schedulePush(){if(pushTimer)clearTimeout(pushTimer);pushTimer=setTimeout(()=>{pushTimer=null;pushState()},250)}
function bookingIndex(c){if(!c)return -1;if(c.bookingId){const i=db.book.findIndex(b=>b.id===c.bookingId);if(i>=0)return i}return typeof c.booking==='number'?c.booking:-1}
function phoneText(p){const s=String(p||'').replace(/\D/g,'');return s.length===11?s.slice(0,3)+'-'+s.slice(3,7)+'-'+s.slice(7):s.length===10?s.slice(0,3)+'-'+s.slice(3,6)+'-'+s.slice(6):String(p||'')}
function adoptServerAdditions(s){if(!s)return false;let changed=false
 const cur=new Map(db.book.map((b,i)=>[b.id,i]))
 for(const sb of (s.book||[])){const i=cur.get(sb.id);if(i===undefined){db.book.push(sb);changed=true}else{const lb=db.book[i];if(sb.serverTouchedAt&&(!lb.serverTouchedAt||String(sb.serverTouchedAt)>String(lb.serverTouchedAt))){db.book[i]=sb;changed=true}}}
 for(const sc of (s.calls||[])){const i=db.calls.findIndex(c=>c.id===sc.id)
  if(i<0){db.calls.push(sc);changed=true}
  else{const lc=db.calls[i],lt=String(lc.updatedAt||lc.receivedAt||''),st=String(sc.updatedAt||sc.receivedAt||'')
   if(st>lt&&!(lc.flagsAt&&String(lc.flagsAt)>String(sc.flagsAt||st))){db.calls[i]={...lc,...sc};changed=true}}}
 if(changed)db.calls.sort((a,b)=>Number(b.ts||0)-Number(a.ts||0))
 for(const so of (s.orders||[])){if(!db.orders.some(o=>o.id===so.id)){db.orders.push(so);changed=true}}
 if(changed)saveLocal()
 return changed}

// ---- 3-way 동시 저장 병합: baseState(마지막으로 서버와 합의한 상태) / db(로컬 편집) / 서버 최신 상태 ----
function cloneState(s){return s===undefined?undefined:JSON.parse(JSON.stringify(s))}
function sameJSON(a,b){return JSON.stringify(a)===JSON.stringify(b)}
function isPlainObj(v){return !!v&&typeof v==='object'&&!Array.isArray(v)}
function byIdMap(arr){const m=new Map();for(const x of (arr||[])){if(x&&x.id!==undefined&&x.id!==null)m.set(String(x.id),x)}return m}
function mergeValue3(b,l,r){
 if(sameJSON(l,r))return r===undefined?undefined:cloneState(r)
 const lSameB=sameJSON(l,b),rSameB=sameJSON(r,b)
 if(lSameB&&!rSameB)return r===undefined?undefined:cloneState(r)
 if(rSameB&&!lSameB)return l===undefined?undefined:cloneState(l)
 if(isPlainObj(l)&&isPlainObj(r)){
  const out={},keys=new Set([...Object.keys(isPlainObj(b)?b:{}),...Object.keys(l),...Object.keys(r)])
  for(const k of keys){const v=mergeValue3(isPlainObj(b)?b[k]:undefined,l[k],r[k]);if(v!==undefined)out[k]=v}
  return out
 }
 return r===undefined?(l===undefined?undefined:cloneState(l)):cloneState(r)
}
function mergeKeyed3(baseArr,localArr,remoteArr){
 const bm=byIdMap(baseArr),lm=byIdMap(localArr),rm=byIdMap(remoteArr),merged=new Map()
 const keys=new Set([...bm.keys(),...lm.keys(),...rm.keys()])
 for(const k of keys){
  const b=bm.get(k),l=lm.get(k),r=rm.get(k)
  if(l&&!r){if(!b||!sameJSON(l,b))merged.set(k,cloneState(l))}
  else if(!l&&r){if(!b||!sameJSON(r,b))merged.set(k,cloneState(r))}
  else if(l&&r){merged.set(k,b?mergeValue3(b,l,r):mergeValue3({},l,r))}
 }
 const out=[],seen=new Set()
 for(const x of (remoteArr||[])){const k=String(x?.id);if(merged.has(k)&&!seen.has(k)){out.push(merged.get(k));seen.add(k)}}
 for(const x of (localArr||[])){const k=String(x?.id);if(merged.has(k)&&!seen.has(k)){out.push(merged.get(k));seen.add(k)}}
 for(const [k,v] of merged){if(!seen.has(k)){out.push(v);seen.add(k)}}
 return out
}
function mergeStates3(base,local,remote){
 base=base||{};local=local||{};remote=remote||{}
 const out={},keys=new Set([...Object.keys(base),...Object.keys(local),...Object.keys(remote)])
 const special=new Set(['book','calls','orders','tables','katEvents','pendingRecordings','idempotency','seq','meta'])
 for(const k of keys){if(special.has(k))continue;const v=mergeValue3(base[k],local[k],remote[k]);if(v!==undefined)out[k]=v}
 out.book=mergeKeyed3(base.book,local.book,remote.book)
 out.calls=mergeKeyed3(base.calls,local.calls,remote.calls)
 const tsOf=c=>Number(c.ts)||Date.parse((c.date||'')+'T'+(c.time||'00:00')+':00+09:00')||0
 out.calls.sort((a,b)=>tsOf(b)-tsOf(a))
 const baseOrders=byIdMap(base.orders),remoteOrders=byIdMap(remote.orders)
 const localNewOrders=(local.orders||[]).filter(o=>o&&!baseOrders.has(String(o.id))&&!remoteOrders.has(String(o.id)))
 const mergedOrders=mergeKeyed3(base.orders,local.orders,remote.orders)
 const newOrderIds=new Set(localNewOrders.map(o=>String(o.id)))
 out.orders=localNewOrders.map(cloneState).concat(mergedOrders.filter(o=>!newOrderIds.has(String(o.id))))
 out.tables=mergeKeyed3(base.tables,local.tables,remote.tables)
 if(!out.tables.length)out.tables=cloneState(remote.tables||local.tables||[])
 out.meta=mergeValue3(base.meta||{},local.meta||{},remote.meta||{})||{}
 const bs=base.seq||{},ls=local.seq||{},rs=remote.seq||{}
 out.seq={...rs,...ls,bk:Math.max(Number(bs.bk||0),Number(ls.bk||0),Number(rs.bk||0)),call:Math.max(Number(bs.call||0),Number(ls.call||0),Number(rs.call||0))}
 const evSeen=new Set(),evs=[]
 for(const e of [...(remote.katEvents||[]),...(local.katEvents||[])]){const k=e?.eventId||JSON.stringify(e);if(evSeen.has(k))continue;evSeen.add(k);evs.push(cloneState(e))}
 out.katEvents=evs.slice(0,50)
 out.pendingRecordings=mergeValue3(base.pendingRecordings||{},local.pendingRecordings||{},remote.pendingRecordings||{})||{}
 out.idempotency=mergeValue3(base.idempotency||{},local.idempotency||{},remote.idempotency||{})||{}
 return out
}
function mergeFirstSync(local,remote){
 const out=cloneState(remote||{})
 for(const k of Object.keys(local||{})){
  if(['book','calls','orders','tables','katEvents','pendingRecordings','idempotency','seq','meta'].includes(k))continue
  out[k]=cloneState(local[k])
 }
 out.tables=cloneState((local.tables&&local.tables.length)?local.tables:(remote?.tables||[]))
 const union=(larr,rarr)=>{const seen=new Set((rarr||[]).map(x=>String(x?.id)));return [...cloneState(rarr||[]),...cloneState((larr||[]).filter(x=>x&&!seen.has(String(x.id))))]}
 out.book=union(local.book,remote?.book)
 out.calls=union(local.calls,remote?.calls).sort((a,b)=>Number(b.ts||0)-Number(a.ts||0))
 const rOrders=cloneState(remote?.orders||[]),rIds=new Set(rOrders.map(o=>String(o.id)))
 out.orders=cloneState((local.orders||[]).filter(o=>o&&!rIds.has(String(o.id)))).concat(rOrders)
 out.meta={...(remote?.meta||{}),...(local?.meta||{})}
 const lseq=local.seq||{},rseq=remote?.seq||{}
 out.seq={bk:Math.max(Number(lseq.bk||0),Number(rseq.bk||0)),call:Math.max(Number(lseq.call||0),Number(rseq.call||0))}
 out.katEvents=cloneState(remote?.katEvents||[])
 out.pendingRecordings=cloneState(remote?.pendingRecordings||{})
 out.idempotency=cloneState(remote?.idempotency||{})
 return out
}
function commitBase(s){baseState=s?cloneState(s):null;savedBaseRev=serverRev;saveBase()}
function mergeServerState(s,rev){
 if(!s||typeof s!=='object')return false
 applyingRemote=true
 const remote=cloneState(s);remote.orders??=[];remote.book??=[];remote.calls??=[];if(!remote.tables)remote.tables=cloneState(db.tables)
 db=baseState?mergeStates3(baseState,db,remote):mergeFirstSync(db,remote)
 db.orders??=[];db.book??=[];db.calls??=[];if(!db.tables)db.tables=cloneState(remote.tables||[])
 ensureLocalIds()
 if(rev!==undefined&&rev!==null)serverRev=Number(rev)
 baseState=remote;savedBaseRev=serverRev;saveBase()
 saveLocal()
 applyingRemote=false
 return true
}
async function pushState(){if(!authUser)return;if(pushing){pushAgain=true;return}pushing=true
 let retryLater=false,netError=false
 try{
  if(!syncReady){retryLater=true;return}
  let done=false
  for(let attempt=0;attempt<6;attempt++){
   ensureLocalIds()
   let res
   try{res=await fetch(stateUrl(),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:db,baseRevision:serverRev})})}
   catch{netError=true;break}
   if(authExpired(res)){netError=true;break}
   if(res.status===409){
    let j=null;try{j=await res.json()}catch{}
    if(j&&j.state){mergeServerState(j.state,j.revision);if(!serverOnline){serverOnline=true;render(page)};retryLater=true;continue}
    netError=true;break
   }
   if(!res.ok){netError=true;break}
   const j=await res.json();serverRev=Number(j.revision||serverRev)
   if(!serverOnline){serverOnline=true;render(page)}
   if(j.state){adoptServerAdditions(j.state);commitBase(j.state)}else commitBase(db)
   retryLater=false;done=true;break
  }
  if(!done&&!netError)retryLater=true
  if(netError&&serverOnline){serverOnline=false;render(page)}
 }catch{saveLocal();if(serverOnline){serverOnline=false;render(page)}}
 finally{pushing=false;if(pushAgain||retryLater){pushAgain=false;schedulePush()}}
}
function replaceWithServerState(s){if(!s||typeof s!=='object')return;applyingRemote=true;s.orders??=[];s.book??=[];s.calls??=[];if(!s.tables)s.tables=db.tables;db=s;ensureLocalIds();baseState=cloneState(db);savedBaseRev=serverRev;saveBase();saveLocal();applyingRemote=false}
function serverBusyUI(){return modal.open||arranging||pushTimer||pushing||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')}
async function loadServerState(){if(!authUser)return;try{const res=await fetch(stateUrl(),{cache:'no-store'});if(authExpired(res))return;if(!res.ok)throw 0;const j=await res.json()
 const was=serverOnline;serverOnline=true;serverRev=Number(j.revision||0)
 if(!j.state||!j.state.meta?.initializedByClient){
  ensureLocalIds()
  // 새 브라우저(로컬 저장 없음)라면 서버의 매장 시드 상태를 그대로 기준 상태로 삼는다(매장 이름·기본 테이블 보존).
  const firstState=hadStoredState?db:{...j.state,meta:{...(j.state.meta||{}),initializedByClient:true}}
  const put=await fetch(stateUrl(),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:firstState,baseRevision:0})})
  if(authExpired(put))return
  if(put.ok){const pj=await put.json();serverRev=Number(pj.revision||serverRev);if(pj.state)replaceWithServerState(pj.state);else commitBase(db)}
  else if(put.status===409){
   const pj=await put.json().catch(()=>null)
   if(pj&&pj.state){
    serverRev=Number(pj.revision||serverRev)
    if(hadStoredState){applyingRemote=true;db=mergeFirstSync(db,pj.state);ensureLocalIds();baseState=cloneState(pj.state);savedBaseRev=serverRev;saveBase();saveLocal();applyingRemote=false}
    else replaceWithServerState(pj.state)
    syncReady=true
    await pushState()
   }
  }
  syncReady=true
 }else if(baseState&&savedBaseRev!==null&&savedBaseRev<=serverRev&&!sameJSON(db,baseState)){
  if(savedBaseRev===serverRev){schedulePush()}
  else{mergeServerState(j.state,serverRev);schedulePush()}
 }else replaceWithServerState(j.state)
 syncReady=true
 if(!was)render(page)
 }catch{serverOnline=false;syncReady=true;render(page)}}
async function pollState(){if(!authUser)return;if(!serverOnline){loadServerState();return}if(serverBusyUI())return
 try{const res=await fetch(stateUrl(),{cache:'no-store'});if(authExpired(res))return;if(!res.ok)throw 0;const j=await res.json();if(Number(j.revision)>serverRev){
  const hasLocal=baseState&&!sameJSON(db,baseState)
  if(hasLocal){mergeServerState(j.state,j.revision);schedulePush()}else{serverRev=Number(j.revision);replaceWithServerState(j.state)}
  render(page)}}
 catch{if(serverOnline){serverOnline=false;render(page)}}}
let page=0,selected=day()
const titles=['통합관리','예약 관리','통화 기록','매장 정보','응대 설정','매장 배치도','시간별 현황','고객 관리'],btn=(t,f,c='outline')=>`<button type="button" class="${c}" onclick="${f}">${t}</button>`,tag=(t,c='')=>`<span class="tag ${c}">${t}</span>`,empty=t=>'<div class="empty">'+t+'</div>',line=(a,b)=>'<div class="line">'+a+b+'</div>'
$('strong').innerHTML='<i>'+icon(0)+'</i>링테이블'
function books(d,all=false){return db.book.map((v,i)=>({...v,i})).filter(b=>b.date===d&&(all||!['취소','노쇼'].includes(b.status))).sort((a,b)=>a.time.localeCompare(b.time))}
function calls(limit){return db.calls.slice(0,limit).map(callRow).join('')||empty('아직 통화 기록이 없습니다.')}
function callRow(c,i){return btn('<i class="avatar">'+icon(0)+'</i><div class="grow">'+esc(c.title)+'<small>'+esc(c.summary)+'</small></div>'+(c.follow?tag('확인 필요'):'')+'<time>'+(c.date===day()?'':c.date.slice(5)+' ')+c.time+'</time>','historyView('+i+')','row')}
function show(t,s){modal.innerHTML=line('<h2>'+t+'</h2>','<button aria-label="닫기" onclick="modal.close()">'+icon(7)+'</button>')+s;if(!modal.open)modal.showModal()}
function historyView(i){let c=db.calls[i],bi=bookingIndex(c);show(esc(c.title),'<small>'+c.date+' · '+c.time+(c.katCallId?' · KAT 통화'+(c.duration?' · '+Math.round(c.duration)+'초':''):'')+'</small><p class="long">'+esc(c.summary)+'</p>'+(c.logs?.length?'<div class="chat">'+bubbles(c.logs)+'</div>':'<small>통화 요약</small>')+(c.localRecording?'<audio controls style="width:100%" src="'+esc(c.localRecording)+'"></audio>':c.recordings?.ai?.url?'<small>녹음 링크(1시간 만료): <a href="'+esc(c.recordings.ai.url)+'" target="_blank" rel="noreferrer">열기</a></small>':'')+(c.orderId?btn('주문서 보기','orderDetail('+c.orderId+')'):'')+(c.review&&bi>=0?btn('예약 요청 확인','edit('+bi+')','primary'):btn(c.follow?'확인 완료':'확인 필요로 표시','flag('+i+')')))}
function flag(i){db.calls[i].follow=!db.calls[i].follow;db.calls[i].flagsAt=new Date().toISOString();save();modal.close();render(page)}
function field(k,l,v,type='text',attr=''){return '<label>'+l+(type==='area'?'<textarea required maxlength="500" rows="3" name="'+k+'">'+esc(v)+'</textarea>':'<input required maxlength="60" type="'+type+'" name="'+k+'" value="'+esc(v)+'" '+attr+'>')+'</label>'}
function selectDate(d){selected=d;render(1)}
function calendar(){let d=new Date(selected+'T12:00'),m=d.getMonth(),y=d.getFullYear();return line(btn('이전','selectDate(\''+key(new Date(y,m-1,1))+'\')'),'<b>'+y+'년 '+(m+1)+'월</b>',btn('다음','selectDate(\''+key(new Date(y,m+1,1))+'\')'))+'<div class="cal">'+[...'일월화수목금토'].map(x=>'<small>'+x+'</small>').join('')+'<div></div>'.repeat(new Date(y,m,1).getDay())+Array.from({length:new Date(y,m+1,0).getDate()},(_,i)=>{let k=key(new Date(y,m,i+1)),a=books(k).length;return btn((i+1)+'<small>'+(a?a+'건':'&nbsp;')+'</small>',"selectDate('"+k+"')",k===selected?'primary':'')}).join('')+'</div>'}
const mins=s=>Number(s.slice(0,2))*60+Number(s.slice(3)),clock=m=>pad(Math.floor(m/60))+':'+pad(m%60)
const bubbles=l=>l.map(([me,s])=>'<div class="bubble '+(me?'mine':'')+'">'+esc(s)+'</div>').join('')
const busy=b=>b.status==='이용 중',live=b=>!['노쇼','취소','퇴점','현장 대기'].includes(b.status),end=b=>mins(b.time)+Number(b.duration||90),stamp=b=>Date.parse(b.date+'T'+b.time),finish=b=>stamp(b)+Number(b.duration||90)*60000
const nameOf=id=>db.tables.find(t=>t.id===id)?.name||'미배정',names=b=>(b.ids||[]).map(nameOf).join(' + ')||'미배정',arr=a=>a.map((v,i)=>({...v,i})),active=()=>arr(db.book).filter(live),capacity=ids=>db.tables.filter(t=>ids.includes(t.id)).reduce((a,t)=>a+t.seats,0)
const occupying=id=>active().find(b=>busy(b)&&b.ids.includes(id)),waiting=()=>arr(db.book).filter(b=>b.status==='현장 대기')
function clashes(b,skip=-1){
return active().filter(x=>x.i!==skip&&(x.ids||[]).some(id=>b.ids.includes(id))&&stamp(x)<finish(b)&&stamp(b)<(busy(x)&&finish(x)<=Date.now()?Math.max(finish(x),Date.parse(day(1)+'T00:00')):finish(x)))}
function optionsFor(b,skip=-1){
let groups=db.tables.map(t=>[t.id]);for(let g of new Set(db.tables.map(t=>t.group).filter(Boolean)))groups.push(db.tables.filter(t=>t.group===g).map(t=>t.id))
return groups.filter(ids=>capacity(ids)>=+b.num&&!clashes({...b,ids},skip).length).sort((a,c)=>capacity(a)-capacity(c))}
if(!db.tables){
let cap=Number(db.capacity),sizes=[]
while(cap>0){let v=cap===12||cap===10?2:Math.min(4,cap);sizes.push(v);cap-=v}
db.tables=sizes.map((seats,i)=>({id:i+1,seats,name:(i+1)+'번',pos:i,group:i<2?'창가':''}))
Object.assign(db,{duration:90,rest:'',pause:'',until:'',last:db.close,holidays:'',period:60,interval:30,party:8,extra:'유아 의자는 직원에게 확인해 주세요.'})
db.book.forEach(b=>{b.ids=[];b.duration=90});db.book.forEach((b,i)=>{if(live(b))b.ids=optionsFor(b,i)[0]||[]})
save()}
let arranging=false,moving=null
const formData=f=>Object.fromEntries(new FormData(f)),pick=(k,l,items,v)=>'<label>'+l+'<select name="'+k+'">'+items.map(([id,text])=>'<option value="'+esc(id)+'" '+(String(id)===String(v)?'selected':'')+'>'+esc(text)+'</option>').join('')+'</select></label>',box=s=>'<div class="box">'+s+'</div>',pill=(t,c)=>tag(esc(t),c),fmt=b=>dateText(b.date)+' '+b.time+' · '+b.num+'명',warn=s=>'<div class="alert">'+s+'</div>'
function working(d,t,len=1){return !db.rest.includes('일월화수목금토'[new Date(d+'T12:00').getDay()])&&!db.holidays.includes(d)&&t>=db.open&&mins(t)+len<=mins(db.close)&&!(db.pause&&t<db.until&&mins(t)+len>mins(db.pause))}
function valid(b){return stamp(b)>Date.now()&&b.date<=day(+db.period)&&working(b.date,b.time,+b.duration)&&b.time<=db.last}
function late(b){return b.status==='확정'&&stamp(b)<=Date.now()}
function upcoming(b){return b.status==='확정'&&stamp(b)>Date.now()&&stamp(b)-Date.now()<Number(db.duration)*60000}
function exceptionSummary(b){
 return [b.num>=+db.party?'단체 '+b.num+'명':'',b.note||''].filter(Boolean).join(' · ')||'직원 승인 필요'
}
function closeVisit(i,status){
 const b=db.book[i]
 if(!late(b)||!confirm(b.name+' · '+fmt(b)+' 예약을 '+(status==='퇴점'?'이용 완료':'노쇼')+'로 기록할까요?'))return
 b.status=status;b.closedAt=new Date().toISOString()
 clearReview(i);done()
}
function clearReview(i){
 const bid=db.book[i]?.id
 db.calls.filter(c=>((bid&&c.bookingId===bid)||bookingIndex(c)===i)&&c.review).forEach(c=>{c.review=false;c.follow=false;c.flagsAt=new Date().toISOString()})
}
function arrivalBox(b,i){
 const elapsed=Math.floor((Date.now()-stamp(b))/60000)
 return warn('<b>도착 확인 필요 · '+elapsed+'분 경과</b><p>예정 '+b.time+' ~ '+clock(end(b)%1440)+' · '+b.duration+'분</p><div class="wrap">'+btn('이용 완료',"closeVisit("+i+",'퇴점')")+btn('노쇼 처리',"closeVisit("+i+",'노쇼')",'warn')+'</div><small>방금 도착한 손님은 아래에서 지금 입장을 선택하세요.</small>')
}
function draftMessage(b,old){
 if(b.status!=='확정'||stamp(b)<=Date.now())return
 if(old?.status==='확정'&&['date','time','num','name'].every(k=>String(b[k])===String(old[k])))return
 b.message=sms(b);b.messageAt=day()+' '+now();b.messageDone=false
}
function drafts(){return arr(db.book).filter(b=>b.message&&b.status==='확정'&&!late(b)&&!b.messageDone)}
function messageList(){
 show('예약 확정 문자','<p class="sub">자동 작성된 초안입니다. 실제 발송은 연결되지 않았습니다.</p>'+ (drafts().map(b=>btn('<div class="grow">'+esc(b.name)+' · '+fmt(b)+'<small>'+esc(b.message)+'</small></div>'+tag('미발송'),'messageView('+b.i+')','row')).join('')||empty('확인할 초안이 없습니다.')))
}
function messageView(i){
 const b=db.book[i]
 show('확정 문자 · 미발송','<small>작성 '+esc(b.messageAt)+'</small><textarea readonly id="messageBody" rows="5">'+esc(b.message)+'</textarea><div class="wrap">'+btn('문구 복사','copyMessage()','primary')+btn('초안 확인 완료','completeMessage('+i+')')+'</div><output id="copyStatus"></output><p class="sub">이 화면에서 고객에게 문자가 전송되지 않습니다.</p>')
}
async function copyMessage(){let el=$('#messageBody');try{await navigator.clipboard.writeText(el.value);$('#copyStatus').textContent='문구를 복사했습니다.'}catch{el.select();$('#copyStatus').textContent='선택한 내용을 복사하세요.'}}
function completeMessage(i){db.book[i].messageDone=true;done()}
function pendingVisits(){return arr(db.book).filter(b=>b.status==='대기'||late(b)).sort((a,b)=>stamp(a)-stamp(b))}
function staffCount(){return pendingVisits().length+db.calls.filter(c=>c.follow&&!c.review).length}
function staffList(){
 const list=pendingVisits(),calls=db.calls.map((c,i)=>({...c,i})).filter(c=>c.follow&&!c.review)
 const group=(title,items)=>items.length?'<h3>'+title+' · '+items.length+'건</h3>'+items.map(b=>'<small>'+dateText(b.date)+'</small>'+row(b)).join(''):''
 show('직원 확인',group('예약 승인 요청',list.filter(b=>b.status==='대기'))+group('도착 확인 필요',list.filter(late))+(calls.length?'<h3>통화 확인</h3>'+calls.map(c=>callRow(c,c.i)).join(''):'')+(staffCount()?'':empty('확인할 업무가 없습니다.')))
}

function issue(b){if(!live(b)||busy(b))return ''
if(!b.ids.length)return '테이블 미배정'
if(clashes(b,b.i).length)return '예약 충돌'
if(b.date===day()&&stamp(b)>Date.now()&&stamp(b)-Date.now()<15*60000&&b.ids.some(occupying))return '앞 손님 이용 중'
if(!working(b.date,b.time,+b.duration))return '영업 일정 확인'
return ''}
function problems(){return active().filter(b=>b.date>=day()&&issue(b))}
function row(b){let badge=late(b)?'도착 확인 필요':b.status==='대기'?'직원 승인 대기':b.status==='퇴점'?'이용 완료':issue(b)||b.status
return btn('<b>'+b.time+'</b><div class="grow">'+esc(b.name)+' · '+b.num+'명<small>'+esc(names(b))+' · '+b.src+(b.phone?' · '+esc(phoneText(b.phone)):'')+(b.note?' · '+esc(b.note):'')+'</small></div>'+pill(badge,late(b)||issue(b)?'red':busy(b)||badge==='확정'?'green':'gray'),'edit('+b.i+')','row')}
function rows(d,all=false){return books(d,all).filter(b=>all||live(b)).map(row).join('')||empty('예약이 없습니다.')}
function notices(){let items=problems().filter(b=>page!==5||b.date===selected);return (items.length?warn('<b>좌석 확인 필요 '+items.length+'건</b>'+items.map(b=>'<small>'+dateText(b.date)+'</small>'+row(b)).join('')):'')+((page!==5||selected===day())&&waiting().length?box('<h2>현장 대기 '+waiting().length+'팀</h2>'+waiting().map(row).join('')):'')}
function floorDate(){return page===5?selected:day()}
function changeFloorDate(d){
 if(!d||!/^\d{4}-\d{2}-\d{2}$/.test(d))return render()
 selected=d
 render(5)
}
function dateBar(){
 const d=floorDate()
 return '<div class="floorDate">'+btn('전날','changeFloorDate(day(-1,new Date(floorDate()+&quot;T12:00&quot;)))')+'<input type="date" aria-label="배치도 날짜" value="'+d+'" onchange="changeFloorDate(this.value)">'+btn('다음 날','changeFloorDate(day(1,new Date(floorDate()+&quot;T12:00&quot;)))')+btn('오늘','changeFloorDate(day())',d===day()?'primary':'outline')+'</div>'
}
function floorEntries(id){
 return books(floorDate()).filter(b=>(live(b)||b.status==='퇴점')&&b.ids.includes(id))
}
function floorCount(){
 if(floorDate()===day())return db.tables.filter(t=>!occupying(t.id)).length+'개 비어 있음'
 const list=books(floorDate()).filter(b=>live(b)||b.status==='퇴점')
 return '이용·예약 '+list.length+'건 · '+list.reduce((total,b)=>total+Number(b.num),0)+'명'
}
const JOIN_PALETTE=['#7c3aed','#0d9488','#db2777','#c2410c']
function tileShape(t){return ['round','room','bar'].includes(t.shape)?t.shape:'rect'}
function tileSpan(t){const shape=tileShape(t),seats=Number(t.seats)||0
 if(shape==='room')return seats>=7?3:2
 if(shape==='bar')return 2
 if(shape==='round')return seats>=5?2:1
 return seats>=9?3:seats>=5?2:1}
function joinBookings(d){
 const seen=new Set(),out=[]
 for(const b of books(d)){
  if(!live(b)||!Array.isArray(b.ids)||b.ids.length<2)continue
  const k=String(b.id??('i'+b.i))
  if(seen.has(k))continue
  seen.add(k);out.push({...b,_key:k})
 }
 return out.sort((a,b)=>stamp(a)-stamp(b)||a._key.localeCompare(b._key))
}
function joinInfoFor(t,d){
 const all=joinBookings(d),mine=all.filter(b=>b.ids.some(id=>String(id)===String(t.id)))
 if(!mine.length)return null
 let pick=mine[0]
 if(d===day()){
  const busyNow=mine.find(b=>busy(b))
  if(busyNow)pick=busyNow
  else{const later=mine.filter(b=>finish(b)>Date.now());if(later.length)pick=later[0]}
 }
 return {id:pick._key,num:Number(pick.num)||0,name:pick.name||'손님',status:pick.status,color:all.indexOf(pick)%JOIN_PALETTE.length,more:mine.length-1,tables:pick.ids.slice()}
}
function joinGroupList(){
 const m=new Map()
 for(const t of db.tables){const g=String(t.group||'').trim();if(!g)continue;if(!m.has(g))m.set(g,[]);m.get(g).push(t)}
 return [...m].filter(([,list])=>list.length>=2).map(([name,list])=>({name,ids:list.map(t=>t.id)}))
}
function joinGroupInfoFor(t,d){
 const name=String(t.group||'').trim();if(!name)return null
 const list=joinGroupList(),idx=list.findIndex(g=>g.name===name)
 if(idx<0)return null
 const color=(joinBookings(d).length+idx)%JOIN_PALETTE.length
 return {name,ids:list[idx].ids,color,more:list[idx].ids.length-1}
}
function floorLayout(){
 const maxPos=Math.max(-1,...db.tables.map(t=>{const p=Number(t.pos);return Number.isFinite(p)?p:-1}))
 const count=Math.max(6,maxPos+1)+(arranging?3:0)
 const byPos=new Map();db.tables.forEach(t=>{const p=Number(t.pos);const i=Number.isFinite(p)?p:0;if(!byPos.has(i))byPos.set(i,t)})
 const items=[]
 for(let i=0;i<count;i++){const t=byPos.get(i);items.push(t?{t,span:tileSpan(t)}:{pos:i,span:1})}
 const out=[];let col=0
 for(const it of items){
  if(col+it.span>3){while(col<3){out.push({gap:true});col++}col=0}
  out.push(it);col+=it.span
 }
 while(col>0&&col<3){out.push({gap:true});col++}
 return out
}
function tile(t){
 const d=floorDate(),shape=tileShape(t),span=tileSpan(t),seats=Number(t.seats)||0,join=joinInfoFor(t,d),group=join?null:joinGroupInfoFor(t,d)
 const cls=['tile','shape-'+shape,span>1?'s'+span:'',seats<=2&&shape!=='room'&&shape!=='bar'?'compact':'',join?'joined jc'+join.color:group?'joined jgroup jc'+group.color:''].filter(Boolean)
 const attrs=' data-tid="'+esc(t.id)+'"'+(join?' data-join="'+esc(join.id)+'" data-jc="'+join.color+'"':group?' data-join-group="'+esc(group.name)+'" data-jgc="'+group.color+'"':'')
 const head='<span class="thead"><span class="tname">'+esc(t.name)+'</span><span class="tcap'+(seats>=5?' hot':'')+'">'+seats+'인</span>'+(shape==='room'?'<em class="tbadge room">룸</em>':shape==='bar'?'<em class="tbadge bar">바</em>':'')+'</span>'
 const dots=shape==='round'?'':'<span class="dots" aria-hidden="true">'+Array.from({length:Math.max(1,Math.min(seats,12))},()=>'<span class="dot"></span>').join('')+(seats>12?'<span class="dotmore">+'+(seats-12)+'</span>':'')+'</span>'
 const jtag=join?'<em class="jtag" title="합석 · '+esc(join.tables.map(id=>nameOf(id)).join(' + '))+' · '+esc(join.name)+'">합석 · '+join.num+'명 '+esc(join.name)+(join.status==='대기'?' (대기)':'')+(join.more?' +'+join.more:'')+'</em>':group&&!arranging?'<em class="jtag group" title="합석 그룹 · '+esc(group.name)+' · '+esc(group.ids.map(nameOf).join(' + '))+' (예약 전 설정)">'+esc(group.name)+'</em>':''
 if(!arranging&&page===5){
  const list=floorEntries(t.id),today=selected===day(),cur=today&&occupying(t.id)
  const risk=list.some(b=>issue(b)), soon=today&&list.some(upcoming), overdue=list.some(late)
  const status=cur?(finish(cur)<=Date.now()?'퇴점 확인':cur.num+'명 이용 중'):overdue?'도착 확인 필요':soon?'예약 임박':today?'빈 테이블':list.length?'':'예약 없음'
  const slots=list.filter(b=>live(b)||!today).filter(b=>!(cur&&join&&String(b.id??('i'+b.i))===join.id)).map(b=>'<small>'+b.time+' · '+Number(b.num)+'명'+(b.ids.length>1?' 합석':'')+(b.status==='확정'?'':' '+esc(b.status))+'</small>').join('')
  cls.push('dated');const tone=risk?'danger':cur?'used':overdue||soon?'soon':list.length?'reserved':'';if(tone)cls.push(tone)
  return '<button type="button" class="'+cls.join(' ')+'"'+attrs+' onclick="tableClick('+t.id+')">'+head+dots+(status?'<b>'+status+'</b>':'')+(risk?'<b>좌석 확인</b>':'')+(cur?'<small>'+clock(end(cur)%1440)+' 퇴점 예정</small>':'')+slots+jtag+'</button>'
 }

 let cur=occupying(t.id),overdue=active().find(b=>late(b)&&b.date===day()&&b.ids.includes(t.id)),next=active().filter(b=>!busy(b)&&stamp(b)>Date.now()&&b.ids.includes(t.id)&&b.date===day()).sort((a,b)=>stamp(a)-stamp(b))[0],risk=next&&issue(next)
 let label=arranging?(moving===t.id?'이동할 곳 선택':'편집'):cur?(finish(cur)<=Date.now()?'퇴점 확인':cur.num+'명 이용 중'):overdue?'도착 확인 필요':next&&upcoming(next)?'예약 임박':'빈 테이블'
 const tone=risk?'danger':cur?'used':label==='예약 임박'?'soon':'';if(tone)cls.push(tone)
 return '<button type="button" class="'+cls.join(' ')+'"'+attrs+' onclick="tableClick('+t.id+')">'+head+dots+'<b>'+label+'</b><small>'+esc(arranging?t.group||'단독':overdue?overdue.time+' · '+overdue.num+'명':risk|| (next?next.time+(next.status==='대기'?' 승인 대기':' 예약'):cur?clock(end(cur))+' 퇴점 예정':'예약 없음'))+'</small>'+jtag+'</button>'}
function floor(){
return box(line('<h2>매장 배치도</h2>','<div class="joinActions">'+btn('합석 설정','openJoin()','outline')+btn(arranging?'편집 완료':'배치 편집','arranging=!arranging;moving=null;render(5)','link')+'</div>')+(arranging?'':dateBar())+'<small>'+db.tables.length+'개 테이블 · 총 '+capacity(db.tables.map(t=>t.id))+'석 · '+floorCount()+'</small><p class="sub">기본 이용 '+db.duration+'분 · 예약 '+db.duration+'분 전부터 임박 표시 · 이용 중인 자리는 퇴점 처리 후 비워집니다.</p>'+(arranging?'<p>'+(moving?'옮길 칸을 눌러 주세요. 기존 테이블과 위치를 바꿀 수도 있어요.':'빈칸에서 추가하고 테이블을 눌러 변경하세요.')+'</p>':'')+'<div class="floor">'+floorLayout().map(it=>it.gap?'<div class="slot gap" aria-hidden="true"></div>':it.t?tile(it.t):arranging?btn(moving?'이동':'+ 추가','spot('+it.pos+')','slot'):'<div class="slot"></div>').join('')+'</div><small>입구 방향 ↓ · 같은 합석 그룹은 함께 배정할 수 있습니다.</small>')}
let bridgeFrame=null
function queueJoinBridges(){
 if(typeof requestAnimationFrame!=='function')return
 if(bridgeFrame!==null&&typeof cancelAnimationFrame==='function')cancelAnimationFrame(bridgeFrame)
 bridgeFrame=requestAnimationFrame(()=>{bridgeFrame=null;drawJoinBridges()})
}
function drawJoinBridges(){
 try{
  if(page!==0&&page!==5)return
  const floorEl=document.querySelector('main .floor')
  if(!floorEl||typeof floorEl.getBoundingClientRect!=='function'||typeof floorEl.querySelectorAll!=='function'||typeof document.createElementNS!=='function')return
  const old=floorEl.querySelector('svg.jbridges');if(old&&old.remove)old.remove()
  const groupTiles=[...floorEl.querySelectorAll('.tile[data-join-group]')]
  const bookTiles=[...floorEl.querySelectorAll('.tile[data-join]')]
  if(groupTiles.length<2&&bookTiles.length<2)return
  const fr=floorEl.getBoundingClientRect();if(!fr.width||!fr.height)return
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('class','jbridges');svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','0 0 '+fr.width+' '+fr.height)
  let drew=false
  const drawSet=(els,colorKey,dashed)=>{
   if(els.length<2)return
   const col=JOIN_PALETTE[Number(els[0].dataset[colorKey])||0]||JOIN_PALETTE[0]
   const el=(tag,attrs)=>{const n=document.createElementNS('http://www.w3.org/2000/svg',tag);for(const k in attrs)n.setAttribute(k,attrs[k]);svg.appendChild(n)}
   for(let i=0;i<els.length-1;i++){
    const a=els[i].getBoundingClientRect(),b=els[i+1].getBoundingClientRect()
    const ax1=a.left-fr.left,ay1=a.top-fr.top,ax2=a.right-fr.left,ay2=a.bottom-fr.top
    const bx1=b.left-fr.left,by1=b.top-fr.top,bx2=b.right-fr.left,by2=b.bottom-fr.top
    const yOverlap=Math.min(ay2,by2)-Math.max(ay1,by1), xOverlap=Math.min(ax2,bx2)-Math.max(ax1,bx1)
    const hgap=bx1>=ax2?bx1-ax2:ax1>=bx2?ax1-bx2:Infinity
    const vgap=by1>=ay2?by1-ay2:ay1>=by2?ay1-by2:Infinity
    let x1,y1,x2,y2
    if(yOverlap>16&&hgap<=32){const y=(Math.max(ay1,by1)+Math.min(ay2,by2))/2;if(bx1>=ax2){x1=ax2;x2=bx1}else{x1=ax1;x2=bx2}y1=y2=y}
    else if(xOverlap>16&&vgap<=32){const x=(Math.max(ax1,bx1)+Math.min(ax2,bx2))/2;if(by1>=ay2){y1=ay2;y2=by1}else{y1=ay1;y2=by2}x1=x2=x}
    else continue
    const cap=dashed?'butt':'round', dash=dashed?{'stroke-dasharray':'9 7'}:{}
    el('line',Object.assign({x1,y1,x2,y2,stroke:'#ffffff','stroke-width':10,'stroke-linecap':cap},dash))
    el('line',Object.assign({x1,y1,x2,y2,stroke:col,'stroke-width':5.5,'stroke-linecap':cap},dash))
    el('circle',{cx:x1,cy:y1,r:5.5,fill:col,stroke:'#ffffff','stroke-width':2})
    el('circle',{cx:x2,cy:y2,r:5.5,fill:col,stroke:'#ffffff','stroke-width':2})
    drew=true
   }
  }
  const collect=(tiles,key)=>{const groups=new Map();tiles.forEach(el=>{const k=el.dataset[key];if(!k)return;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(el)});return groups}
  for(const [,els] of collect(groupTiles,'joinGroup'))drawSet(els,'jgc',true)
  for(const [,els] of collect(bookTiles,'join'))drawSet(els,'jc',false)
  if(drew)floorEl.appendChild(svg)
 }catch{}
}
function spot(pos){if(moving){let a=db.tables.find(t=>t.id===moving),b=db.tables.find(t=>t.pos===pos);if(b)b.pos=a.pos;a.pos=pos;moving=null;save();render(5)}else tableForm({pos,name:(db.tables.length+1)+'번',seats:4,group:''})}
function tableClick(id){let t=db.tables.find(t=>t.id===id)
if(arranging)return moving?spot(t.pos):tableForm(t)
if(page===5){
 const cur=selected===day()&&occupying(id)
 let list=floorEntries(id)
 if(cur&&!list.some(b=>b.i===cur.i))list.unshift(cur)
 const current=selected!==day()?'':cur?btn('퇴점 처리','checkout('+cur.i+')','primary')+btn('이용 시간 변경','edit('+cur.i+')'):btn('워크인 입장','walk('+id+')','primary')
 return show(esc(t.name)+' · '+t.seats+'인석','<b>'+dateText(selected)+'</b><div class="wrap">'+current+(selected>=day()?btn('예약 추가','edit(-1,{ids:['+id+']})'):'')+'</div>'+(list.map(row).join('')||empty('이날 등록된 예약이 없습니다.')))
}
let b=occupying(id);show(esc(t.name)+' · '+t.seats+'인석','<div class="wrap">'+(b?btn('퇴점 처리','checkout('+b.i+')','primary')+btn('이용 시간 변경','edit('+b.i+')'):btn('워크인 입장','walk('+id+')','primary')+btn('예약 추가','edit(-1,{ids:['+id+']})'))+'</div>'+active().filter(x=>x.ids.includes(id)&&(busy(x)||x.date>=day())).sort((a,b)=>stamp(a)-stamp(b)).map(x=>'<small>'+dateText(x.date)+'</small>'+row(x)).join(''))}
function tableForm(t){
const shape=['round','room','bar'].includes(t.shape)?t.shape:'auto'
show('테이블 설정','<form id="tableForm">'+field('name','이름',t.name)+field('seats','좌석 수',t.seats,'number','min="1" max="100"')+pick('shape','모양',[['auto','기본(인원 자동)'],['round','원형'],['room','룸'],['bar','바']],shape)+'<p class="sub" style="margin:-6px 0 4px">기본은 좌석 수에 맞춰 자동으로 정해져요. 5인 이상은 2칸, 룸은 더 넓게 표시됩니다.</p>'+field('group','합석 그룹 · 동일한 이름끼리 합석 가능',t.group).replace('required','')+'<p id="error"></p><button class="primary">저장</button></form>'+(t.id?'<div class="wrap">'+btn('위치 이동','move('+t.id+')')+btn('삭제','removeTable('+t.id+')','warn')+'</div>':''))
$('#tableForm').onsubmit=e=>{e.preventDefault();let v=formData(e.target);v.seats=Number(v.seats);v.name=v.name.trim();v.group=v.group.trim();v.shape=v.shape||'auto'
if(!v.name||db.tables.some(x=>x.id!==t.id&&x.name===v.name))return $('#error').textContent='다른 이름을 입력해 주세요.'
if(t.id&&active().some(x=>x.ids.includes(t.id)&&(busy(x)||x.date>=day())&&(capacity(x.ids)-t.seats+v.seats<x.num||x.ids.length>1&&v.group!==t.group)))return $('#error').textContent='사용 중이거나 예약된 좌석을 먼저 변경해 주세요.'
if(!t.id){t.id=Date.now();db.tables.push(t)}Object.assign(t,v);done()}}
function move(id){moving=id;modal.close();render(5)}
function removeTable(id){if(active().some(b=>b.ids.includes(id)&&(busy(b)||b.date>=day())))return $('#error').textContent='이용 중인 손님이나 예정된 예약이 있습니다.'
if(confirm('테이블을 삭제할까요?')){db.tables=db.tables.filter(t=>t.id!==id);done()}}
function done(){save();modal.close();render()}
function checkout(i){if(confirm('퇴점으로 처리하고 자리를 비울까요?')){let b=db.book[i];b.status='퇴점';b.left=new Date().toISOString();done()}}
function walk(id){edit(-1,{src:'워크인',name:'현장 손님',date:day(),time:now(),ids:id?[id]:[]})}
function alternatives(b,i){let slots=[]
for(let m=mins(db.open);m<mins(db.close);m+=Number(db.interval)){let v={...b,time:clock(m)};if(valid(v)&&optionsFor(v,i).length)slots.push(m)}
return slots.sort((a,c)=>Math.abs(a-mins(b.time))-Math.abs(c-mins(b.time))).slice(0,3).map(clock)}
function sms(b){return '['+db.shop+'] '+b.name+'님, '+b.date+' '+b.time+' '+b.num+'명 예약'+(b.status==='대기'?' 요청을 접수했습니다. 매장 확인 후 확정됩니다.':b.status==='취소'?'이 취소되었습니다.':'이 확정되었습니다.')+' '+db.location}
function edit(i=-1,preset={}){
let old=db.book[i],b=old||{name:'',date:[1,5].includes(page)?selected:day(1),time:'18:00',duration:db.duration,num:2,ids:[],src:'수기',...preset}
let seated=busy(b),queue=b.status==='현장 대기',walkin=queue||!old&&b.src==='워크인'
if(queue)b={...b,date:day(),time:now()}
let past=b.status==='노쇼'||b.status==='퇴점'||b.status==='취소'
let summary=old?'<small>'+esc(b.src+' · '+b.status+' · '+names(b))+'</small>':''
if(old&&late(b))summary+=arrivalBox(b,i)
if(old&&b.status==='대기')summary+=warn('<b>직원 승인 대기</b><p class="long">'+esc(exceptionSummary(b))+'</p><small>요청과 좌석을 확인한 뒤 예약을 확정하세요.</small>')
if(old&&b.message&&b.status==='확정'&&!late(b))summary+=btn('확정 문자 보기','messageView('+i+')','link')
if(past)return show('이용 기록',summary+'<p>'+esc(fmt(b)+' · '+b.name+' '+(b.note||''))+'</p>')
let actions=seated?btn('퇴점 처리','checkout('+i+')'):(page!==5||selected===day())?btn('현장 대기 등록','storeBook("wait")'):''
if(old&&!seated)actions+=btn('취소 처리','cancelBooking('+i+')','warn')
if(old&&!seated&&!queue&&(page!==5||selected===day()))actions=btn('지금 입장','storeBook("in")','primary')+actions
show(seated?'이용 중인 손님':walkin?'워크인 입장':old?'예약 상세':'예약 추가',summary+'<form id="booking">'+field('name','고객 별명',b.name,'text','placeholder="예시 손님"')+field('phone','연락처 (선택)',phoneText(b.phone||''),'tel','placeholder="010-0000-0000"').replace('required','')+(seated||walkin?'<p>입장 '+b.date+' '+b.time+'</p>':'<div class="fields">'+field('date','방문일',b.date,'date')+field('time','시간',b.time,'time')+'</div>')+'<div class="fields">'+field('num','인원',b.num,'number','min="1" max="500"')+field('duration','이용 시간(분)',b.duration,'number','min="1" max="1440"')+'</div><label>테이블<select name="tables"><option value="">자동 배정</option></select></label>'+field('note','특별 요청',b.note||'').replace('required','')+'<div id="check"></div><button class="primary">'+(walkin?'지금 입장':b.status==='대기'?'예약 확정':'저장')+'</button></form><div class="wrap">'+actions+'</div>'+(old&&!seated&&!queue?'<details><summary>문자 미리보기 · 발송 안 됨</summary><p>'+esc(sms(b))+'</p></details>':''))
let f=$('#booking'),sel=f.elements.tables
let groups=db.tables.map(t=>[t.id])
for(let g of new Set(db.tables.map(t=>t.group).filter(Boolean))){let ids=db.tables.filter(t=>t.group===g).map(t=>t.id);if(ids.length>1)groups.push(ids)}
if(b.ids.length&&!groups.some(g=>g.join()===b.ids.join()))groups.push(b.ids)
for(let ids of groups)sel.add(new Option(names({ids})+' · '+capacity(ids)+'석',ids.join()))
sel.value=b.ids.join()
function draft(mode){
let v={...b,...formData(f)},enter=mode==='in'||walkin
if(enter){v.date=day();v.time=now()}
v.name=v.name.trim();v.num=+v.num;v.duration=+v.duration
v.ids=sel.value?sel.value.split(',').map(Number):optionsFor(v,i)[0]||[]
return v}
function verify(v,enter){
let bad=clashes(v,i),free=optionsFor(v,i),reason=''
if(!seated&&!enter&&!valid(v)&&!(old&&v.date===day()&&v.time===old.time&&finish(v)>Date.now()))reason='영업시간, 휴무, 휴식 시간 또는 예약 가능 기간을 확인해 주세요.'
else if(!v.ids.length||capacity(v.ids)<v.num)reason='인원에 맞는 빈 테이블이 없습니다.'
else if(enter&&v.ids.some(occupying))reason='아직 손님이 이용 중입니다. 퇴점 처리 후 입장할 수 있어요.'
else if(bad.length)reason=bad.map(x=>esc(names(x)+' · '+x.time+' '+x.name+' '+x.status)+' 일정과 겹칩니다.').join('<br>')
if(!reason&&!seated&&!enter&&active().some(x=>x.i!==i&&!x.ids.length&&stamp(x)<finish(v)&&stamp(v)<finish(x)))reason='같은 시간에 미배정 예약이 있습니다. 먼저 배정해 주세요.'
let choices=free.filter(a=>a.join()!==v.ids.join()&&(!enter||!a.some(occupying)))
$('#check').innerHTML=(reason?warn(reason):'<p class="ok">'+esc(names(v))+' · '+clock(end(v)%1440)+'까지 이용</p>')+(reason&&choices.length?'<p>대체 좌석</p><div class="wrap">'+choices.map(ids=>btn(esc(names({ids})),"choose('"+ids.join()+"')")).join('')+'</div>':'')+(reason&&!enter&&!seated?'<div class="wrap">'+alternatives(v,i).map(t=>btn(t,"setTime('"+t+"')")).join('')+'</div>':'')+(walkin&&bad.length&&!bad.some(busy)&&capacity(v.ids)>=v.num?btn('이미 착석한 손님으로 기록', 'storeBook(&quot;actual&quot;)','warn'):'')+(enter&&!working(v.date,v.time,v.duration)?'<small>현장 입장 기록 · 영업시간 외 이용 포함</small>':'')
return {reason,bad}}
window.choose=ids=>{sel.value=ids;refresh()}
window.setTime=t=>{f.elements.time.value=t;sel.value='';refresh()}
function refresh(){if(f.elements.num.value&&f.elements.duration.value&&(seated||walkin||f.elements.time.value&&f.elements.date.value))verify(draft(),walkin)}
f.oninput=refresh;refresh()
window.storeBook=mode=>{
if(!f.reportValidity())return
let v=draft(mode),enter=mode==='in'||walkin
if(!v.name)return $('#check').innerHTML=warn('별명을 입력해 주세요.')
if(mode==='wait'){if(!confirm('기존 배정은 해제하고 현장 대기로 등록할까요?'))return;v.status='현장 대기';v.ids=[];v.date=day();v.time=now()}
else{
let {reason,bad}=verify(v,enter)
if(reason){
if(!((seated||mode==='actual')&&bad.length&&capacity(v.ids)>=v.num&&!bad.some(busy)&&confirm('다음 예약과 충돌합니다. 실제 이용 시간을 반영하고 충돌 경고를 남길까요?')))return}
if(enter&&old&&!queue)v.original={date:b.date,time:b.time};v.status=enter||seated?'이용 중':'확정'
}
delete v.tables
draftMessage(v,old);if(i<0)db.book.push(v);else {db.book[i]=v;clearReview(i)}
selected=v.date;save()
{modal.close();render(page===5||enter||seated||mode==='wait'?5:1)}}
f.onsubmit=e=>{e.preventDefault();storeBook('save')}
}
function cancelBooking(i){if(confirm('취소 처리할까요?')){db.book[i].status='취소';clearReview(i);done()}}
function timeline(){let intervals=[];for(let m=mins(db.open);m<mins(db.close);m+=+db.interval)intervals.push(m)
return box(line('<h2>시간별 테이블 이용</h2>','<input style="width:160px" type="date" value="'+selected+'" onchange="if(this.value){selected=this.value;render()}">')+'<small>시간 칸을 누르면 예약을 확인하거나 추가할 수 있어요.</small><div class="scroll"><table><tr><th>시간</th>'+db.tables.map(t=>'<th>'+esc(t.name)+'<br>'+t.seats+'석</th>').join('')+'</tr>'+intervals.map(m=>'<tr><th>'+clock(m)+'</th>'+db.tables.map(t=>{
let slot={ids:[t.id],date:selected,time:clock(m),duration:db.interval}
let matches=clashes(slot)
return '<td>'+(matches.length?matches.map(b=>btn(esc(b.name)+' '+b.num+'명','edit('+b.i+')',matches.length>1?'red':busy(b)?'green':'hold')).join(''):working(selected,slot.time)?btn('＋',"edit(-1,{ids:["+t.id+"],date:selected,time:'"+slot.time+"'})",'link'):'휴식')+'</td>'}).join('')+'</tr>').join('')+'</table></div>')}
function customers(q=''){let names=[...new Set(db.book.map(b=>b.name))].filter(n=>n.includes(q))
return names.map(n=>{let list=arr(db.book).filter(b=>b.name===n).sort((a,b)=>stamp(b)-stamp(a));return '<details><summary>'+esc(n)+' · 방문 '+list.filter(b=>b.status==='퇴점').length+'회 · 기록 '+list.length+'건</summary>'+list.map(b=>'<small>'+b.date+'</small>'+row(b)).join('')+'</details>'}).join('')||empty('고객 기록이 없습니다.')}
function prefs(n){
let opt=(k,l,type='text',req=true,attr='')=>{let f=field(k,l,db[k],type,attr);return req?f:f.replace('required','')}
let number=(k,l,max)=>opt(k,l,'number',true,'min="1" max="'+max+'"')
if(n===4)return box('<h2>AI 전화 응대</h2><p class="sub">전화 응대 방식·첫 인사·지시문은 KAT Cloud 콘솔의 <b>예약 문의 접수</b> 에이전트에서 설정합니다. 매장명·영업시간·메뉴·주차·위치·테이블 정보는 이 앱의 매장 정보에 입력된 값을 KAT 에이전트가 전화 안내에 사용합니다.</p><div class="wrap">'+tag('AI 전화 매니저 070-5275-5951','green')+'<a class="link" href="https://app.katcloud.kr/home" target="_blank" rel="noreferrer">KAT Cloud 콘솔 열기</a></div>')+box('<form onsubmit="settings(event)">'+pick('auto','예약 처리',[[1,'좌석 확인 후 자동 확정 · 단체·요청사항은 직원 확인'],[0,'직원 확인 후 확정']],+db.auto)+'<p class="sub">전화로 접수된 예약을 바로 확정할지, 직원이 확인한 뒤 확정할지 정합니다. 단체나 특별 요청이 있는 예약은 항상 직원 확인이 필요합니다.</p><p id="error"></p><button class="primary">변경사항 저장</button> <output></output></form>')
return box('<form onsubmit="settings(event)">'+(n===3?opt('shop','매장명')+'<div class="fields">'+opt('open','영업 시작','time')+opt('close','영업 종료','time')+opt('pause','휴식 시작','time',false)+opt('until','휴식 종료','time',false)+opt('last','마지막 주문','time')+opt('rest','휴무 요일 (예: 월화)','text',false)+'</div>'+opt('holidays','임시휴무 (YYYY-MM-DD, 쉼표 구분)','area',false)+'<div class="fields">'+number('duration','기본 이용 시간(분)',600)+number('period','예약 가능 기간(일)',365)+pick('interval','현황판·추천 간격(분)',[15,30,60].map(x=>[x,x+'분']),db.interval)+number('party','직원 확인 인원 기준',500)+'</div>'+opt('menu','메뉴와 가격','area')+opt('parking','주차 안내','area')+opt('location','위치 안내','area')+opt('extra','반려동물 · 콜키지 · 유아 의자 · 포장 · 배달 안내','area'):'')+'<p id="error"></p><button class="primary">변경사항 저장</button> <output></output></form>')}
function settings(e){e.preventDefault();let v=formData(e.target)
if(page===3){
if(v.open>=v.close||v.last<v.open||v.last>v.close||((v.pause||v.until)&&!(v.pause>=v.open&&v.until<=v.close&&v.pause<v.until))||/[^일월화수목금토 ,]/.test(v.rest)||v.holidays.split(',').some(x=>x.trim()&&!/^\d{4}-\d\d-\d\d$/.test(x.trim())))return $('#error').textContent='영업시간, 휴식 시간, 마지막 주문 또는 휴무 형식을 확인하세요.'
}else{v.auto=v.auto==='1'}
Object.assign(db,v);save();render();$('output').textContent='저장했습니다.'}
function render(n=page){
page=n
$('nav').innerHTML=[0,5,1,6,8,2,7,3,4].map(j=>btn(icon([1,2,3,4,5,1,3,8,2][j])+titles[j],'arranging=false;moving=null;render('+j+')',j===n?'on':'')).join('')
$('header').innerHTML='<b>'+icon(4)+esc(db.shop)+'</b><div class="hright">'+(serverOnline?tag('KAT 연동 · 실시간 동기화','green'):tag('로컬 모드'))+acctHtml()+'</div>'
let today=books(day()).filter(live),total=today.reduce((a,b)=>a+Number(b.num),0)
let s=line('<div><h1>'+(n?titles[n]:'오늘의 매장')+'</h1><small>'+dateText(floorDate())+(floorDate()===day()?' · '+now():'')+'</small></div>','<div class="wrap">'+(floorDate()===day()?btn('워크인 입장','walk()','primary'):'')+(floorDate()>=day()?btn('예약 추가','edit()'):'')+'</div>')
if(!n)s+=actionsBar()+notices()+floor()
if(n===1||n===5)s+='<div class="wrap">'+btn('직원 확인 '+staffCount()+'건','staffList()')+btn('문자 초안 '+drafts().length+'건','messageList()')+'</div>'
if(n===8)s= line('<h1>포장 주문</h1>','')+ordersPage()
if(!n)s+='<div class="hero"><h2>AI 전화 매니저 가동 중</h2><p>KAT Cloud 070-5275-5951 · 오늘 통화 '+db.calls.filter(c=>c.date===day()).length+'건 · 오늘 예약 '+today.length+'건</p><div class="wrap">'+btn(icon(0)+'오늘 통화 기록','render(2)','')+btn('오늘 예약 확인','selectDate(day())','')+'</div><div class="wave">'+Array.from({length:55},(_,j)=>'<span style="height:'+Math.round(8+Math.abs(Math.cos(j*.44)*Math.sin(j*1.7))*105)+'px"></span>').join('')+'<i>'+icon(0)+'</i></div></div><div class="stats">'+[['오늘 통화',db.calls.filter(c=>c.date===day()).length+'건',0],['오늘 이용·예약',today.length+'건',1],['예약 인원',total+'명',1]].map(([t,v,p],i)=>btn('<i>'+icon([0,2,8][i])+'</i><div><small>'+t+'</small><b>'+v+'</b></div>',i?'selectDate(day())':'render(2)','box stat')).join('')+'</div><div class="cols"><div class="box">'+line('<h2>최근 통화</h2>',btn('전체 보기','render(2)','link'))+calls(4)+'</div><div class="box">'+line('<h2>오늘 이용·예약</h2>',btn('달력 보기','selectDate(day())','link'))+rows(day())+'</div></div>'
if(n===1)s+=notices()+'<div class="cols"><div class="box">'+calendar()+'</div><div class="box">'+line('<h2>'+dateText(selected)+'</h2>',btn('오늘','selectDate(day())','link'))+rows(selected,true)+'</div></div>'
if(n===2)s+=callList()
if(n===5)s+=floor()+notices()+box('<h2>'+dateText(selected)+' 이용·예약</h2>'+rows(selected,true))
if(n===6)s+=notices()+timeline()
if(n===7)s+=box('<h2>고객별 방문 이력</h2><small>같은 별명은 한 고객으로 합산합니다. 방문 횟수는 퇴점 기준입니다.</small><input placeholder="별명 검색" oninput="document.getElementById(\'customers\').innerHTML=customers(this.value)"><div id="customers">'+customers()+'</div>')
if(n===3||n===4)s+=prefs(n)
$('section').innerHTML=s+'<p class="sub">'+(serverOnline?'서버와 동기화 중 · KAT 전화로 접수된 예약과 통화 기록이 자동으로 반영됩니다. (4초마다 새로고침)':'오프라인 모드 · 서버에 연결되지 않아 예약과 기록은 이 브라우저에 저장됩니다.')+'</p>'
queueJoinBridges()
}
db.orders??=[]
let orderFilter='진행 중',callFilter='전체',pendingOrder=null
titles.push('포장 주문')
function callList(){
 const tabs=['전체','확인 필요','예약','포장','일반 문의','직원 연결','부재중']
 return '<div class="wrap">'+tabs.map(t=>btn(t+" "+db.calls.filter(c=>matchesCall(c,t)).length,"callFilter='"+t+"';render(2)",t===callFilter?'primary':'outline')).join('')+'</div>'+box(db.calls.map((c,i)=>matchesCall(c,callFilter)?callRow(c,i):'').join('')||empty('해당 통화가 없습니다.'))
}
function matchesCall(c,t){
 if(t==='전체')return true
 if(t==='확인 필요')return c.follow
 if(t==='직원 연결')return /직원/.test(c.title)
 if(t==='일반 문의')return !/포장|예약|직원|부재중/.test(c.title)
 return c.title.includes(t)
}
function actionsBar(){
 let follow=staffCount(),orders=db.orders.filter(o=>o.stage<3).length
 return '<div class="quick">'+btn(icon(0)+'통화 기록','render(2)','primary')+btn('직원 확인 '+follow+'건',"staffList()")+btn('문자 초안 '+drafts().length+'건','messageList()')+btn('포장 진행 '+orders+'건',"orderFilter='진행 중';render(8)")+'</div>'
}
const stages=['접수','조리 중','준비 완료','수령 완료','취소']
function menuItems(){
 return db.menu.replace(/(\d),(?=\d{3})/g,'$1').split(/[,\n·]/).map(x=>x.trim().replace(/\s*\d+\s*원?$/,'').trim()).filter(Boolean)
}
function parseOrder(s){
 const found=[]
 for(const item of menuItems()){
 const short=item.replace(/ 한 접시$/,'').split(' ').pop(),key=s.includes(item)?item:short
 if(!s.includes(key))continue
 const part=s.slice(s.indexOf(key)+key.length)
 const match=part.match(/^\s*(?:은|는|을|를)?\s*(\d+|하나|한|둘|두|셋|세|넷|네|다섯|여섯)/)
 const quantities={하나:1,한:1,둘:2,두:2,셋:3,세:3,넷:4,네:4,다섯:5,여섯:6}
 found.push({item,num:match?Number(quantities[match[1]]||match[1]):''})
 }
 let minsLater=s.match(/(\d+)\s*분\s*(뒤|후)/),dt=new Date(Date.now()+Number(minsLater?.[1]||30)*60000)
 let when=s.match(/(\d{1,2})\s*(?:시\s*(?:(\d+)분|반)?|:(\d\d))/)
 return {name:'',items:found.length?found:[{item:'',num:1}],date:s.includes('내일')?day(1):key(dt),time:when?pad(+when[1]+(/오후|저녁/.test(s)&&+when[1]<12?12:0))+':'+pad(when[0].includes('반')?30:when[2]||when[3]||0):pad(dt.getHours())+':'+pad(dt.getMinutes()),note:(s.match(/(?:[^,.!?\n]*(?:맵게|순한맛|매운맛|빼[주 ]|넣어|따로|수저|젓가락|알레르|소스)[^,.!?\n]*)/g)||[]).join(' · '),original:s}
}
function itemLine(item='',num=1){
 return '<div class="food"><input aria-label="메뉴명" required list="choices" maxlength="60" placeholder="메뉴명" value="'+esc(item)+'"><input aria-label="수량" type="number" required min="1" max="99" value="'+esc(num)+'"><button type="button" aria-label="품목 삭제" onclick="if(this.parentElement.parentElement.childElementCount>1)this.parentElement.remove()">×</button></div>'
}
function orderForm(o){
 pendingOrder={...parseOrder(''),...(o||{})};if(!pendingOrder.items.length)pendingOrder.items=[{item:'',num:1}]
 let v=pendingOrder
 show('포장 주문 작성','<form id="take">'+(v.original?'<p class="ok long">'+esc(v.original)+'</p>':'')+'<small>메뉴·수량·수령 시간을 확인하세요. 시간 미입력 시 기본 30분 뒤입니다.</small>'+field('name','수령인 별명',v.name)+'<datalist id="choices">'+menuItems().map(x=>'<option value="'+esc(x)+'"></option>').join('')+'</datalist><b>메뉴와 수량</b><div id="items">'+v.items.map(x=>itemLine(x.item,x.num)).join('')+'</div>'+btn('＋ 메뉴 추가',"document.querySelector('#items').insertAdjacentHTML('beforeend',itemLine())",'link')+'<div class="fields">'+field('date','수령일',v.date,'date')+field('time','수령 시각',v.time,'time')+'</div>'+field('note','특별 요청 (선택)',v.note,'area').replace('required','')+'<p id="error"></p><button class="primary">주문 내용 확인</button></form>')
 $('#take').onsubmit=e=>{
 e.preventDefault()
 const items=[...modal.querySelectorAll('.food')].map(el=>({item:el.children[0].value.trim(),num:Number(el.children[1].value)}))
 let next={...v,...formData(e.target),items}
 if(!next.name.trim()||items.some(x=>!x.item))return $('#error').textContent='별명과 메뉴명을 확인해 주세요.'
 if(stamp(next)<=Date.now()||!working(next.date,next.time))return $('#error').textContent='영업 중인 미래 수령 시간을 선택하세요.'
 pendingOrder=next;reviewOrder(next)
 }
}
function itemText(o){return o.items.map(x=>x.item+' '+x.num+'개').join(', ')}
function ticket(o){
 return '<article id="ticket"><h2>'+esc(db.shop)+' · 포장 '+(o.id?'#'+o.id:'')+'</h2><p>'+esc(o.name)+' · '+o.date+' <b>'+o.time+' 수령</b></p>'+(o.created?'<small>접수 '+o.created+'</small>':'')+'<hr>'+o.items.map(x=>line('<span>'+esc(x.item)+'</span>','<b>'+x.num+'개</b>')).join('')+'<hr><p class="long">요청 사항 · '+esc(o.note||'없음')+'</p></article>'
}
function reviewOrder(o){
 show('포장 내역 확인',ticket(o)+(o.original?'<p class="long">원래 요청 · '+esc(o.original)+'</p>':'')+'<div class="wrap">'+btn('확인 후 접수','acceptOrder()','primary')+btn('수정하기','orderForm(pendingOrder)')+'</div><small>매장 내 주문서로 저장됩니다. 고객에게 자동 전송되지는 않습니다.</small>')
}
function acceptOrder(){
 let o=pendingOrder
 if(!o||o.id)return
 if(stamp(o)<=Date.now())return orderForm(o)
 Object.assign(o,{id:db.orders.length+1,created:day()+' '+now(),stage:0})
 db.orders.unshift(o);save();pendingOrder=null
 orderFilter='진행 중';render(8);orderDetail(o.id)
}
function ordersPage(){
 let list=db.orders.filter(o=>orderFilter==='전체'||(orderFilter==='진행 중'?o.stage<3:o.stage>=3))
 if(orderFilter==='진행 중')list.sort((a,b)=>stamp(a)-stamp(b))
 return '<div class="wrap">'+['진행 중','종료','전체'].map(t=>btn(t,"orderFilter='"+t+"';render()",t===orderFilter?'primary':'outline')).join('')+'</div>'+box(line('<h2>포장 주문서</h2>',btn('＋ 주문 추가','orderForm()','primary'))+'<small>진행 중인 주문은 수령 시간순으로 표시됩니다.</small>'+ (list.map(o=>btn('<b>'+o.time+'</b><div class="grow">#'+o.id+' '+esc(o.name)+' · '+dateText(o.date)+'<small>'+esc(itemText(o))+'</small></div>'+tag(stages[o.stage],o.stage===2?'green':'gray'),'orderDetail('+o.id+')','row')).join('')||empty('등록된 주문이 없습니다.')))
}
function orderDetail(id){
 let o=db.orders.find(x=>x.id===id)
 show('포장 주문 · '+stages[o.stage],ticket(o)+'<div class="wrap">'+(o.stage<3?btn(stages[o.stage+1]+' 처리','setStage('+id+','+(o.stage+1)+')','primary')+btn('주문 취소','setStage('+id+',4)','warn'):'')+(o.stage!==4?btn('주문서 인쇄','window.print()'):'')+'</div><small>브라우저 인쇄용 · POS 자동 출력 미연결</small>')
}
function setStage(id,stage){
 if(stage===4&&!confirm('주문을 취소할까요?'))return
 db.orders.find(x=>x.id===id).stage=stage;done()
}

// ==== 로그인·계정 ====
function showLogin(msg=''){authUser=null;authStores=[];syncReady=false;if(pushTimer){clearTimeout(pushTimer);pushTimer=null}$('body').classList.remove('authed');const err=$('#loginError');if(err)err.textContent=msg||''}
function authExpired(res){if(!res||res.status!==401)return false;showLogin('로그인이 만료되었습니다. 다시 로그인해 주세요.');return true}
async function bootAuth(){try{const res=await fetch('/api/auth/me',{cache:'no-store'});if(res.status===401){showLogin();return}if(!res.ok)throw 0;const j=await res.json();enterApp(j.user,j.stores||[])}catch{showLogin('서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.')}}
async function login(e){e.preventDefault();const f=e.target,err=$('#loginError');err.textContent='';const username=(f.elements.username.value||'').trim(),password=f.elements.password.value||'';if(!username||!password){err.textContent='아이디와 비밀번호를 모두 입력해 주세요.';return}const b=f.querySelector('button[type=submit]');if(b)b.disabled=true
 try{const res=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});let j=null;try{j=await res.json()}catch{}
  if(!res.ok){err.textContent=(j&&(j.error||j.message))||'로그인하지 못했습니다.';return}
  f.elements.password.value='';enterApp(j.user,j.stores||[])
 }catch{err.textContent='서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'}
 finally{if(b)b.disabled=false}}
function enterApp(user,stores){authUser=user;authStores=Array.isArray(stores)?stores:[];authDisabled=!!(user&&user.id==='local-admin');activeStoreId=user.role==='admin'?(authStores.some(s=>s.id===activeStoreId)?activeStoreId:(authStores.some(s=>s.id==='default')?'default':(authStores[0]?.id||'default'))):(user.storeId||'default');$('body').classList.add('authed');$('#loginError').textContent='';resetClientForStore();render(page);loadServerState()}
async function logout(){try{await fetch('/api/auth/logout',{method:'POST'})}catch{}if(modal.open)modal.close();showLogin()}
function acctHtml(){if(authDisabled||!authUser)return '';const isAdmin=authUser.role==='admin',cur=authStores.find(s=>s.id===activeStoreId),label=isAdmin?'관리자':((cur?cur.name:'매장')+' · '+authUser.username)
 let h='<span class="acctChip" title="로그인 계정">'+icon(3)+'<span>'+esc(label)+'</span></span>'
 if(isAdmin&&authStores.length>1)h+='<select class="storeSwitch" aria-label="매장 전환" onchange="switchStore(this.value)">'+authStores.map(s=>'<option value="'+esc(s.id)+'"'+(s.id===activeStoreId?' selected':'')+'>'+esc(s.name)+(s.phone?' · '+esc(s.phone):'')+'</option>').join('')+'</select>'
 if(isAdmin)h+=btn('매장 관리','openStores()','outline')
 h+=btn('비밀번호 변경','openPassword()','outline')+btn('로그아웃','logout()','outline')
 return '<span class="acct">'+h+'</span>'}
async function refreshAuthStores(){try{const res=await fetch('/api/auth/me',{cache:'no-store'});if(res.ok){const j=await res.json();authStores=j.stores||[]}}catch{}}
async function switchStore(id){if(!authUser||authUser.role!=='admin'||id===activeStoreId)return;if(modal.open)modal.close();activeStoreId=id;resetClientForStore();render(page);await loadServerState();render(page)}
function openPassword(){if(!authUser)return;show('비밀번호 변경','<form onsubmit="changePassword(event)"><p class="sub">'+esc(authUser.username)+' 계정의 비밀번호를 변경합니다. 새 비밀번호는 8자 이상이어야 합니다.</p><label>현재 비밀번호<input required type="password" name="currentPassword" autocomplete="current-password" maxlength="200"></label><label>새 비밀번호<input required type="password" name="newPassword" autocomplete="new-password" minlength="8" maxlength="200"></label><label>새 비밀번호 확인<input required type="password" name="confirmPassword" autocomplete="new-password" minlength="8" maxlength="200"></label><p class="warn" id="pwMsg" role="alert"></p><div class="wrap"><button type="button" onclick="modal.close()">취소</button><button class="primary" type="submit">변경</button></div></form>')}
async function changePassword(e){e.preventDefault();const f=e.target,m=$('#pwMsg');m.textContent='';const cur=f.elements.currentPassword.value,nw=f.elements.newPassword.value,cf=f.elements.confirmPassword.value
 if(nw.length<8){m.textContent='새 비밀번호는 8자 이상이어야 합니다.';return}
 if(nw!==cf){m.textContent='새 비밀번호 확인이 일치하지 않습니다.';return}
 try{const res=await fetch('/api/auth/password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({currentPassword:cur,newPassword:nw})});if(authExpired(res))return;const j=await res.json().catch(()=>null)
  if(!res.ok){m.textContent=(j&&(j.error||j.message))||'비밀번호를 변경하지 못했습니다.';return}
  show('비밀번호 변경 완료','<p class="ok">비밀번호를 변경했습니다. 다른 기기의 로그인은 해제되었습니다.</p>'+btn('확인','modal.close()','primary'))
 }catch{m.textContent='서버에 연결할 수 없습니다.'}}
function openStores(){if(!authUser||authUser.role!=='admin')return;show('매장 관리','<p class="sub">매장 목록을 불러오는 중…</p>');loadStoresModal()}
async function loadStoresModal(msg=''){try{const res=await fetch('/api/admin/stores',{cache:'no-store'});if(authExpired(res))return;if(!res.ok)throw 0;const j=await res.json();renderStoresModal(j.stores||[],msg)}catch{show('매장 관리','<p class="warn">매장 목록을 불러오지 못했습니다.</p><div class="wrap">'+btn('다시 시도','openStores()','primary')+btn('닫기','modal.close()')+'</div>')}}
function renderStoresModal(stores,msg=''){const headOf=s=>'<div class="storeHead"><b>'+esc(s.name)+'</b>'+(s.id===activeStoreId?tag('현재 매장','green'):'')+'</div>';const rows=stores.map(s=>{const acc=(s.users||[]).map(u=>'<div class="line storeRow"><div class="grow">'+headOf(s)+'<small class="storeMeta">'+esc(s.id)+(s.phone?' · '+esc(s.phone):' · 전화번호 미등록')+'</small><small class="storeMeta">계정 '+esc(u.username)+'</small></div><button type="button" class="outline" onclick="openResetPassword(\''+esc(u.id)+'\',\''+esc(u.username)+'\')">비밀번호 초기화</button></div>').join('')||'<div class="line storeRow"><div class="grow">'+headOf(s)+'<small class="storeMeta">'+esc(s.id)+(s.phone?' · '+esc(s.phone):'')+'</small></div><small class="storeMeta">연결된 계정 없음</small></div>';return acc}).join('')
 show('매장 관리','<p class="sub">매장과 매장 계정을 관리합니다. 매장 계정은 자기 매장 화면만 보고 관리할 수 있습니다.</p>'+(msg?'<p class="ok">'+esc(msg)+'</p>':'')+'<div class="storeList">'+(rows||empty('등록된 매장이 없습니다.'))+'</div><h3>새 매장 추가</h3><form class="storeForm" onsubmit="createStore(event)"><div class="fields"><label>매장 이름<input required maxlength="60" name="storeName" placeholder="예: 소담식당 2호점"></label><label>매장 아이디<input required maxlength="30" name="username" pattern="[a-z0-9][a-z0-9._-]{2,29}" placeholder="영문 소문자·숫자 3~30자" autocapitalize="none" spellcheck="false"></label><label>초기 비밀번호<input required minlength="8" maxlength="200" name="password" placeholder="8자 이상"></label><label>전화번호 (선택)<input maxlength="20" name="phone" placeholder="예: 070-0000-0000"></label></div><p class="warn" id="storeMsg" role="alert"></p><div class="wrap">'+btn('닫기','modal.close()')+'<button class="primary" type="submit">매장 만들기</button></div></form>')}
function openResetPassword(userId,username){show('비밀번호 초기화','<form onsubmit="resetPassword(event,\''+esc(userId)+'\')"><p class="sub">'+esc(username)+' 계정의 비밀번호를 새로 설정합니다. 비워 두면 임시 비밀번호를 자동으로 만들어 보여 드립니다. 기존 로그인은 모두 해제됩니다.</p><label>새 비밀번호<input type="password" name="password" minlength="8" maxlength="200" autocomplete="new-password" placeholder="비워 두면 자동 생성"></label><p class="warn" id="resetMsg" role="alert"></p><div class="wrap"><button type="button" onclick="openStores()">취소</button><button class="primary" type="submit">초기화</button></div></form>')}
async function resetPassword(e,userId){e.preventDefault();const f=e.target,m=$('#resetMsg');m.textContent='';const pw=f.elements.password.value||''
 try{const res=await fetch('/api/admin/users/'+encodeURIComponent(userId)+'/reset-password',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(pw?{password:pw}:{})});if(authExpired(res))return;const j=await res.json().catch(()=>null)
  if(!res.ok){m.textContent=(j&&(j.error||j.message))||'비밀번호를 초기화하지 못했습니다.';return}
  const text=j.temporaryPassword?('임시 비밀번호를 만들었습니다: '+j.temporaryPassword+' — 이 화면을 닫으면 다시 볼 수 없습니다.'):'비밀번호를 초기화했습니다.'
  show('비밀번호 초기화 완료','<p class="ok">'+esc(j.username)+' · '+esc(text)+'</p><div class="wrap">'+btn('매장 관리로 돌아가기','openStores()','primary')+btn('닫기','modal.close()')+'</div>')
 }catch{m.textContent='서버에 연결할 수 없습니다.'}}
async function createStore(e){e.preventDefault();const f=e.target,m=$('#storeMsg');m.textContent='';const body={storeName:f.elements.storeName.value.trim(),username:f.elements.username.value.trim(),password:f.elements.password.value,phone:f.elements.phone.value.trim()}
 try{const res=await fetch('/api/admin/stores',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});if(authExpired(res))return;const j=await res.json().catch(()=>null)
  if(!res.ok){m.textContent=(j&&(j.error||j.message))||'매장을 만들지 못했습니다.';return}
  await refreshAuthStores();render(page);await loadStoresModal('매장 “'+j.store.name+'”과(와) 계정 '+j.user.username+'을(를) 만들었습니다.')
 }catch{m.textContent='서버에 연결할 수 없습니다.'}}

bootAuth()
if(typeof window!=='undefined'&&window.addEventListener)window.addEventListener('resize',()=>queueJoinBridges())
setInterval(pollState,4000)
setInterval(()=>{if(!modal.open&&!arranging&&!document.activeElement?.closest?.('.floorDate')&&[0,5].includes(page))render()},60000)

const joinSelection=new Set()
function openJoin(){
  joinSelection.clear()
  const positions=new Map(db.tables.map(t=>[t.pos,t]))
  const cells=Array.from({length:Math.max(0,...positions.keys())+1},(_,pos)=>{
    const t=positions.get(pos)
    if(!t)return '<div class="slot"></div>'
    return '<button type="button" class="tile" aria-pressed="false" data-join="'+t.id+'" onclick="toggleJoin('+t.id+')"><span>'+esc(t.name)+'</span><b>'+t.seats+'인석</b><small>'+esc(t.group||'단독')+'</small></button>'
  }).join('')
  show('합석 설정','<p>함께 쓸 테이블을 두 개 이상 선택하세요. 다시 누르면 선택이 해제돼요.</p><div class="floor joinGrid">'+cells+'</div><div class="joinFoot"><div id="joinInfo" aria-live="polite"></div><div class="wrap">'+btn('취소','modal.close()')+'<button type="button" class="warn" id="joinClear" onclick="clearJoin()">합석 해제</button><button class="primary" id="joinSave" onclick="applyJoin()">합석 저장</button></div></div>')
  updateJoin()
}
function toggleJoin(id){
  if(joinSelection.has(id))joinSelection.delete(id)
  else joinSelection.add(id)
  updateJoin()
}
function joinPlan(){
  const selected=db.tables.filter(t=>joinSelection.has(t.id))
  const ids=selected.map(t=>t.id)
  if(ids.length<2)return {ids,error:'테이블을 두 개 이상 선택해 주세요.'}
  const groups=new Set(selected.map(t=>t.group).filter(Boolean))
  const affected=db.tables.filter(t=>groups.has(t.group)&&!joinSelection.has(t.id))
  let group=''
  if(groups.size===1&&!affected.length)group=[...groups][0]
  if(!group){
    let n=1
    while(db.tables.some(t=>t.group==='합석 '+n))n++
    group='합석 '+n
  }
  const changes=selected.filter(t=>t.group!==group)
  if(!changes.length)return {ids,error:'이미 같은 합석 그룹입니다.'}
  const blocked=active().some(b=>b.ids.length>1&&(busy(b)||b.date>=day())&&b.ids.some(id=>joinSelection.has(id)))
  if(blocked)return {ids,error:'이용 중이거나 예약된 합석 테이블이 있어요. 기존 배정을 먼저 확인해 주세요.'}
  return {ids,group,changes,affected}
}
function joinClearPlan(){
  const selected=db.tables.filter(t=>joinSelection.has(t.id))
  const clear=selected.filter(t=>t.group)
  if(!clear.length)return {selected,clear:[],error:'선택한 테이블 중 합석 그룹이 없습니다.'}
  const blocked=active().some(b=>b.ids.length>1&&(busy(b)||b.date>=day())&&b.ids.some(id=>joinSelection.has(id)))
  if(blocked)return {selected,clear,blocked:true,error:'이용 중이거나 예약된 합석 테이블이 있어요. 기존 배정을 먼저 확인해 주세요.'}
  const groups=[...new Set(clear.map(t=>t.group))]
  const remaining=db.tables.filter(t=>!joinSelection.has(t.id)&&t.group&&groups.includes(t.group))
  return {selected,clear,remaining,groups}
}
function updateJoin(){
  for(const el of modal.querySelectorAll('[data-join]'))el.setAttribute('aria-pressed',String(joinSelection.has(Number(el.dataset.join))))
  const p=joinPlan(), c=joinClearPlan()
  let msg=p.error||'저장할 그룹 · '+p.group
  if(p.affected?.length)msg+=' · 기존 그룹에서 선택한 테이블만 빠집니다. 남는 테이블은 '+p.affected.map(t=>t.name).join(', ')+'입니다.'
  if(c.blocked)msg=c.error
  else if(c.clear.length&&p.error)msg+=' · 합석 해제로 그룹을 풀 수 있어요.'
  else if(p.ids.length&&!c.clear.length)msg+=' · 선택한 테이블 중 합석 그룹이 없습니다.'
  $('#joinInfo').innerHTML='<b>'+p.ids.length+'개 선택 · 총 '+capacity(p.ids)+'석</b><br><small>'+esc(msg)+'</small>'
  $('#joinSave').disabled=!!p.error
  $('#joinClear').disabled=!!c.error
}
function clearJoin(){
  const c=joinClearPlan()
  if(c.error)return updateJoin()
  const cleared=c.clear.map(t=>t.name+' ('+t.group+')').join(', ')
  c.clear.forEach(t=>{t.group=''})
  done()
  show('합석 해제 완료','<p class="ok">'+esc(cleared)+' · 합석 그룹을 해제했어요.</p>'+(c.remaining.length?'<p><small>같은 그룹에 남은 테이블 · '+esc(c.remaining.map(t=>t.name+' ('+t.group+')').join(', '))+' · 남은 테이블은 그룹이 유지됩니다.</small></p>':'')+btn('확인','modal.close()','primary'))
}
function applyJoin(){
  const p=joinPlan()
  if(p.error)return updateJoin()
  p.changes.forEach(t=>t.group=p.group)
  done()
  show('합석 설정 완료','<p class="ok">'+esc(p.group)+' · '+esc(names(p))+' · 총 '+capacity(p.ids)+'석</p>'+btn('확인','modal.close()','primary'))
}
