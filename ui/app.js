const $=s=>document.querySelector(s),modal=$('dialog'),esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const paths=['M4 3h4l2 5-3 2q2 5 7 7l2-3 5 2v4q0 2-4 1A19 19 0 0 1 3 7q-1-4 1-4Z','M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z','M3 6h18v15H3z M7 3v5m10-5v5M3 11h18m-13 5 3 2 5-4','M3 12a9 9 0 1 0 2-6L3 9m0-5v5h5m4-2v6l4 2','M3 10l2-7h14l2 7q-2 5-6 1-3 4-6 0-4 4-6-1M5 13v8h14v-8m-9 8v-6h4v6','M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8z M13 15h4v4h-4z','M12 3v18M3 12h18','M6 6l12 12M6 18 18 6','M4 12h3m2-5v10m4-14v18m4-14v10m3-5h1']
const icon=n=>'<svg aria-hidden="true" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[n]+'"/></svg>'
const pad=n=>String(n).padStart(2,'0'),key=d=>[d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-'),day=(n=0,d=new Date())=>key(new Date(d.getFullYear(),d.getMonth(),d.getDate()+n)),now=()=>new Date().toTimeString().slice(0,5),dateText=d=>new Date(d+'T12:00').toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'short'})
let db=JSON.parse(localStorage.getItem('callseat1')||'null')||{shop:'소담식당',open:'11:00',close:'21:00',capacity:12,menu:'들깨 칼국수 11,000원, 수육 한 접시 25,000원, 만두 8,000원',parking:'건물 지하에 2시간 무료로 주차하실 수 있습니다.',location:'소담역 2번 출구에서 도보 3분, 소담빌딩 1층입니다.',hello:'안녕하세요. {매장명} 전화 매니저입니다. 무엇을 도와드릴까요?',voice:false,auto:true,book:['김하늘','이서준','박지우','최유진','정수현'].map((name,i)=>({name,date:day(i>2?1:0),time:['12:00','17:30','19:00','12:30','18:00'][i],num:[2,4,3,2,4][i],status:'확정',src:'전화'})),calls:['예약 접수','주차 문의','메뉴 문의','영업시간 문의','예약 접수','민원 문의'].map((title,i)=>({title,date:day(),time:['10:40','10:24','10:12','09:55','09:36','09:15'][i],summary:['김하늘 · 오늘 12시 2명 예약','지하 주차장과 무료 이용 시간 안내','칼국수 가격 안내','영업시간 안내','이서준 · 오늘 17시 30분 4명 예약','직원 상담 요청'][i],follow:i===5}))}
let serverRev=0,serverOnline=false,applyingRemote=false,pushTimer=null,pushing=false,pushAgain=false
function saveLocal(){try{localStorage.setItem('callseat1',JSON.stringify(db))}catch{alert('이 브라우저에는 저장할 수 없습니다.')}}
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
 const have=new Set(db.calls.map(c=>c.id));const missing=(s.calls||[]).filter(c=>!have.has(c.id));if(missing.length){db.calls=missing.concat(db.calls).sort((a,b)=>Number(b.ts||0)-Number(a.ts||0));changed=true}
 for(const so of (s.orders||[])){if(!db.orders.some(o=>o.id===so.id)){db.orders.push(so);changed=true}}
 if(changed)saveLocal()
 return changed}
async function pushState(){if(pushing){pushAgain=true;return}pushing=true
 try{ensureLocalIds();const res=await fetch('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:db,baseRevision:serverRev})})
  if(!res.ok)throw 0;const j=await res.json();serverRev=j.revision;if(!serverOnline){serverOnline=true;render(page)}if(j.state)adoptServerAdditions(j.state)}
 catch{saveLocal();if(serverOnline){serverOnline=false;render(page)}}
 finally{pushing=false;if(pushAgain){pushAgain=false;schedulePush()}}}
function replaceWithServerState(s){if(!s||typeof s!=='object')return;applyingRemote=true;s.orders??=[];s.book??=[];s.calls??=[];if(!s.tables)s.tables=db.tables;db=s;ensureLocalIds();saveLocal();applyingRemote=false}
function serverBusyUI(){return modal.open||arranging||pushTimer||pushing||/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||'')}
async function loadServerState(){try{const res=await fetch('/api/state',{cache:'no-store'});if(!res.ok)throw 0;const j=await res.json()
 const was=serverOnline;serverOnline=true;serverRev=Number(j.revision||0)
 if(!j.state||!j.state.meta?.initializedByClient){ensureLocalIds();const put=await fetch('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({state:db,baseRevision:0})});if(put.ok){const pj=await put.json();serverRev=pj.revision;if(pj.state)replaceWithServerState(pj.state)}}
 else replaceWithServerState(j.state)
 if(!was)render(page)
 }catch{serverOnline=false;render(page)}}
async function pollState(){if(!serverOnline){loadServerState();return}if(serverBusyUI())return
 try{const res=await fetch('/api/state',{cache:'no-store'});if(!res.ok)throw 0;const j=await res.json();if(j.revision>serverRev){serverRev=j.revision;replaceWithServerState(j.state);render(page)}}
 catch{if(serverOnline){serverOnline=false;render(page)}}}
let page=0,selected=day(),session=null
const titles=['대시보드','예약 관리','통화 기록','매장 정보','응대 설정','매장 배치도','시간별 현황','고객 관리'],btn=(t,f,c='outline')=>`<button type="button" class="${c}" onclick="${f}">${t}</button>`,tag=(t,c='')=>`<span class="tag ${c}">${t}</span>`,empty=t=>'<div class="empty">'+t+'</div>',line=(a,b)=>'<div class="line">'+a+b+'</div>'
$('strong').innerHTML='<i>'+icon(0)+'</i>링테이블'
function books(d,all=false){return db.book.map((v,i)=>({...v,i})).filter(b=>b.date===d&&(all||!['취소','노쇼'].includes(b.status))).sort((a,b)=>a.time.localeCompare(b.time))}
function calls(limit){return db.calls.slice(0,limit).map(callRow).join('')||empty('아직 통화 기록이 없습니다.')}
function callRow(c,i){return btn('<i class="avatar">'+icon(0)+'</i><div class="grow">'+esc(c.title)+'<small>'+esc(c.summary)+'</small></div>'+(c.follow?tag('확인 필요'):'')+'<time>'+(c.date===day()?'':c.date.slice(5)+' ')+c.time+'</time>','historyView('+i+')','row')}
function show(t,s){modal.innerHTML=line('<h2>'+t+'</h2>','<button aria-label="닫기" onclick="modal.close()">'+icon(7)+'</button>')+s;if(!modal.open)modal.showModal()}
function historyView(i){let c=db.calls[i],bi=bookingIndex(c);show(esc(c.title),'<small>'+c.date+' · '+c.time+(c.katCallId?' · KAT 통화'+(c.duration?' · '+Math.round(c.duration)+'초':''):'')+'</small><p class="long">'+esc(c.summary)+'</p>'+(c.logs?.length?'<div class="chat">'+bubbles(c.logs)+'</div>':'<small>예시 통화 요약</small>')+(c.localRecording?'<audio controls style="width:100%" src="'+esc(c.localRecording)+'"></audio>':c.recordings?.ai?.url?'<small>녹음 링크(1시간 만료): <a href="'+esc(c.recordings.ai.url)+'" target="_blank" rel="noreferrer">열기</a></small>':'')+(c.orderId?btn('주문서 보기','orderDetail('+c.orderId+')'):'')+(c.review&&bi>=0?btn('예약 요청 확인','edit('+bi+')','primary'):btn(c.follow?'확인 완료':'확인 필요로 표시','flag('+i+')')))}
function flag(i){db.calls[i].follow=!db.calls[i].follow;save();modal.close();render(page)}
function field(k,l,v,type='text',attr=''){return '<label>'+l+(type==='area'?'<textarea required maxlength="500" rows="3" name="'+k+'">'+esc(v)+'</textarea>':'<input required maxlength="60" type="'+type+'" name="'+k+'" value="'+esc(v)+'" '+attr+'>')+'</label>'}
function selectDate(d){selected=d;render(1)}
function calendar(){let d=new Date(selected+'T12:00'),m=d.getMonth(),y=d.getFullYear();return line(btn('이전','selectDate(\''+key(new Date(y,m-1,1))+'\')'),'<b>'+y+'년 '+(m+1)+'월</b>',btn('다음','selectDate(\''+key(new Date(y,m+1,1))+'\')'))+'<div class="cal">'+[...'일월화수목금토'].map(x=>'<small>'+x+'</small>').join('')+'<div></div>'.repeat(new Date(y,m,1).getDay())+Array.from({length:new Date(y,m+1,0).getDate()},(_,i)=>{let k=key(new Date(y,m,i+1)),a=books(k).length;return btn((i+1)+'<small>'+(a?a+'건':'&nbsp;')+'</small>',"selectDate('"+k+"')",k===selected?'primary':'')}).join('')+'</div>'}
const mins=s=>Number(s.slice(0,2))*60+Number(s.slice(3)),clock=m=>pad(Math.floor(m/60))+':'+pad(m%60)
const bubbles=l=>l.map(([me,s])=>'<div class="bubble '+(me?'mine':'')+'">'+esc(s)+'</div>').join('')
function start(){session={logs:[],follow:false,title:'일반 문의'};reply(db.hello.replaceAll('{매장명}',db.shop))}
function reply(s){session.logs.push([0,s]);callView();if((db.voice||session.spoken)&&window.speechSynthesis){speechSynthesis.cancel();let u=new SpeechSynthesisUtterance(s);u.lang='ko-KR';speechSynthesis.speak(u)}}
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
Object.assign(db,{duration:90,rest:'',pause:'',until:'',last:db.close,holidays:'',period:60,interval:30,party:8,extra:'유아 의자는 직원에게 확인해 주세요.',mode:'모든 전화',from:'12:00',to:'14:00',delay:15,enabled:true})
db.book.forEach(b=>{b.ids=[];b.duration=90});db.book.forEach((b,i)=>{if(live(b))b.ids=optionsFor(b,i)[0]||[]})
save()}
let arranging=false,moving=null
const formData=f=>Object.fromEntries(new FormData(f)),pick=(k,l,items,v)=>'<label>'+l+'<select name="'+k+'">'+items.map(([id,text])=>'<option value="'+esc(id)+'" '+(String(id)===String(v)?'selected':'')+'>'+esc(text)+'</option>').join('')+'</select></label>',box=s=>'<div class="box">'+s+'</div>',pill=(t,c)=>tag(esc(t),c),fmt=b=>dateText(b.date)+' '+b.time+' · '+b.num+'명',warn=s=>'<div class="alert">'+s+'</div>'
function working(d,t,len=1){return !db.rest.includes('일월화수목금토'[new Date(d+'T12:00').getDay()])&&!db.holidays.includes(d)&&t>=db.open&&mins(t)+len<=mins(db.close)&&!(db.pause&&t<db.until&&mins(t)+len>mins(db.pause))}
function valid(b){return stamp(b)>Date.now()&&b.date<=day(+db.period)&&working(b.date,b.time,+b.duration)&&b.time<=db.last}
function late(b){return b.status==='확정'&&stamp(b)<=Date.now()}
function upcoming(b){return b.status==='확정'&&stamp(b)>Date.now()&&stamp(b)-Date.now()<Number(db.duration)*60000}
function requiresStaff(b){return !db.auto||Number(b.num)>=Number(db.party)||!!b.note?.trim()}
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
 db.calls.filter(c=>((bid&&c.bookingId===bid)||bookingIndex(c)===i)&&c.review).forEach(c=>{c.review=false;c.follow=false})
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
function tile(t){
if(!arranging&&page===5){
 const list=floorEntries(t.id),today=selected===day(),cur=today&&occupying(t.id)
 const risk=list.some(b=>issue(b)), soon=today&&list.some(upcoming), overdue=list.some(late)
 const status=cur?(finish(cur)<=Date.now()?'퇴점 확인':cur.num+'명 이용 중'):overdue?'도착 확인 필요':soon?'예약 임박':today?'빈 테이블':list.length?'':'예약 없음'
 const slots=list.filter(b=>live(b)||!today).map(b=>'<small>'+b.time+' · '+Number(b.num)+'명'+(b.ids.length>1?' 합석':'')+(b.status==='확정'?'':' '+esc(b.status))+'</small>').join('')
 return btn('<span>'+esc(t.name)+' · '+t.seats+'인</span>'+(status?'<b>'+status+'</b>':'')+(risk?'<b>좌석 확인</b>':'')+(cur?'<small>'+clock(end(cur)%1440)+' 퇴점 예정</small>':'')+slots,'tableClick('+t.id+')','tile dated '+(risk?'danger':cur?'used':overdue||soon?'soon':list.length?'reserved':''))
}

let cur=occupying(t.id),overdue=active().find(b=>late(b)&&b.date===day()&&b.ids.includes(t.id)),next=active().filter(b=>!busy(b)&&stamp(b)>Date.now()&&b.ids.includes(t.id)&&b.date===day()).sort((a,b)=>stamp(a)-stamp(b))[0],risk=next&&issue(next)
let label=arranging?(moving===t.id?'이동할 곳 선택':'편집'):cur?(finish(cur)<=Date.now()?'퇴점 확인':cur.num+'명 이용 중'):overdue?'도착 확인 필요':next&&upcoming(next)?'예약 임박':'빈 테이블'
return '<button class="tile '+(risk?'danger':cur?'used':label==='예약 임박'?'soon':'')+'" onclick="tableClick('+t.id+')"><span>'+esc(t.name)+' · '+t.seats+'인</span><b>'+label+'</b><small>'+esc(arranging?t.group||'단독':overdue?overdue.time+' · '+overdue.num+'명':risk|| (next?next.time+(next.status==='대기'?' 승인 대기':' 예약'):cur?clock(end(cur))+' 퇴점 예정':'예약 없음'))+'</small></button>'}
function floor(){
let count=Math.max(6,Math.ceil((1+Math.max(-1,...db.tables.map(t=>t.pos)))/3)*3)+(arranging?3:0)
return box(line('<h2>매장 배치도</h2>','<div class="joinActions">'+btn('합석 설정','openJoin()','outline')+btn(arranging?'편집 완료':'배치 편집','arranging=!arranging;moving=null;render(5)','link')+'</div>')+(arranging?'':dateBar())+'<small>'+db.tables.length+'개 테이블 · 총 '+capacity(db.tables.map(t=>t.id))+'석 · '+floorCount()+'</small><p class="sub">기본 이용 '+db.duration+'분 · 예약 '+db.duration+'분 전부터 임박 표시 · 이용 중인 자리는 퇴점 처리 후 비워집니다.</p>'+(arranging?'<p>'+(moving?'옮길 칸을 눌러 주세요. 기존 테이블과 위치를 바꿀 수도 있어요.':'빈칸에서 추가하고 테이블을 눌러 변경하세요.')+'</p>':'')+'<div class="floor">'+Array.from({length:count},(_,i)=>{let t=db.tables.find(t=>t.pos===i);return t?tile(t):arranging?btn(moving?'이동':'+ 추가','spot('+i+')','slot'):'<div class="slot"></div>'}).join('')+'</div><small>입구 방향 ↓ · 같은 합석 그룹은 함께 배정할 수 있습니다.</small>')}
function spot(pos){if(moving){let a=db.tables.find(t=>t.id===moving),b=db.tables.find(t=>t.pos===pos);if(b)b.pos=a.pos;a.pos=pos;moving=null;save();render(5)}else tableForm({pos,name:(db.tables.length+1)+'번',seats:4,group:''})}
function tableClick(id){let t=db.tables.find(t=>t.id===id)
if(arranging)return moving?spot(t.pos):tableForm(t)
if(page===5){
 const cur=selected===day()&&occupying(id)
 let list=floorEntries(id)
 if(cur&&!list.some(b=>b.i===cur.i))list.unshift(cur)
 const current=selected!==day()?'':cur?btn('퇴점 처리','checkout('+cur.i+')','primary')+btn('이용 시간 변경','edit('+cur.i+')'):btn('워크인 입장','walk('+id+')','primary')
 return show(esc(t.name)+' · '+t.seats+'인석','<b>'+dateText(selected)+'</b><div class="wrap">'+current+(selected>=day()?btn('예약 추가','edit(-1,false,{ids:['+id+']})'):'')+'</div>'+(list.map(row).join('')||empty('이날 등록된 예약이 없습니다.')))
}
let b=occupying(id);show(esc(t.name)+' · '+t.seats+'인석','<div class="wrap">'+(b?btn('퇴점 처리','checkout('+b.i+')','primary')+btn('이용 시간 변경','edit('+b.i+')'):btn('워크인 입장','walk('+id+')','primary')+btn('예약 추가','edit(-1,false,{ids:['+id+']})'))+'</div>'+active().filter(x=>x.ids.includes(id)&&(busy(x)||x.date>=day())).sort((a,b)=>stamp(a)-stamp(b)).map(x=>'<small>'+dateText(x.date)+'</small>'+row(x)).join(''))}
function tableForm(t){
show('테이블 설정','<form id="tableForm">'+field('name','이름',t.name)+field('seats','좌석 수',t.seats,'number','min="1" max="100"')+field('group','합석 그룹 · 동일한 이름끼리 합석 가능',t.group).replace('required','')+'<p id="error"></p><button class="primary">저장</button></form>'+(t.id?'<div class="wrap">'+btn('위치 이동','move('+t.id+')')+btn('삭제','removeTable('+t.id+')','warn')+'</div>':''))
$('#tableForm').onsubmit=e=>{e.preventDefault();let v=formData(e.target);v.seats=Number(v.seats);v.name=v.name.trim();v.group=v.group.trim()
if(!v.name||db.tables.some(x=>x.id!==t.id&&x.name===v.name))return $('#error').textContent='다른 이름을 입력해 주세요.'
if(t.id&&active().some(x=>x.ids.includes(t.id)&&(busy(x)||x.date>=day())&&(capacity(x.ids)-t.seats+v.seats<x.num||x.ids.length>1&&v.group!==t.group)))return $('#error').textContent='사용 중이거나 예약된 좌석을 먼저 변경해 주세요.'
if(!t.id){t.id=Date.now();db.tables.push(t)}Object.assign(t,v);done()}}
function move(id){moving=id;modal.close();render(5)}
function removeTable(id){if(active().some(b=>b.ids.includes(id)&&(busy(b)||b.date>=day())))return $('#error').textContent='이용 중인 손님이나 예정된 예약이 있습니다.'
if(confirm('테이블을 삭제할까요?')){db.tables=db.tables.filter(t=>t.id!==id);done()}}
function done(){save();modal.close();render()}
function checkout(i){if(confirm('퇴점으로 처리하고 자리를 비울까요?')){let b=db.book[i];b.status='퇴점';b.left=new Date().toISOString();done()}}
function walk(id){edit(-1,false,{src:'워크인',name:'현장 손님',date:day(),time:now(),ids:id?[id]:[]})}
function alternatives(b,i){let slots=[]
for(let m=mins(db.open);m<mins(db.close);m+=Number(db.interval)){let v={...b,time:clock(m)};if(valid(v)&&optionsFor(v,i).length)slots.push(m)}
return slots.sort((a,c)=>Math.abs(a-mins(b.time))-Math.abs(c-mins(b.time))).slice(0,3).map(clock)}
function sms(b){return '['+db.shop+'] '+b.name+'님, '+b.date+' '+b.time+' '+b.num+'명 예약'+(b.status==='대기'?' 요청을 접수했습니다. 매장 확인 후 확정됩니다.':b.status==='취소'?'이 취소되었습니다.':'이 확정되었습니다.')+' '+db.location}
function edit(i=-1,phone=false,preset={}){
if(phone&&session?.note)preset={...preset,note:session.note};let old=db.book[i],b=old||{name:'',date:!phone&&[1,5].includes(page)?selected:day(1),time:'18:00',duration:db.duration,num:2,ids:[],src:phone?'전화':'수기',...preset}
let seated=busy(b),queue=b.status==='현장 대기',walkin=queue||!old&&b.src==='워크인'
if(queue)b={...b,date:day(),time:now()}
let past=b.status==='노쇼'||b.status==='퇴점'||b.status==='취소'
let summary=old?'<small>'+esc(b.src+' · '+b.status+' · '+names(b))+'</small>':''
if(old&&late(b))summary+=arrivalBox(b,i)
if(old&&b.status==='대기')summary+=warn('<b>직원 승인 대기</b><p class="long">'+esc(exceptionSummary(b))+'</p><small>요청과 좌석을 확인한 뒤 예약을 확정하세요.</small>')
if(old&&b.message&&b.status==='확정'&&!late(b))summary+=btn('확정 문자 보기','messageView('+i+')','link')
if(past)return show('이용 기록',summary+'<p>'+esc(fmt(b)+' · '+b.name+' '+(b.note||''))+'</p>')
let actions=seated?btn('퇴점 처리','checkout('+i+')'):!phone&&(page!==5||selected===day())?btn('현장 대기 등록','storeBook("wait")'):''
if(old&&!seated)actions+=btn('취소 처리','cancelBooking('+i+')','warn')
if(old&&!seated&&!queue&&(page!==5||selected===day()))actions=btn('지금 입장','storeBook("in")','primary')+actions
show(seated?'이용 중인 손님':walkin?'워크인 입장':phone?'전화 예약 요청':old?'예약 상세':'예약 추가',summary+'<form id="booking">'+field('name','고객 별명',b.name,'text','placeholder="예시 손님"')+field('phone','연락처 (선택)',phoneText(b.phone||''),'tel','placeholder="010-0000-0000"').replace('required','')+(seated||walkin?'<p>입장 '+b.date+' '+b.time+'</p>':'<div class="fields">'+field('date','방문일',b.date,'date')+field('time','시간',b.time,'time')+'</div>')+'<div class="fields">'+field('num','인원',b.num,'number','min="1" max="500"')+field('duration','이용 시간(분)',b.duration,'number','min="1" max="1440"')+'</div><label>테이블<select name="tables"><option value="">자동 배정</option></select></label>'+field('note','특별 요청',b.note||'').replace('required','')+'<div id="check"></div><button class="primary">'+(walkin?'지금 입장':phone?'예약 요청':b.status==='대기'?'예약 확정':'저장')+'</button></form><div class="wrap">'+actions+(phone?btn('통화로 돌아가기','callView()'):'')+'</div>'+(old&&!seated&&!queue?'<details><summary>문자 미리보기 · 발송 안 됨</summary><p>'+esc(sms(b))+'</p></details>':''))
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
if(enter&&old&&!queue)v.original={date:b.date,time:b.time};v.status=enter||seated?'이용 중':phone&&requiresStaff(v)?'대기':'확정'
}
delete v.tables
if(phone)return reviewReservation(v)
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
return '<td>'+(matches.length?matches.map(b=>btn(esc(b.name)+' '+b.num+'명','edit('+b.i+')',matches.length>1?'red':busy(b)?'green':'hold')).join(''):working(selected,slot.time)?btn('＋',"edit(-1,false,{ids:["+t.id+"],date:selected,time:'"+slot.time+"'})",'link'):'휴식')+'</td>'}).join('')+'</tr>').join('')+'</table></div>')}
function customers(q=''){let names=[...new Set(db.book.map(b=>b.name))].filter(n=>n.includes(q))
return names.map(n=>{let list=arr(db.book).filter(b=>b.name===n).sort((a,b)=>stamp(b)-stamp(a));return '<details><summary>'+esc(n)+' · 방문 '+list.filter(b=>b.status==='퇴점').length+'회 · 기록 '+list.length+'건</summary>'+list.map(b=>'<small>'+b.date+'</small>'+row(b)).join('')+'</details>'}).join('')||empty('고객 기록이 없습니다.')}
function prefs(n){
let opt=(k,l,type='text',req=true,attr='')=>{let f=field(k,l,db[k],type,attr);return req?f:f.replace('required','')}
let number=(k,l,max)=>opt(k,l,'number',true,'min="1" max="'+max+'"')
return box('<form onsubmit="settings(event)">'+(n===3?opt('shop','매장명')+'<div class="fields">'+opt('open','영업 시작','time')+opt('close','영업 종료','time')+opt('pause','휴식 시작','time',false)+opt('until','휴식 종료','time',false)+opt('last','마지막 주문','time')+opt('rest','휴무 요일 (예: 월화)','text',false)+'</div>'+opt('holidays','임시휴무 (YYYY-MM-DD, 쉼표 구분)','area',false)+'<div class="fields">'+number('duration','기본 이용 시간(분)',600)+number('period','예약 가능 기간(일)',365)+pick('interval','현황판·추천 간격(분)',[15,30,60].map(x=>[x,x+'분']),db.interval)+number('party','직원 확인 인원 기준',500)+'</div>'+opt('menu','메뉴와 가격','area')+opt('parking','주차 안내','area')+opt('location','위치 안내','area')+opt('extra','반려동물 · 콜키지 · 유아 의자 · 포장 · 배달 안내','area'):opt('hello','첫 인사 · {매장명} 자동 치환','area')+pick('enabled','자동 응대',[[1,'켜기'],[0,'끄기']],+db.enabled)+pick('mode','가상 전화 응대 방식',['모든 전화','부재중 전화','혼잡 시간','영업시간 외'].map(x=>[x,x]),db.mode)+'<div class="fields">'+opt('from','혼잡 시작','time')+opt('to','혼잡 종료','time')+'</div>'+number('delay','부재중 전환 시간(초)',120)+pick('auto','예약 처리',[[1,'좌석 확인 후 자동 확정 · 단체는 직원 확인'],[0,'직원 확인 후 확정']],+db.auto)+pick('voice','응답 읽기',[[0,'텍스트만'],[1,'브라우저 음성으로 읽기']],+db.voice)+'<p id="model"></p>')+'<p id="error"></p><button class="primary">변경사항 저장</button> <output></output></form>')}
function settings(e){e.preventDefault();let v=formData(e.target)
if(page===3){
if(v.open>=v.close||v.last<v.open||v.last>v.close||((v.pause||v.until)&&!(v.pause>=v.open&&v.until<=v.close&&v.pause<v.until))||/[^일월화수목금토 ,]/.test(v.rest)||v.holidays.split(',').some(x=>x.trim()&&!/^\d{4}-\d\d-\d\d$/.test(x.trim())))return $('#error').textContent='영업시간, 휴식 시간, 마지막 주문 또는 휴무 형식을 확인하세요.'
}else{if(v.from>=v.to)return $('#error').textContent='혼잡 시간대를 확인해 주세요.';for(let k of ['auto','voice','enabled'])v[k]=v[k]==='1'}
Object.assign(db,v);save();render();$('output').textContent='저장했습니다.'}
function render(n=page){
page=n
$('nav').innerHTML=[0,5,1,6,8,2,7,3,4].map(j=>btn(icon([1,2,3,4,5,1,3,8,2][j])+titles[j],'arranging=false;moving=null;render('+j+')',j===n?'on':'')).join('')
$('header').innerHTML='<b>'+icon(4)+esc(db.shop)+'</b>'+(serverOnline?tag('KAT 연동 · 실시간 동기화','green'):tag('로컬 모드'))
let today=books(day()).filter(live),total=today.reduce((a,b)=>a+Number(b.num),0)
let s=line('<div><h1>'+(n?titles[n]:'오늘의 매장')+'</h1><small>'+dateText(floorDate())+(floorDate()===day()?' · '+now():'')+'</small></div>','<div class="wrap">'+(floorDate()===day()?btn('워크인 입장','walk()','primary'):'')+(floorDate()>=day()?btn('예약 추가','edit()'):'')+'</div>')
if(!n)s+=actionsBar()+notices()+floor()
if(n===1||n===5)s+='<div class="wrap">'+btn('직원 확인 '+staffCount()+'건','staffList()')+btn('문자 초안 '+drafts().length+'건','messageList()')+'</div>'
if(n===8)s= line('<h1>포장 주문</h1>',btn('가상 전화 걸기','start()','primary'))+ordersPage()
if(!n)s+='<div class="hero"><h2>전화 응대 체험하기</h2><p>손님처럼 질문하고 직접 예약해 보세요.</p>'+btn(icon(0)+'전화 체험 시작','start()','')+'<div class="wave">'+Array.from({length:55},(_,j)=>'<span style="height:'+Math.round(8+Math.abs(Math.cos(j*.44)*Math.sin(j*1.7))*105)+'px"></span>').join('')+'<i>'+icon(0)+'</i></div></div><div class="stats">'+[['오늘 통화',db.calls.filter(c=>c.date===day()).length+'건',0],['오늘 이용·예약',today.length+'건',1],['예약 인원',total+'명',1]].map(([t,v,p],i)=>btn('<i>'+icon([0,2,8][i])+'</i><div><small>'+t+'</small><b>'+v+'</b></div>',i?'selectDate(day())':'render(2)','box stat')).join('')+'</div><div class="cols"><div class="box">'+line('<h2>최근 통화</h2>',btn('전체 보기','render(2)','link'))+calls(4)+'</div><div class="box">'+line('<h2>오늘 이용·예약</h2>',btn('달력 보기','selectDate(day())','link'))+rows(day())+'</div></div>'
if(n===1)s+=notices()+'<div class="cols"><div class="box">'+calendar()+'</div><div class="box">'+line('<h2>'+dateText(selected)+'</h2>',btn('오늘','selectDate(day())','link'))+rows(selected,true)+'</div></div>'
if(n===2)s+=callList()+box('<h2>발신자 분류 체험</h2><small>발신자 유형을 가정한 시뮬레이션입니다.</small><div class="wrap">'+['VIP','거래처','광고'].map(t=>btn(t+" 전화","routeDemo('"+t+"')")).join('')+'</div>')
if(n===5)s+=floor()+notices()+box('<h2>'+dateText(selected)+' 이용·예약</h2>'+rows(selected,true))
if(n===6)s+=notices()+timeline()
if(n===7)s+=box('<h2>고객별 방문 이력</h2><small>같은 별명은 한 고객으로 합산합니다. 방문 횟수는 퇴점 기준입니다.</small><input placeholder="별명 검색" oninput="document.getElementById(\'customers\').innerHTML=customers(this.value)"><div id="customers">'+customers()+'</div>')
if(n===3||n===4)s+=prefs(n)
$('section').innerHTML=s+'<p class="sub">'+(serverOnline?'서버와 동기화 중 · KAT 전화로 접수된 예약과 통화 기록이 자동으로 반영됩니다. (4초마다 새로고침)':'내부 시연용 · 서버에 연결되지 않아 예약과 기록은 이 브라우저에 저장됩니다.')+'</p>'
if(n===4)$('#model').textContent=model?'대화 모델 연결 설정됨':'규칙 기반 응대 · 서버의 음성 대화용 API 키 미설정'
}
let model=false,rec=null
fetch('/voice-status').then(r=>r.json()).then(v=>{model=v.enabled}).catch(()=>{})
function start(){
let on=db.enabled&&(db.mode==='모든 전화'||db.mode==='영업시간 외'&&!working(day(),now())||db.mode==='혼잡 시간'&&now()>=db.from&&now()<db.to)
if(!on)return show('수신 상황 체험','<p>'+(db.enabled&&db.mode==='부재중 전화'?db.delay+'초 동안 직원이 받지 않으면 자동 응대로 넘어갑니다.':'현재는 직원이 직접 전화를 받는 설정입니다.')+'</p>'+btn(db.enabled&&db.mode==='부재중 전화'?'부재중 상황 체험':'시험 통화 시작','begin()','primary'))
begin()}
function begin(){session={logs:[],follow:false,title:'일반 문의'};reply(db.hello.replaceAll('{매장명}',db.shop))}
function mic(){
let SR=window.SpeechRecognition||window.webkitSpeechRecognition
if(!SR)return $('#micMsg').textContent='이 브라우저는 음성 인식을 지원하지 않습니다. 글자로 입력해 주세요.'
if(rec){rec.stop();return}
window.speechSynthesis?.cancel()
let r=rec=new SR();r.lang='ko-KR';let call=session
$('#micMsg').textContent='듣고 있습니다. 한 문장씩 말해 주세요.'
r.onresult=e=>{if(call===session&&$('#send')){session.spoken=true;ask(e.results[0][0].transcript)}}
r.onerror=()=>{if($('#micMsg'))$('#micMsg').textContent='음성 인식이 어렵습니다. 권한을 확인하거나 글자로 입력하세요.'}
r.onend=()=>{if(rec===r)rec=null}
try{r.start()}catch{rec=null;$('#micMsg').textContent='마이크를 시작할 수 없습니다.'}}
function callView(){
show('가상 통화 · '+esc(db.shop),'<small>'+(model?'대화 모델 연결 · 입력문과 매장 정보를 OpenAI로 전송':'규칙 기반 체험')+' · 예시 정보만 입력하세요.</small><div class="chat">'+bubbles(session.logs)+'</div><div class="wrap">'+['영업시간','주차','메뉴','위치','직원 연결'].map(t=>btn(t,"ask('"+t+"')")).join('')+(session.flow||session.orderId||session.booked?'':btn('포장 주문',"ask('포장 주문할게요')"))+(session.flow||session.booked||session.orderId?'':btn('예약하기',"ask('예약하고 싶어요')",'primary')) +(session.flow&&session.step==='confirm'?btn('네, 맞아요',"ask('네, 맞아요')",'primary')+btn('수정할게요',"ask('수정할게요')"):'')+(session.flow&&!session.booked?btn('직접 입력',session.flow==='reserve'?'edit(-1,true,session.preset)':'orderForm()','link'):'')+'</div><form class="line" id="send"><input style="margin:0;flex:1" aria-label="질문" placeholder="편하게 말씀해 주세요" required maxlength="250"><button class="primary">전송</button></form><small id="micMsg">말하기를 누르면 브라우저 음성 서비스로 음성이 전송될 수 있습니다.</small><div class="wrap">'+btn('말하기','mic()')+btn('통화 종료','modal.close()','warn')+'</div>')
$('.chat').scrollTop=$('.chat').scrollHeight
if(!session.spoken&&session.logs.length>1)$('#send input').focus({preventScroll:true});$('#send').onsubmit=e=>{e.preventDefault();ask($('#send input').value.trim())}}
function spokenNumber(s){
 const values={한:1,혼자:1,하나:1,두:2,둘:2,세:3,셋:3,네:4,넷:4,다섯:5,여섯:6,일곱:7,여덟:8,아홉:9,열:10,열한:11,열두:12}
 return s.replace(/열한|열두|다섯|여섯|일곱|여덟|아홉|하나|둘|셋|넷|한|두|세|네|열/g,(w,i)=>/^\s*(시|명|분|사람|개|인분)/.test(s.slice(i+w.length))?values[w]:w)
}
function whenSpoken(s,step){
 const r={},dt=s.match(/(?:(\d+)월\s*)?(\d+)일(?!요일)/),wd=s.match(/([일월화수목금토])요일/)
 if(/오늘|내일|모레|모래|글피/.test(s))r.date=day(/모레|모래/.test(s)?2:s.includes('글피')?3:s.includes('내일')?1:0)
 else if(dt){
 let d=new Date(),m=dt[1]?+dt[1]-1:d.getMonth(),n=+dt[2]
 let date=new Date(d.getFullYear(),m,n)
 if(key(date)<day())date=dt[1]?new Date(d.getFullYear()+1,m,n):new Date(d.getFullYear(),m+1,n)
 if(m<0||m>11||date.getDate()!==n)r.badDate=true
 else r.date=key(date)
 }else if(wd){
 let start=(new Date().getDay()+6)%7,target='월화수목금토일'.indexOf(wd[1])
 r.date=day(/다음\s*주/.test(s)?target-start+7:(target-start+7)%7)
 }
 let tm=s.match(/(\d{1,2})\s*(?:시\s*(?:(\d+)\s*분(?!이세요)|반)?|:(\d{2}))/)
 if(!tm&&step==='time')tm=s.match(/^(\d{1,2})(?:요)?$/)
 if(tm){
 let h=+tm[1],m=tm[0].includes('반')?30:Number(tm[2]||tm[3]||0)
 if(h>23||m>59)r.badTime=true
 else{
 if(/오전|새벽/.test(s)&&h===12)h=0
 else if(h<12&&(/오후|저녁|밤|점심/.test(s)||(!/오전|새벽|아침/.test(s)&&h*60<mins(db.open)&&h+12<=23)))h+=12
 r.time=pad(h)+':'+pad(m)
 }
 }else if(/정오/.test(s))r.time='12:00'
 return r
}
function sayTime(t){const h=+t.slice(0,2),m=+t.slice(3);return (h>=12?'오후 ':'오전 ')+(h%12||12)+'시'+(m?' '+m+'분':'')}
function infoAnswer(s){
 const a=[]
 if(/주차/.test(s))a.push(db.parking)
 if(/영업|몇\s*시까지|휴무|라스트\s*오더|문\s*열/.test(s))a.push(hours())
 if(/메뉴|가격|얼마|뭐가 있|뭐 있어/.test(s))a.push(db.menu)
 if(/위치|주소|어디|가는 길/.test(s))a.push(db.location)
 if(/반려|콜키지|유아|배달/.test(s))a.push(/유아.*의자|아기.*의자/.test(s)?'유아 의자 요청은 직원에게 전달할게요.':db.extra)
 return a.join(' ')
}
function reservationParts(text,raw,p,last){
 const s=text.replace(/(\d+시)\s+([1-9])분(이요|입니다|이에요|으로|이세요)/g,'$1 $2명$3').replace(/한\s*시간/g,'1시간').replace(/반\s*시간/g,'30분').replace(/한\s*사람/g,'1명')
 const earlier=/앞당|당겨|당기|일찍|빨리/
 const shift=s.match(/(?:(\d+)\s*시간\s*(?:반)?)?\s*(\d+)\s*분\s*(?:만|정도|쯤|더)?\s*(?:늦|미뤄|미루|뒤로|뒤에|후로|앞당|당겨|당기|일찍|빨리)|(\d+)\s*시간\s*(반)?\s*(?:만|정도|쯤|더)?\s*(?:늦|미뤄|미루|뒤로|뒤에|후로|앞당|당겨|당기|일찍|빨리)/)
 const clean=shift?s.replace(shift[0],' '):s
 const times=[...clean.matchAll(/(?:오전|오후|저녁|밤|아침|점심|새벽)?\s*\d{1,2}\s*(?:시(?!간)\s*(?:\d{1,2}\s*분|반)?|:\d{2})/g)]
 let masked=clean
 for(const t of times)masked=masked.replace(t[0],' ')
 const people=[...masked.matchAll(/(\d+)\s*(?:명|인(?!분)|사람|분(?!\s*(?:뒤|후|에|늦|당|일찍|미루|미뤄)))/g)]
 const w=whenSpoken(masked,last==='time'&&!people.length?'time':'')
 if(times.length){
 const t=times.at(-1)[0]
 const prev=times.slice(0,-1).map(m=>m[0]).join(' ').match(/오전|오후|저녁|밤|아침|점심|새벽/g)?.at(-1)
 const meridian=/오전|오후|저녁|밤|아침|점심|새벽/.test(t)?'':prev||''
 Object.assign(w,whenSpoken(meridian+t,'time'))
 }
 if(shift){
 const delta=60*Number(shift[1]||shift[3]||0)+Number(shift[2]||0)+(shift[4]?30:0)
 const base=w.time||p.time
 if(!base)return {ask:'time'}
 const m=mins(base)+(earlier.test(shift[0])?-delta:delta)
 if(m<0||m>=1440)return {ask:'time'}
 w.time=clock(m)
 }else if(!times.length&&p.time&&/^(?:아니요?[, ]*)?(?:반으로|30분으로|반에)/.test(s)){
 w.time=p.time.slice(0,3)+'30';people.length=0
 }
 if(people.length){
 const count=Number(people.at(-1)[1])
 const sum=/어른|성인|아이|어린이/.test(s)&&!/말고|아니|에서|대신|변경/.test(s)
 const tail=masked.slice(people.at(-1).index+people.at(-1)[0].length)
 const add=/^\s*(?:이|만|을)?\s*(더|추가|늘|플러스)/.test(tail)
 const sub=/^\s*(?:이|만|을)?\s*(빼|줄|빠|덜|적게|취소)/.test(tail)
 w.num=people.length===1&&p.num&&(add||sub)?Number(p.num)+(sub?-count:count):sum?people.reduce((a,m)=>a+Number(m[1]),0):count
 if(w.num<1)return {ask:'num'}
 }else if(/혼자/.test(s))w.num=1
 else if(last==='num'&&/^\d+요?$/.test(s))w.num=parseInt(s)
 else if(last==='num'&&/^(둘|셋|넷)(이요|이야|입니다|요)?$/.test(s))w.num={둘:2,셋:3,넷:4}[s[0]]
 if(!w.time&&!w.num&&!w.date&&!w.badTime&&!w.badDate){
 if(/인원|몇 명/.test(s)&&/바꾸|바꿔|수정|변경|다시/.test(s))return {ask:'num'}
 if(/시간|시각/.test(s)&&/바꾸|바꿔|수정|변경|다시|늦|앞당/.test(s))return {ask:'time'}
 }
 return w
}

function talk(raw){
 const c=session
 if(c.orderId)return false
 const s=spokenNumber(raw.trim().replace(/(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*분/g,'$1명').replace(/삼십\s*분/g,'30분').replace(/[?!.~]+$/g,''))
 if(c.booked&&!c.flow){
 if(!/(바꿔|바꾸|변경|수정|말고|늦춰|당겨|미뤄|아니|추가|\d+\s*(명|시|인|분)|\d+:\d\d)/.test(s)||/취소|영업|주차|메뉴|직원|사장님|주문|포장/.test(s))return false
 const saved=db.book[c.savedIndex]
 if(!saved||!['확정','대기'].includes(saved.status))return false
 c.flow='reserve';c.preset={...saved};c.step='change'
 }
 const info=infoAnswer(raw)
 const pickup=/포장|픽업|주문/.test(raw)&&!/마지막 주문|포장\s*(가능|되)|주문\s*가능/.test(raw)
 if(!c.flow){
 if(/취소|변경|직원|사장님|불만|환불|상담/.test(raw))return false
 if(pickup)c.flow='order'
 else if(/단체|예약|자리|방문|테이블|\d+\s*(명|인)/.test(s))c.flow='reserve'
 else return false
 }
 const order=c.flow==='order',p=c.preset??={},last=c.step
 c.title=order?'포장 문의':'예약 문의'
 let acknowledgment='';const tell=(step,msg)=>{c.step=step;reply([info,acknowledgment,msg].filter(Boolean).join('\n'));return true}
 if(/사장님|직원|상담|항의|환불|불만/.test(s)){c.follow=true;c.title='직원 확인 요청';c.flow=null;return tell('',c.booked?'기존 예약은 유지하고 직원 확인 요청을 남길게요.':'직원이 확인할 수 있도록 남길게요. 아직 접수된 내용은 없습니다.')}
 if(/그만|안\s*할|취소|됐어요|처음부터|원래대로/.test(s)&&!/\d+\s*명\s*취소/.test(s)){
 c.flow=null;c.preset={};c.draft=null;c.note=''
 if(c.booked)return tell('','변경을 중단했습니다. 기존 예약은 그대로 유지됩니다.');return tell('','진행 중인 요청을 중단했어요. 새로 접수된 건 없습니다. 더 도와드릴까요?')}
 const yes=last==='confirm'&&/^(?:네|넵|예|응|맞아|맞아요|맞습니다|그래|그래요|좋아|좋아요|오케이|진행해줘|진행해주세요|그렇게해주세요|예약해주세요|확정해주세요|접수해주세요|부탁드립니다|부탁해요|해주세요|해줘|예약해줘|그렇게해줘|확정|접수|네맞아요|네맞습니다|네그렇게해주세요|네예약해주세요|네해주세요|네부탁드립니다|네좋아요|네진행해주세요|네접수해주세요|네부탁해요|응맞아|네해줘)$/.test(s.replace(/[ ,，.]/g,''))&&!raw.includes('?')
 const w=order?whenSpoken(s,last):reservationParts(s,raw,p,last)
 if(!order&&/^(인원|시간|예약)\s*(변경|수정)/.test(s)&&!w.num&&!w.time&&!w.date&&s.startsWith('예약'))return tell('change','어떤 부분을 변경해 드릴까요?')
 if(w.ask==='time')return tell('time','몇 시로 변경해 드릴까요?')
 if(w.ask==='num')return tell('num','총 몇 명으로 변경해 드릴까요?')
 if((last==='confirm'||last==='change')&&!yes&&!info&&!w.time&&!w.date&&!w.num&&!w.badTime&&!w.badDate&&/^(아니|아뇨|수정|바꿀|바꾸|변경|예약 변경)/.test(s)&&!/이름은|성함은/.test(s))return tell('change','어떤 부분을 바꿔 드릴까요?')
 const before={...p}
 if(w.badDate){delete p.date;return tell('date','날짜를 다시 확인해 주시겠어요? 몇 월 며칠로 할까요?')}
 if(w.badTime){delete p.time;return tell('time','시간을 다시 말씀해 주시겠어요?')}
 if((last==='change'||last==='confirm')&&/^(인원|인원수|날짜|시간|이름|성함)(이요|요)?$/.test(s)){
 if(/인원/.test(s))return tell('num','몇 분으로 변경할까요?')
 if(/날짜/.test(s))return tell('date','어느 날로 바꿔 드릴까요?')
 if(/시간/.test(s))return tell('time','몇 시로 변경할까요?')
 return tell('name','어떤 성함으로 바꿔 드릴까요?')
 }
 if(w.date)p.date=w.date
 if(w.time)p.time=w.time
 const explicit=raw.match(/(?:이름|성함|예약자|별명|수령인)(?:은|는|이|을|를)?\s*([가-힣a-zA-Z]{2,14})/)
 const nameText=explicit?.[1]||(!w.num&&!info&&!w.time&&!w.date&&(last==='name'||last==='change'||/이름으로|으로\s*예약/.test(raw))?raw.replace(/^(저는|네[, ]+)\s*/,''):'')
 const name=nameText.replace(/(?:입니다|이요|예요|이에요|라고요|이름으로.*|으로.*|로\s*(?:해|부탁|예약|할).*|요)[.!~ ]*$/,'').trim()
 if(/^[가-힣a-zA-Z]{2,12}$/.test(name)&&!/(예약|주세요|아니|변경|취소|맞아요|인원|시간|인분|의자|주문|창가|빼고|추가|부탁|없어요|그냥|그대로)/.test(name)&&!yes)p.name=name
 const special=/단체|창가|의자|알레르|조용한|룸|맵게|수저|따로|소스/.test(raw)||(order&&/빼주|빼 주/.test(raw))
 if(special){p.note=[p.note,raw].filter(Boolean).join(' / ');c.note=p.note;c.follow=true}
 if(order){
 const o=c.draft??={items:[],original:'',note:''}
 const parsed=parseOrder(s),items=parsed.items.filter(x=>x.item)
 if(items.length&&!info){
 for(const x of items){const old=o.items.find(t=>t.item===x.item);if(old)old.num=x.num;else o.items.push(x)}
 o.original=raw
 }else if(!info&&o.items.length){
 let item=o.items.find(x=>!x.num)||o.items.at(-1),qty=s.match(/(\d+)\s*(?:개|인분)/)
 if(qty)item.num=Number(qty[1])
 }
 if(/(\d+)\s*분\s*(뒤|후)/.test(s)){p.date=parsed.date;p.time=parsed.time}
 Object.assign(o,p)
 if(!o.items.length)return tell('items','네, 어떤 메뉴를 몇 개 준비해 드릴까요? '+db.menu)
 let missing=o.items.find(x=>!x.num||x.num>99)
 if(missing)return tell('quantity',missing.item+' 몇 개로 할까요?')
 if(!p.time)return tell('time','언제 찾으러 오실까요?')
 o.date=p.date||day()
 if(stamp(o)<=Date.now()||!working(o.date,o.time)){delete p.time;return tell('time','그때는 수령이 어려워요. '+hours()+' 다른 시간은 어떠세요?')}
 if(!p.name)return tell('name','찾으러 오실 분 성함을 알려주시겠어요?')
 if(yes&&!special&&!items.length&&!w.time&&!w.date&&!explicit){pendingOrder=o;c.flow=null;acceptOrder();return true}
 return tell('confirm',p.name+'님, '+itemText(o)+', '+dateText(o.date)+' '+sayTime(o.time)+'에 찾으시는 거죠? '+(o.note?'요청은 “'+o.note+'”로 적었어요. ':'')+'이대로 접수할까요?')
 }
 if(w.num)p.num=w.num
 const changed=[]
 if(w.time&&before.time&&w.time!==before.time)changed.push(sayTime(w.time))
 if(w.num&&before.num&&Number(before.num)!==w.num)changed.push(w.num+'명')
 if(changed.length&&!p.name)acknowledgment='네, '+changed.join(', ')+'으로 다시 확인할게요.'
 if(!p.date)return tell('date','네, 언제 방문하실 예정이세요?')
 if(p.date<day()||p.date>day(+db.period)){delete p.date;return tell('date','오늘부터 '+db.period+'일 이내로 예약할 수 있어요. 다른 날짜는 어떠세요?')}
 if(!p.time)return tell('time',dateText(p.date)+'에 몇 시쯤 오실까요?')
 if(!p.num)return tell('num',dateText(p.date)+' '+sayTime(p.time)+'에 몇 분이 오시나요?')
 const v={...p,duration:+db.duration,src:'전화',note:p.note||''}
 if(p.num>Math.max(0,...db.tables.map(t=>t.group?db.tables.filter(x=>x.group===t.group).reduce((a,x)=>a+x.seats,0):t.seats))){
 c.follow=true;c.summary=fmt(v)+' · 단체 좌석 확인 필요';return tell('num','이 인원은 자동으로 배정할 수 없어 직원에게 좌석 확인 요청을 남겼어요. 아직 예약은 확정되지 않았습니다.')}
 const skip=c.savedIndex??-1;const choices=valid(v)?optionsFor(v,skip):[]
 if(!choices.length){
 let slots=alternatives(v,skip);delete p.time;acknowledgment=c.booked?'기존 예약은 유지됩니다.':''
 if(!slots.length){delete p.date;return tell('date','그날은 가능한 시간이 없어요. 다른 날로 알아봐 드릴까요?')}
 return tell('time','그 시간에는 자리가 어렵습니다. '+slots.map(sayTime).join(', ')+' 중 언제가 좋으세요?')}
 if(!p.name)return tell('name',(last==='name'?'':requiresStaff(v)?'직원이 확인한 뒤 확정하는 요청입니다. ':'네, '+p.num+'명 자리 있어요. ')+'예약자 성함을 알려주시겠어요?')
 if(yes&&!special&&!explicit&&!w.date&&!w.time&&!w.num){
 if(active().some(x=>x.i!==skip&&!x.ids.length&&stamp(x)<finish(v)&&stamp(v)<finish(x))){c.follow=true;c.flow=null;return tell('','좌석 배정을 직원이 확인해야 해요. 아직 예약이 확정되지 않았습니다.')}
 v.ids=choices[0];v.status=requiresStaff(v)?'대기':'확정';draftMessage(v,db.book[skip]);if(v.status==='대기')c.follow=true
 const updating=c.booked;if(updating)db.book[skip]=v;else c.savedIndex=db.book.push(v)-1;selected=v.date;save();c.booked=true;c.flow=null;c.summary=fmt(v)+' · '+v.name+' · '+v.status+(v.note?' · '+v.note:'')
 return tell('',v.status==='확정'?v.name+'님, '+dateText(v.date)+' '+sayTime(v.time)+'에 '+v.num+'명으로 '+(updating?'예약을 변경했습니다.':'예약해 드렸습니다. 감사합니다.'):'예약 요청을 접수했습니다. 직원 확인 후 확정됩니다.')}
 return tell('confirm',p.name+'님, '+dateText(p.date)+' '+sayTime(p.time)+', '+p.num+'명으로 '+(requiresStaff(v)?'직원에게 확인을 요청할까요?':c.booked?'예약을 변경해 드릴까요?':'예약해 드릴까요?')+(p.note?' 요청 사항은 “'+p.note+'”로 적었어요.':''))
}

async function ask(s){
if(!s)return
let call=session
session.logs.push([1,s]);let a=[]
if(talk(s))return
if(/불만|항의|환불|컴플레인/.test(s)){session.follow=true;session.title='직원 확인 요청';return reply('직원이 확인할 수 있도록 내용을 남기겠습니다.')}

if(/유아|콜키지|반려|포장|배달/.test(s))a.push(db.extra)
if(/단체|의자|창가|알레르|요청|룸/.test(s)){session.note=s;session.follow=true;a.push('특별 요청은 직원 확인이 필요합니다.')}
for(let [r,t,v] of [[/주차/,'주차',db.parking],[/영업|몇\s*시|여는|마감|휴무|쉬는|문\s*열/,'영업시간',hours()],[/메뉴|얼마|가격|칼국수|수육|만두/,'메뉴',db.menu],[/위치|주소|어디|오시는|가는 길/,'위치',db.location]])if(r.test(s)){session.title=t+' 문의';a.push(v)}
if(/취소|변경|직원|상담|사장님/.test(s)){session.follow=true;session.title='직원 확인 요청';a.push('점주가 확인할 수 있도록 기록하겠습니다. 실제 연결이나 예약 변경은 이루어지지 않습니다.')}
if(session.booked&&session.note)session.follow=true
if(model&&!session.booked&&!/예약|자리|취소|변경|직원|상담/.test(s)){
try{let r=await fetch('/answer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:s,store:[db.shop,hours(),db.menu,db.location,db.parking,db.extra]})});let v=await r.json();if(session!==call||!$('#send'))return;if(v.answer)a=[v.answer];if(v.error)a.push('대화 모델 연결이 어려워 기본 안내로 응대합니다.')}catch{}}
if(!a.length){if(/안녕|감사|고마워/.test(s))a.push('감사합니다. 영업시간이나 주차, 메뉴, 예약에 대해 물어보세요.');else{session.follow=true;session.title='추가 확인 요청';a.push('등록된 정보로 답하기 어려운 문의입니다. 점주가 확인하도록 남기겠습니다.')}}
reply(a.join('\n'))}
modal.onclose=()=>{if(session){rec?.abort();rec=null;window.speechSynthesis?.cancel();const bi=session.savedIndex;db.calls.unshift({id:localId('call_'),date:day(),time:now(),ts:Date.now(),logs:session.logs,booking:bi,bookingId:bi>=0?db.book[bi]?.id:undefined,review:bi>=0&&db.book[bi]?.status==='대기',orderId:session.orderId,title:session.orderId?'포장 접수':session.booked?'예약 접수':session.title,summary:session.summary||session.logs.filter(x=>x[0]).map(x=>x[1]).join(' · ')||'인사 후 종료',follow:session.follow,source:'시뮬레이션'});session=null;save();render()}}
function hours(){return db.open+' ~ '+db.close+' · 마지막 주문 '+db.last+(db.pause?' · 휴식 '+db.pause+' ~ '+db.until:'')+(db.rest?' · 휴무 '+db.rest:'')+(db.holidays?' · 임시휴무 '+db.holidays:'')}
db.orders??=[]
let orderFilter='진행 중',callFilter='전체',pendingOrder=null
titles.push('포장 주문')
function callList(){
 const tabs=['전체','확인 필요','예약','포장','일반 문의','직원 연결','광고']
 return '<div class="wrap">'+tabs.map(t=>btn(t+" "+db.calls.filter(c=>matchesCall(c,t)).length,"callFilter='"+t+"';render(2)",t===callFilter?'primary':'outline')).join('')+'</div>'+box(db.calls.map((c,i)=>matchesCall(c,callFilter)?callRow(c,i):'').join('')||empty('해당 통화가 없습니다.'))
}
function matchesCall(c,t){
 if(t==='전체')return true
 if(t==='확인 필요')return c.follow
 if(t==='직원 연결')return /직원|VIP|거래처/.test(c.title)
 if(t==='일반 문의')return !/포장|예약|직원|VIP|거래처|광고/.test(c.title)
 return c.title.includes(t)
}
function actionsBar(){
 let follow=staffCount(),orders=db.orders.filter(o=>o.stage<3).length
 return '<div class="quick">'+btn(icon(0)+'가상 전화 걸기','start()','primary')+btn('직원 확인 '+follow+'건',"staffList()")+btn('문자 초안 '+drafts().length+'건','messageList()')+btn('포장 진행 '+orders+'건',"orderFilter='진행 중';render(8)")+'</div>'
}
function readBack(s){
 if((db.voice||session?.spoken)&&window.speechSynthesis){
 speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(s);u.lang='ko-KR';speechSynthesis.speak(u)}
}
function reviewReservation(v){
 const phrase=v.name+'님, '+fmt(v)+' 예약 요청이 맞으신가요?'+(v.note?' 요청 사항은 '+v.note+'입니다.':'')
 session.logs.push([0,phrase]);readBack(phrase)
 show('예약 내용 확인','<p class="ok long">'+esc(phrase)+'</p><p>'+esc(names(v))+' · '+v.duration+'분</p><small>'+(requiresStaff(v)?'직원 확인 후 확정됩니다.':'최종 확인할 때 좌석을 다시 확인합니다.')+'</small><div class="wrap">'+btn('네, 맞아요','confirmReservation()','primary')+btn('수정하기','edit(-1,true,session.preset)')+btn('통화로 돌아가기','callView()')+'</div>')
 session.preset={...v};session.note=v.note
 window.confirmReservation=()=>{
 if(!session||session.booked)return
 if(!valid(v)||clashes(v).length||capacity(v.ids)<v.num){reply('좌석 상황이 바뀌었습니다. 다시 예약 시간을 확인해 주세요.');return}
 session.logs.push([1,'네, 맞아요.']);session.flow=null;session.booked=true;session.summary=fmt(v)+' · '+v.name+' · '+v.status+(v.note?' · '+v.note:'')
 draftMessage(v);if(v.status==='대기')session.follow=true;session.savedIndex=db.book.push(v)-1;selected=v.date;save();reply(sms(v))
 }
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
 pendingOrder={...parseOrder(''),...(o||session?.draft||{})};if(!pendingOrder.items.length)pendingOrder.items=[{item:'',num:1}]
 let v=pendingOrder
 show('포장 주문 작성','<form id="take">'+(v.original?'<p class="ok long">'+esc(v.original)+'</p>':'')+'<small>메뉴·수량·수령 시간을 확인하세요. 시간 미입력 시 기본 30분 뒤입니다.</small>'+field('name','수령인 별명',v.name)+'<datalist id="choices">'+menuItems().map(x=>'<option value="'+esc(x)+'"></option>').join('')+'</datalist><b>메뉴와 수량</b><div id="items">'+v.items.map(x=>itemLine(x.item,x.num)).join('')+'</div>'+btn('＋ 메뉴 추가',"document.querySelector('#items').insertAdjacentHTML('beforeend',itemLine())",'link')+'<div class="fields">'+field('date','수령일',v.date,'date')+field('time','수령 시각',v.time,'time')+'</div>'+field('note','특별 요청 (선택)',v.note,'area').replace('required','')+'<p id="error"></p><button class="primary">주문 내용 확인</button>'+(session?btn('통화로 돌아가기','callView()','link'):'')+'</form>')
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
 const phrase=o.name+'님, '+dateText(o.date)+' '+o.time+' 수령, '+itemText(o)+(o.note?', '+o.note:'')+' 맞으신가요?'
 if(session){session.logs.push([0,phrase]);session.draft=o;readBack(phrase)}
 show('포장 내역 확인',ticket(o)+(o.original?'<p class="long">원래 요청 · '+esc(o.original)+'</p>':'')+'<div class="wrap">'+btn('확인 후 접수','acceptOrder()','primary')+btn('수정하기','orderForm(pendingOrder)')+'</div><small>시연용 주문서로 저장됩니다. 실제 주문은 전송되지 않습니다.</small>')
}
function acceptOrder(){
 let o=pendingOrder
 if(!o||o.id)return
 if(stamp(o)<=Date.now())return orderForm(o)
 Object.assign(o,{id:db.orders.length+1,created:day()+' '+now(),stage:0})
 db.orders.unshift(o);save();pendingOrder=null
 if(session){if(/알레르/.test(o.original+' '+o.note))session.follow=true;session.logs.push([1,'네, 맞아요.']);session.flow=null;session.orderId=o.id;session.summary='포장 #'+o.id+' · '+o.time+' · '+itemText(o)+(o.note?' · '+o.note:'');reply('포장 주문을 접수했습니다. '+o.time+'에 찾아 주세요.');return}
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
function routeDemo(type){
 const ad=type==='광고'
 db.calls.unshift({date:day(),time:now(),title:type+(ad?' 차단 체험':' 직원 연결 요청'),summary:ad?'광고 번호로 가정해 자동 응대 제외':'우선 연결 대상 · 직원 확인 필요',follow:!ad})
 save();render();show('가상 전화 분류',ad?'광고 전화로 분류해 응대를 건너뛰었습니다.':'자동 응대를 건너뛰고 직원 확인 목록에 추가했습니다. 실제 통화 연결은 되지 않습니다.')
}

render()
loadServerState()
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
  show('합석 설정','<p>함께 쓸 테이블을 두 개 이상 선택하세요. 다시 누르면 선택이 해제돼요.</p><div class="floor joinGrid">'+cells+'</div><div class="joinFoot"><div id="joinInfo" aria-live="polite"></div><div class="wrap">'+btn('취소','modal.close()')+'<button class="primary" id="joinSave" onclick="applyJoin()">합석 저장</button></div></div>')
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
function updateJoin(){
  for(const el of modal.querySelectorAll('[data-join]'))el.setAttribute('aria-pressed',String(joinSelection.has(Number(el.dataset.join))))
  const p=joinPlan()
  let msg=p.error||'저장할 그룹 · '+p.group
  if(p.affected?.length)msg+=' · 기존 그룹에서 선택한 테이블만 빠집니다. 남는 테이블은 '+p.affected.map(t=>t.name).join(', ')+'입니다.'
  $('#joinInfo').innerHTML='<b>'+p.ids.length+'개 선택 · 총 '+capacity(p.ids)+'석</b><br><small>'+esc(msg)+'</small>'
  $('#joinSave').disabled=!!p.error
}
function applyJoin(){
  const p=joinPlan()
  if(p.error)return updateJoin()
  p.changes.forEach(t=>t.group=p.group)
  done()
  show('합석 설정 완료','<p class="ok">'+esc(p.group)+' · '+esc(names(p))+' · 총 '+capacity(p.ids)+'석</p>'+btn('확인','modal.close()','primary'))
}
