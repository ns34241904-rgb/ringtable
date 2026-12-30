// 프론트엔드(ui/app.js) 동기화 로직 검증: 실제 서버를 띄우고 app.js를 최소 DOM 스텁 위에서 실행한다.
// 실행: node test/ui-sync.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0, failed = 0
const failures = []
function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`) }
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())
const tomorrow = (() => { const [y, m, d] = today.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10) })()

async function startServer(port, dataDir) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, KAT_WEBHOOK_SECRET: '', KAT_TOOL_TOKEN: '', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, KAT_RECORDINGS_DOWNLOAD: 'false', AUTH_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stdout.on('data', d => { log += d })
  child.stderr.on('data', d => { log += d })
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return child } catch {}
    await sleep(100)
  }
  child.kill('SIGKILL')
  throw new Error('server start failed: ' + log)
}
async function stopServer(child) {
  if (!child || child.killed) return
  child.kill('SIGTERM')
  await new Promise(res => { const t = setTimeout(() => { try { child.kill('SIGKILL') } catch {}; res() }, 3000); child.once('exit', () => { clearTimeout(t); res() }) })
}

function makeElement(name) {
  const el = {
    _name: name, innerHTML: '', textContent: '', value: '', open: false, style: {}, dataset: {}, children: [],
    elements: { tables: { value: '', add() {} }, time: { value: '' }, num: { value: '' }, date: { value: '' }, duration: { value: '' } },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false } },
    addEventListener() {}, removeEventListener() {}, appendChild() {}, insertAdjacentHTML() {}, setAttribute() {}, getAttribute() { return null },
    querySelector() { return makeElement('child') }, querySelectorAll() { return [] }, focus() {}, select() {}, closest() { return null },
    reportValidity() { return true }, showModal() { this.open = true }, close() { this.open = false },
    scrollTop: 0, scrollHeight: 0, disabled: false,
  }
  return new Proxy(el, {
    get(t, p) { if (p in t) return t[p]; return undefined },
    set(t, p, v) { t[p] = v; return true },
  })
}

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-ui-'))
const port = 19300 + Math.floor(Math.random() * 500)
const base = `http://127.0.0.1:${port}`
const child = await startServer(port, tmpDir)

try {
  const appCode = await fs.readFile(path.join(ROOT, 'ui/app.js'), 'utf8')
  const els = new Map()
  const getEl = sel => { if (!els.has(sel)) els.set(sel, makeElement(sel)); return els.get(sel) }
  const storage = new Map()
  const intervals = []
  const fetchLog = []
  const sandbox = {
    console,
    fetch: async (url, opts) => {
      const target = url.startsWith('http') ? url : base + url
      const res = await fetch(target, opts)
      try { fetchLog.push({ url: new URL(target).pathname, method: (opts && opts.method) || 'GET', status: res.status }) } catch {}
      return res
    },
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    document: {
      querySelector: sel => getEl(sel),
      querySelectorAll: () => [],
      getElementById: id => getEl('#' + id),
      activeElement: null,
      addEventListener() {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    alert: () => {}, confirm: () => true,
    setTimeout, clearTimeout, setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
    clearInterval() {},
    Date, Math, JSON, Map, Set, Promise, Number, String, Array, Object, Boolean, RegExp, Error, parseInt, parseFloat, isNaN,
    encodeURIComponent, decodeURIComponent,
  }
  sandbox.window = sandbox
  sandbox.globalThis = sandbox
  const ctx = vm.createContext(sandbox)
  vm.runInContext(appCode, ctx, { filename: 'ui/app.js' })

  console.log('\n[UI-1] 첫 로드: 서버 연결 + 기본 상태 동기화')
  for (let i = 0; i < 40 && !getEl('header').innerHTML.includes('KAT 연동'); i++) await sleep(100)
  check('헤더에 KAT 연동 표시', getEl('header').innerHTML.includes('KAT 연동'), getEl('header').innerHTML)
  check('서버 상태로 db 채움(소담식당)', vm.runInContext('db.shop', ctx) === '소담식당')
  const srv0 = await (await fetch(base + '/api/state')).json()
  check('첫 브라우저 저장으로 서버 상태 초기화(초기화 표시)', srv0.state.meta?.initializedByClient === true && srv0.state.book.length === 0 && srv0.state.calls.length === 0)
  check('로컬 저장소(callseat1)에도 저장', storage.has('callseat1') && JSON.parse(storage.get('callseat1')).shop === '소담식당')
  check('하단 안내가 서버 동기화 문구', getEl('section').innerHTML.includes('서버와 동기화 중'))
  check('홈 배너: AI 전화 매니저 현황(070-5275-5951) + 통화·예약 바로가기', getEl('section').innerHTML.includes('AI 전화 매니저 가동 중') && getEl('section').innerHTML.includes('070-5275-5951') && getEl('section').innerHTML.includes('오늘 통화 기록') && getEl('section').innerHTML.includes('오늘 예약 확인') && !getEl('section').innerHTML.includes('전화 체험'))
  check('대시보드에 샘플 예약·통화 없음', vm.runInContext('db.book.length === 0 && db.calls.length === 0', ctx))
  vm.runInContext('render(4)', ctx)
  const aiSettings = getEl('section').innerHTML
  check('AI 응대 설정: 가상 전용 항목 제거 + KAT 콘솔 안내·예약 처리 설정만 유지', !aiSettings.includes('가상 전화 응대 방식') && !aiSettings.includes('혼잡 시작') && !aiSettings.includes('부재중 전환 시간') && !aiSettings.includes('응답 읽기') && aiSettings.includes('KAT Cloud 콘솔') && aiSettings.includes('예약 처리') && aiSettings.includes('070-5275-5951'))
  vm.runInContext('render(8)', ctx)
  check('포장 주문 화면에 가상 전화 걸기 버튼 없음', !getEl('section').innerHTML.includes('가상 전화 걸기') && !getEl('section').innerHTML.includes('start()'))
  vm.runInContext('render(2)', ctx)
  check('통화 기록 화면에 발신자 분류 체험 없음', !getEl('section').innerHTML.includes('발신자 분류 체험') && !getEl('section').innerHTML.includes('routeDemo'))
  vm.runInContext('render(0)', ctx)
  await sleep(500) // 초기 save() 디바운스 푸시가 끝날 때까지

  console.log('\n[UI-2] KAT 예약 도구로 들어온 예약이 폴링 후 화면에 반영')
  const created = await (await fetch(base + '/api/kat/create-reservation', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zerocall-Call-Id': 'ch-ui-1' },
    body: JSON.stringify({ name: 'UI반영손님', phone: '010-8888-9999', date: tomorrow, time: '14:00', num: 2 }),
  })).json()
  check('서버에 KAT 예약 생성', created.status === '확정', JSON.stringify(created))
  await vm.runInContext('pollState()', ctx)
  await sleep(100)
  check('db.book 에 KAT 예약 추가', vm.runInContext('db.book.some(b=>b.name==="UI반영손님")', ctx))
  vm.runInContext(`selectDate('${tomorrow}')`, ctx)
  check('예약 관리 화면에 예약 이름 표시', getEl('section').innerHTML.includes('UI반영손님'))
  check('pollState 가 revision 동기화', vm.runInContext('serverRev', ctx) >= 3, String(vm.runInContext('serverRev', ctx)))

  console.log('\n[UI-3] KAT 웹훅 통화 기록이 폴링 후 화면·상세에 반영')
  const webhook = await (await fetch(base + '/api/kat/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      eventId: 'evt-ui-1', eventType: 'CALL_COMPLETED', timestamp: new Date().toISOString(),
      data: {
        callHistoryId: 'ch-ui-1', fromNumber: '010-8888-9999', toNumber: '07052755951', isInbound: true,
        status: 'ANSWERED', tag: 'AI', duration: 72, summary: '오늘 오후 2시 2명 예약 접수',
        sttAI: [{ role: 'agent', text: '안녕하세요. 소담식당 AI 상담원입니다.', timestamp: 0.4 }],
        sttDirect: [{ role: 'customer', text: '오늘 오후 2시에 두 명 예약할게요.', timestamp: 1.5 }],
        startedAt: new Date(Date.now() - 80e3).toISOString(), completedAt: new Date().toISOString(),
      },
    }),
  })).json()
  check('웹훅 수신 200', webhook.ok === true)
  await vm.runInContext('pollState()', ctx)
  await sleep(100)
  check('db.calls[0] 이 KAT 통화 기록', vm.runInContext('db.calls[0]?.katCallId', ctx) === 'ch-ui-1')
  check('통화 상세(historyView)에 요약·대화 로그·KAT 표시', (() => {
    vm.runInContext('historyView(0)', ctx)
    const html = getEl('dialog').innerHTML
    return html.includes('오늘 오후 2시 2명 예약 접수') && html.includes('KAT 통화') && html.includes('bubble')
  })())
  check('같은 예약과 통화가 bookingId 로 연결', vm.runInContext('db.calls[0]?.bookingId', ctx) === created.reservationId, String(vm.runInContext('db.calls[0]?.bookingId', ctx)))
  vm.runInContext('modal.close()', ctx) // 상세 모달 닫기
  await sleep(50)

  console.log('\n[UI-4] 브라우저 쪽 저장(save) → 서버 반영')
  vm.runInContext(`db.orders.push({id:9901,name:'포장손님',items:[{item:'만두',num:1}],date:day(),time:'15:00',stage:0,note:''}); save()`, ctx)
  await sleep(700)
  const s1 = await (await fetch(base + '/api/state')).json()
  check('save() 후 서버에 주문 저장', s1.state.orders.some(o => o.id === 9901))

  console.log('\n[UI-5] 동시 변경 병합: KAT이 먼저 바꾼 뒤 브라우저가 오래된 revision 으로 저장해도 유실 없음')
  const katBefore = await (await fetch(base + '/api/kat/create-reservation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '병합확인손님', phone: '010-1212-3434', date: tomorrow, time: '11:30', num: 2 }),
  })).json()
  // 폴링 없이 곧바로 로컬 저장 (baseRevision 이 서버보다 낡음)
  vm.runInContext(`db.orders.push({id:9902,name:'포장손님2',items:[{item:'수육',num:1}],date:day(),time:'16:00',stage:0,note:''}); save()`, ctx)
  await sleep(800)
  const s2 = await (await fetch(base + '/api/state')).json()
  check('KAT이 만든 예약이 서버에 남아 있음', s2.state.book.some(b => b.id === katBefore.reservationId))
  check('브라우저가 저장한 새 주문도 서버에 반영', s2.state.orders.some(o => o.id === 9902))
  check('응답 병합으로 KAT 예약이클라이언트 db에도 추가됨', vm.runInContext('db.book.some(b=>b.name==="병합확인손님")', ctx))

  console.log('\n[UI-5b] 웹이 읽은 뒤 KAT 전화 예약·통화가 들어와도 웹 설정 수정이 둘 다 보존(409 → 3-way 병합 → 재저장)')
  {
    await vm.runInContext('pollState()', ctx)
    await sleep(100)
    const sBefore = await (await fetch(base + '/api/state')).json()
    const revRead = sBefore.revision
    check('웹이 기준 revision을 읽음', vm.runInContext('serverRev', ctx) === revRead, `${vm.runInContext('serverRev', ctx)} vs ${revRead}`)
    // 그 사이 KAT 전화 예약 + 통화 웹훅이 서버에 들어옴 (웹은 아직 폴링 전)
    const phoneRes = await (await fetch(base + '/api/kat/create-reservation', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Zerocall-Call-Id': 'ch-race-ui' },
      body: JSON.stringify({ name: '동시전화손님', phone: '010-2323-4545', date: tomorrow, time: '16:30', num: 2 }),
    })).json()
    const hookRes = await (await fetch(base + '/api/kat/webhook', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        eventId: 'evt-race-ui', eventType: 'CALL_COMPLETED', timestamp: new Date().toISOString(),
        data: {
          callHistoryId: 'ch-race-ui', fromNumber: '01023234545', toNumber: '07052755951', isInbound: true,
          status: 'ANSWERED', tag: 'AI', duration: 55, summary: '내일 4시 30분 2명 예약 접수',
          sttAI: [{ role: 'agent', text: '예약 접수했습니다.', timestamp: 1 }],
          sttDirect: [{ role: 'customer', text: '내일 네 시 반 두 명요.', timestamp: 0.5 }],
          startedAt: new Date(Date.now() - 60e3).toISOString(), completedAt: new Date().toISOString(),
        },
      }),
    })).json()
    check('그 사이 KAT 전화 예약·통화가 서버에 들어와 revision 증가', phoneRes.status === '확정' && hookRes.ok === true, JSON.stringify({ p: phoneRes.status, h: hookRes.ok }))
    const sMid = await (await fetch(base + '/api/state')).json()
    check('서버 revision이 웹이 읽은 기준보다 커짐', sMid.revision >= revRead + 2 && sMid.state.book.some(b => b.id === phoneRes.reservationId) && sMid.state.calls.some(c => c.katCallId === 'ch-race-ui'))
    check('웹의 serverRev는 아직 낡은 기준 그대로', vm.runInContext('serverRev', ctx) === revRead)

    const logStart = fetchLog.length
    // 웹에서 매장 정보(menu)를 수정 저장 — 낡은 baseRevision으로 PUT
    vm.runInContext(`db.menu='들깨 칼국수 12,000원, 수육 한 접시 26,000원, 만두 9,000원'; save()`, ctx)
    await sleep(1300)
    const putLogs = fetchLog.slice(logStart).filter(x => x.url === '/api/state' && x.method === 'PUT')
    check('클라이언트가 409 충돌을 받은 뒤 자동으로 200 재저장', putLogs.some(x => x.status === 409) && putLogs.some(x => x.status === 200), JSON.stringify(putLogs))
    const sAfter = await (await fetch(base + '/api/state')).json()
    check('KAT 전화 예약이 사라지지 않고 설정 수정과 함께 살아남음', sAfter.state.book.some(b => b.id === phoneRes.reservationId && b.name === '동시전화손님') && sAfter.state.menu === '들깨 칼국수 12,000원, 수육 한 접시 26,000원, 만두 9,000원', JSON.stringify({ book: sAfter.state.book.some(b => b.id === phoneRes.reservationId), menu: sAfter.state.menu }))
    check('KAT 통화 기록도 함께 보존', sAfter.state.calls.some(c => c.katCallId === 'ch-race-ui'))
    check('클라이언트 db에도 전화 예약·통화·설정 수정이 모두 반영', vm.runInContext(`db.book.some(b=>b.name==='동시전화손님') && db.calls.some(c=>c.katCallId==='ch-race-ui') && db.menu.includes('12,000원')`, ctx))
    check('serverRev가 최신 서버 revision과 일치', vm.runInContext('serverRev', ctx) === sAfter.revision, `${vm.runInContext('serverRev', ctx)} vs ${sAfter.revision}`)
  }

  console.log('\n[UI-5c] 웹 UI에서 KAT 예약을 수정(대기→확정)하면 서버에 그대로 반영')
  {
    const waiting = await (await fetch(base + '/api/kat/create-reservation', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '승인대기손님', phone: '010-7777-0000', date: tomorrow, time: '17:00', num: 2, note: '창가 부탁' }),
    })).json()
    await vm.runInContext('pollState()', ctx)
    await sleep(100)
    const idx = vm.runInContext(`db.book.findIndex(b=>b.id==='${waiting.reservationId}')`, ctx)
    check('KAT 대기 예약이 클라이언트 db에 반영', idx >= 0 && vm.runInContext(`db.book[${idx}].status`, ctx) === '대기')
    vm.runInContext(`db.book[${idx}].status='확정'; delete db.book[${idx}].staffReason; db.book[${idx}].updatedAt=new Date().toISOString(); save()`, ctx)
    await sleep(900)
    const s = await (await fetch(base + '/api/state')).json()
    check('웹에서 바꾼 KAT 예약 상태(확정)가 서버에 반영', s.state.book.find(x => x.id === waiting.reservationId)?.status === '확정')
  }

  console.log('\n[UI-6] 예약 상세 모달에 연락처 표시 + KAT 대기 예약의 직원 확인 표시')
  const pending = await (await fetch(base + '/api/kat/create-reservation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '대기손님', phone: '010-5656-7878', date: tomorrow, time: '14:00', num: 5, note: '단체' }),
  })).json()
  await sleep(100)
  await vm.runInContext('pollState()', ctx)
  await sleep(100)
  const pendingIdx = vm.runInContext(`db.book.findIndex(b=>b.name==='대기손님')`, ctx)
  check('대기 예약이 db에 반영되고 상태 대기', pendingIdx >= 0 && vm.runInContext(`db.book[${pendingIdx}].status`, ctx) === '대기')
  vm.runInContext(`render(1); selectDate('${tomorrow}')`, ctx)
  check('예약 관리 화면에 대기 배지·연락처 표시', getEl('section').innerHTML.includes('직원 승인 대기') && getEl('section').innerHTML.includes('010-5656-7878'))
  check('직원 확인 건수에 대기 예약 포함', vm.runInContext('staffCount()', ctx) >= 1)

  console.log('\n[UI-7] 로컬 모드: 서버가 없으면 localStorage 로 동작')
  const stored = JSON.parse(storage.get('callseat1'))
  check('localStorage 에 최신 예약·통화·주문 보존', stored.book.some(b => b.name === '대기손님') && stored.calls.some(c => c.katCallId === 'ch-ui-1') && stored.orders.some(o => o.id === 9902))

  console.log('\n[UI-8] 매장 배치도 v2: 인원별 크기·모양(shape 하위 호환) + 합석 연결 표시(오늘/미래 날짜)')
  {
    const todayStr = vm.runInContext('day()', ctx)
    // 1번은 shape 없음(구 데이터) → 자동 사각/콤팩트, 5번 룸, 6번 원형, 7번 바
    vm.runInContext(`db.tables=[{id:1,seats:2,name:'1번',pos:0,group:'창가'},{id:2,seats:4,name:'2번',pos:1,group:'창가'},{id:3,seats:4,name:'3번',pos:2,group:''},{id:4,seats:6,name:'4번',pos:3,group:''},{id:5,seats:8,name:'5번',pos:4,group:'',shape:'room'},{id:6,seats:4,name:'6번',pos:5,group:'',shape:'round'},{id:7,seats:4,name:'7번',pos:6,group:'',shape:'bar'}]`, ctx)
    vm.runInContext(`db.book=[{id:'bk_j1',name:'김민수',date:'${todayStr}',time:'19:00',duration:600,num:6,ids:[1,2],status:'이용 중',src:'전화',phone:'01011112222'},{id:'bk_j2',name:'이서연',date:'${tomorrow}',time:'18:00',duration:90,num:6,ids:[1,2],status:'확정',src:'전화'},{id:'bk_n1',name:'박지훈',date:'${todayStr}',time:'20:30',duration:60,num:4,ids:[3],status:'확정',src:'수기'}]`, ctx)
    check('배치 순서·칸 수: 6인은 2칸, 룸(8인)은 3칸 앞에서 줄바꿈, 빈칸은 gap으로 채움', vm.runInContext('floorLayout().map(x=>x.gap?"gap":x.t?x.t.name:"slot").join(",")', ctx) === '1번,2번,3번,4번,gap,5번,6번,7번', vm.runInContext('floorLayout().map(x=>x.gap?"gap":x.t?x.t.name:"slot").join(",")', ctx))
    vm.runInContext('selected=day(); render(5)', ctx)
    const html = getEl('section').innerHTML
    const tileHtml = (s, id) => { const m = s.match(new RegExp('<button[^>]*data-tid="' + id + '"[^>]*>[\\s\\S]*?</button>')); return m ? m[0] : '' }
    check('shape 없는 2인 테이블 → 자동 사각·콤팩트 1칸', /class="tile shape-rect compact[^"]*" data-tid="1"/.test(html))
    check('6인 테이블 → 가로 2칸(s2) + 강조 인원 배지(6인)', /class="tile shape-rect s2[^"]*" data-tid="4"/.test(html) && /<span class="tcap hot">6인<\/span>/.test(html))
    check('룸 테이블 → 3칸(s3) + 룸 배지', /class="tile shape-room s3[^"]*" data-tid="5"/.test(html) && html.includes('tbadge room">룸'))
    check('원형 테이블 → shape-round(좌석 점 없음, 좌석 배지)', /class="tile shape-round[^"]*" data-tid="6"/.test(html) && tileHtml(html, 6).includes('class="tcap"') && !tileHtml(html, 6).includes('class="dots"'))
    check('바 테이블 → shape-bar 2칸 + 바 배지 + 좌석 점', /class="tile shape-bar s2[^"]*" data-tid="7"/.test(html) && html.includes('tbadge bar">바') && tileHtml(html, 7).includes('class="dots"'))
    check('오늘 착석 중 합석(1번+2번, 6명 김민수): 두 테이블 모두 같은 연결 클래스(jc0)·배지·이용 중 표시', /class="tile shape-rect compact joined jc0 dated used" data-tid="1" data-join="bk_j1" data-jc="0"/.test(html) && /class="tile shape-rect joined jc0 dated used" data-tid="2" data-join="bk_j1" data-jc="0"/.test(html) && (html.match(/class="jtag"[^>]*>합석 · 6명 김민수<\/em>/g) || []).length === 2 && html.includes('6명 이용 중'))
    check('원형·바·룸 테이블은 합석 연결 없음', !/data-tid="[567]" data-join=/.test(html))
    vm.runInContext(`selected='${tomorrow}'; render(5)`, ctx)
    const htmlTomorrow = getEl('section').innerHTML
    check('미래 날짜의 합석 예약도 같은 색·배지로 표시(1번+2번, 이서연)', /data-tid="1" data-join="bk_j2" data-jc="0"/.test(htmlTomorrow) && /data-tid="2" data-join="bk_j2" data-jc="0"/.test(htmlTomorrow) && (htmlTomorrow.match(/class="jtag"[^>]*>합석 · 6명 이서연<\/em>/g) || []).length === 2 && htmlTomorrow.includes('reserved joined') === false && htmlTomorrow.includes('joined jc0 dated reserved'))
    vm.runInContext(`db.book.push({id:'bk_j3',name:'박서준',date:'${tomorrow}',time:'19:30',duration:90,num:8,ids:[6,7],status:'확정',src:'전화'}); render(5)`, ctx)
    const htmlTwo = getEl('section').innerHTML
    check('같은 날 합석 예약이 여러 팀이면 팀별 연결 색 순환(둘째 팀 jc1, 첫 팀은 jc0 유지)', /data-tid="6" data-join="bk_j3" data-jc="1"/.test(htmlTwo) && /data-tid="7" data-join="bk_j3" data-jc="1"/.test(htmlTwo) && (htmlTwo.match(/class="jtag"[^>]*>합석 · 8명 박서준<\/em>/g) || []).length === 2 && /data-tid="1" data-join="bk_j2" data-jc="0"/.test(htmlTwo))
    vm.runInContext(`db.book=db.book.filter(b=>b.id!=='bk_j3'); render(5)`, ctx)
    vm.runInContext('tableForm(db.tables[4])', ctx)
    const formRoom = getEl('dialog').innerHTML
    check('테이블 설정 폼에 모양 선택(기본·원형·룸·바) + 현재 룸 선택', formRoom.includes('name="shape"') && formRoom.includes('<option value="auto" >기본(인원 자동)</option>') && formRoom.includes('<option value="room" selected>룸</option>') && formRoom.includes('<option value="round" >원형</option>') && formRoom.includes('<option value="bar" >바</option>'), formRoom.slice(0, 600))
    vm.runInContext('tableForm(db.tables[0])', ctx)
    check('shape 없는 기존 테이블은 모양 기본(자동)으로 표시', getEl('dialog').innerHTML.includes('<option value="auto" selected>기본(인원 자동)</option>'))
    vm.runInContext('modal.close()', ctx)

    const before = await (await fetch(base + '/api/state')).json()
    const shaped = JSON.parse(JSON.stringify(before.state))
    shaped.tables[0].shape = 'room'
    const put = await fetch(base + '/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: shaped, baseRevision: before.revision }) })
    const after = await (await fetch(base + '/api/state')).json()
    check('서버 PUT 후에도 테이블 shape 필드가 유실되지 않고 보존', put.status === 200 && after.state.tables[0].shape === 'room', `${put.status} ${after.state.tables[0].shape}`)
    const legacyState = JSON.parse(JSON.stringify(after.state))
    legacyState.tables = [{ id: 1, seats: 2, name: '1번', pos: 0, group: '' }]
    const putLegacy = await fetch(base + '/api/state', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: legacyState, baseRevision: after.revision }) })
    const afterLegacy = await (await fetch(base + '/api/state')).json()
    check('shape가 없는 기존 JSON 상태도 그대로 허용(하위 호환)', putLegacy.status === 200 && afterLegacy.state.tables[0].shape === undefined && afterLegacy.state.tables[0].seats === 2, String(putLegacy.status))
  }

  console.log('\n[UI-9] 합석 설정 팝업: 합석 해제 버튼(활성·해제·차단)')
  {
    await vm.runInContext('pollState()', ctx)
    await sleep(100)
    const todayStr = vm.runInContext('day()', ctx)
    vm.runInContext(`db.tables=[{id:1,seats:2,name:'1번',pos:0,group:'합석 1'},{id:2,seats:4,name:'2번',pos:1,group:'창가'},{id:3,seats:4,name:'3번',pos:2,group:''},{id:4,seats:4,name:'4번',pos:3,group:'합석 1'},{id:5,seats:6,name:'5번',pos:4,group:''}]; db.book=[]`, ctx)
    vm.runInContext('openJoin()', ctx)
    const joinHtml = getEl('dialog').innerHTML
    const iCancel = joinHtml.indexOf('취소</button>'), iClear = joinHtml.indexOf('id="joinClear"'), iSave = joinHtml.indexOf('id="joinSave"')
    check('팝업 하단 버튼 순서: 취소 → 합석 해제 → 합석 저장', iCancel >= 0 && iClear > iCancel && iSave > iClear && joinHtml.includes('class="warn" id="joinClear" onclick="clearJoin()"') && joinHtml.includes('>합석 해제</button>'), joinHtml.slice(joinHtml.indexOf('joinFoot')))
    check('아무것도 선택 안 했을 때 합석 해제 비활성', getEl('#joinClear').disabled === true && getEl('#joinSave').disabled === true)
    vm.runInContext('toggleJoin(3); toggleJoin(5)', ctx)
    check('그룹 없는 테이블 2개 선택 시 합석 해제 비활성·안내 문구', getEl('#joinClear').disabled === true && getEl('#joinSave').disabled === false && getEl('#joinInfo').innerHTML.includes('합석 그룹이 없습니다'), getEl('#joinInfo').innerHTML)
    vm.runInContext('toggleJoin(3); toggleJoin(5); toggleJoin(1); toggleJoin(4)', ctx)
    check('같은 그룹 1번·4번 선택: 합석 저장은 비활성, 합석 해제는 활성 + 해제 안내', getEl('#joinSave').disabled === true && getEl('#joinClear').disabled === false && getEl('#joinInfo').innerHTML.includes('이미 같은 합석 그룹입니다') && getEl('#joinInfo').innerHTML.includes('합석 해제로 그룹을 풀 수 있어요'), getEl('#joinInfo').innerHTML)
    vm.runInContext('clearJoin()', ctx)
    check('clearJoin() 후 1번·4번 group 이 빈 문자열, 다른 그룹(2번 창가)은 유지', vm.runInContext(`db.tables.find(t=>t.id===1).group==='' && db.tables.find(t=>t.id===4).group==='' && db.tables.find(t=>t.id===2).group==='창가'`, ctx))
    check('합석 해제 완료 모달에 해제한 테이블 안내', getEl('dialog').innerHTML.includes('합석 해제 완료') && getEl('dialog').innerHTML.includes('1번 (합석 1)') && getEl('dialog').innerHTML.includes('4번 (합석 1)'), getEl('dialog').innerHTML)
    await sleep(700)
    const savedAfterClear = await (await fetch(base + '/api/state')).json()
    check('합석 해제가 서버에 저장됨', savedAfterClear.state.tables.find(t => t.id === 1)?.group === '' && savedAfterClear.state.tables.find(t => t.id === 4)?.group === '' && savedAfterClear.state.tables.find(t => t.id === 2)?.group === '창가', JSON.stringify(savedAfterClear.state.tables))

    vm.runInContext(`db.tables.find(t=>t.id===1).group='합석 1'; db.tables.find(t=>t.id===4).group='합석 1'; db.tables.find(t=>t.id===5).group='합석 1'; db.book=[]; openJoin(); toggleJoin(1); toggleJoin(2)`, ctx)
    vm.runInContext('clearJoin()', ctx)
    check('그룹 일부만 해제: 선택한 1번만 풀리고 같은 그룹의 남은 4번·5번은 유지', vm.runInContext(`db.tables.find(t=>t.id===1).group==='' && db.tables.find(t=>t.id===4).group==='합석 1' && db.tables.find(t=>t.id===5).group==='합석 1'`, ctx))
    check('완료 모달에 같은 그룹에 남은 테이블 안내', getEl('dialog').innerHTML.includes('남은 테이블 · 4번 (합석 1), 5번 (합석 1)'), getEl('dialog').innerHTML)

    vm.runInContext(`db.tables.find(t=>t.id===1).group='합석 1'; db.tables.find(t=>t.id===5).group=''; db.book=[{id:'bk_blk1',name:'예약손님',date:'${tomorrow}',time:'18:00',duration:90,num:6,ids:[1,4],status:'확정',src:'전화'}]; openJoin(); toggleJoin(1); toggleJoin(4)`, ctx)
    check('활성 합석 예약(내일 1번+4번) 포함 시 합석 해제 비활성 + 안내', getEl('#joinClear').disabled === true && getEl('#joinInfo').innerHTML.includes('이용 중이거나 예약된 합석 테이블이 있어요'), getEl('#joinInfo').innerHTML)
    vm.runInContext('clearJoin()', ctx)
    check('차단 상태에서 clearJoin() 호출해도 그룹이 유지됨', vm.runInContext(`db.tables.find(t=>t.id===1).group==='합석 1' && db.tables.find(t=>t.id===4).group==='합석 1'`, ctx))

    vm.runInContext(`db.book=[{id:'bk_blk2',name:'착석손님',date:'${todayStr}',time:'19:00',duration:600,num:6,ids:[1,4],status:'이용 중',src:'전화'}]; openJoin(); toggleJoin(1); toggleJoin(4)`, ctx)
    check('오늘 이용 중 합석 예약 포함 시에도 합석 해제 차단', getEl('#joinClear').disabled === true && getEl('#joinInfo').innerHTML.includes('이용 중이거나 예약된 합석 테이블이 있어요'), getEl('#joinInfo').innerHTML)

    vm.runInContext(`db.book=[{id:'bk_single',name:'단독손님',date:'${tomorrow}',time:'18:00',duration:90,num:2,ids:[1],status:'확정',src:'전화'}]; openJoin(); toggleJoin(1)`, ctx)
    check('단독 예약(ids 1개)은 합석 해제를 막지 않음', getEl('#joinClear').disabled === false)
    vm.runInContext('modal.close()', ctx)
  }

  console.log('\n[UI-10] 매장 배치도: 합석 예약이 없어도 수동 합석 그룹(같은 group 2개 이상)에 색 테두리·연결 대상·그룹명 배지 표시')
  {
    const tileOf = (s, id) => { const m = s.match(new RegExp('<button[^>]*data-tid="' + id + '"[^>]*>[\\s\\S]*?</button>')); return m ? m[0] : '' }
    vm.runInContext(`db.tables=[{id:1,seats:2,name:'1번',pos:0,group:'합석 1'},{id:2,seats:2,name:'2번',pos:1,group:'창가'},{id:3,seats:4,name:'3번',pos:2,group:''},{id:4,seats:4,name:'4번',pos:3,group:'합석 1'},{id:5,seats:6,name:'5번',pos:4,group:'',shape:'auto'}]`, ctx)
    vm.runInContext(`db.book=[]; arranging=false; selected=day(); render(5)`, ctx)
    const html = getEl('section').innerHTML
    const t1 = tileOf(html, 1), t4 = tileOf(html, 4), t2 = tileOf(html, 2), t3 = tileOf(html, 3), t5 = tileOf(html, 5)
    check('예약 0건에서 합석 1의 1번·4번: 그룹 색 테두리(jc0) + 브리지 대상 속성(data-join-group·data-jgc)', /class="tile shape-rect compact joined jgroup jc0 dated" data-tid="1" data-join-group="합석 1" data-jgc="0"/.test(html) && /class="tile shape-rect joined jgroup jc0 dated" data-tid="4" data-join-group="합석 1" data-jgc="0"/.test(html), t1.slice(0, 240) + ' / ' + t4.slice(0, 240))
    check('수동 합석 그룹 배지: 그룹명(합석 1) + 안내 title, 두 테이블 모두 표시', t1.includes('<em class="jtag group" title="합석 그룹 · 합석 1 · 1번 + 4번 (예약 전 설정)">합석 1</em>') && t4.includes('<em class="jtag group" title="합석 그룹 · 합석 1 · 1번 + 4번 (예약 전 설정)">합석 1</em>'), t1.slice(0, 320))
    check('혼자만 같은 그룹인 2번(창가): 수동 합석 테두리·배지·속성 없음', !t2.includes('joined') && !t2.includes('jgroup') && !t2.includes('jtag') && !/data-tid="2"[^>]*data-join-group/.test(html), t2.slice(0, 240))
    check('그룹 없는 3번·5번도 수동 합석 표시 없음', !/data-tid="[35]"[^>]*data-join-group/.test(html) && !t3.includes('jgroup') && !t5.includes('jgroup') && !t3.includes('jtag') && !t5.includes('jtag'))

    vm.runInContext(`selected='${tomorrow}'; render(5)`, ctx)
    const htmlTomorrow = getEl('section').innerHTML
    check('다른 날짜(내일)에도 예약 0건이면 수동 합석 그룹 색·배지 동일(jc0)', /data-tid="1" data-join-group="합석 1" data-jgc="0"/.test(htmlTomorrow) && (htmlTomorrow.match(/class="jtag group"[^>]*>합석 1<\/em>/g) || []).length === 2, htmlTomorrow.slice(0, 240))

    vm.runInContext(`selected=day(); db.book=[{id:'bk_m1',name:'김민수',date:day(),time:'19:00',duration:600,num:6,ids:[1,4],status:'이용 중',src:'전화'}]; render(5)`, ctx)
    const htmlBook = getEl('section').innerHTML
    const b1 = tileOf(htmlBook, 1), b4 = tileOf(htmlBook, 4)
    check('합석 예약이 있으면 예약 표시 우선: data-join·data-jc + 예약 배지(합석 · 6명 김민수), 수동 그룹 속성·배지 숨김', /data-tid="1" data-join="bk_m1" data-jc="0"/.test(htmlBook) && /data-tid="4" data-join="bk_m1" data-jc="0"/.test(htmlBook) && !htmlBook.includes('data-join-group') && b1.includes('>합석 · 6명 김민수<') && b4.includes('>합석 · 6명 김민수<') && !b1.includes('jtag group') && !b1.includes('jgroup'), b1.slice(0, 280))

    vm.runInContext(`db.tables.find(t=>t.id===5).group='합석 1'; render(5)`, ctx)
    const htmlMix = getEl('section').innerHTML
    const m5 = tileOf(htmlMix, 5)
    check('합석 예약에 포함되지 않은 같은 그룹 테이블(5번)은 수동 그룹 표시 유지 + 예약 색과 겹치지 않는 색(jc1)', /data-tid="5" data-join-group="합석 1" data-jgc="1"/.test(htmlMix) && m5.includes('jgroup jc1') && m5.includes('>합석 1</em>') && !/data-tid="[14]" data-join-group/.test(htmlMix), m5.slice(0, 280))
    vm.runInContext(`db.tables.find(t=>t.id===5).group=''; db.book=[]; render(5)`, ctx)

    vm.runInContext(`arranging=true; render(5)`, ctx)
    const htmlEdit = getEl('section').innerHTML
    const e1 = tileOf(htmlEdit, 1), e4 = tileOf(htmlEdit, 4), e2 = tileOf(htmlEdit, 2)
    check('배치 편집 중에도 합석 1의 1번·4번에 그룹 색 클래스·브리지 대상 속성 유지', e1.includes('joined jgroup jc0') && e4.includes('joined jgroup jc0') && /data-tid="1" data-join-group="합석 1" data-jgc="0"/.test(htmlEdit) && /data-tid="4" data-join-group="합석 1" data-jgc="0"/.test(htmlEdit), e1.slice(0, 240))
    check('편집 중에는 기존 하단 그룹명(small 합석 1)과 중복되지 않게 그룹 배지(jtag group) 생략', e1.includes('<small>합석 1</small>') && e4.includes('<small>합석 1</small>') && !htmlEdit.includes('jtag group'), e1.slice(0, 280))
    check('편집 중에도 단독 그룹(2번 창가)은 색 테두리 없음(기존 small 표시만)', !e2.includes('joined') && !e2.includes('jgroup') && e2.includes('<small>창가</small>'), e2.slice(0, 240))
    vm.runInContext(`arranging=false; render(5)`, ctx)
  }

  console.log('\n[UI-11] 연결선 그리기(drawJoinBridges): 1번·4번처럼 세로로 인접한 수동 그룹은 점선, 합석 예약은 굵은 실선')
  {
    const bridge = vm.runInContext(`(()=>{
      const mk=tag=>({tag,attrs:{},children:[],setAttribute(k,v){this.attrs[k]=v},appendChild(c){this.children.push(c)}})
      const T=(x,y,w,h,ds)=>({dataset:ds,getBoundingClientRect:()=>({left:x,top:y,right:x+w,bottom:y+h})})
      const oldQ=document.querySelector, oldC=document.createElementNS
      const run=tiles=>{
        const created=[]
        const floorEl={querySelector(){return null},querySelectorAll(sel){return sel.includes('data-join-group')?tiles.filter(t=>t.dataset.joinGroup):sel.includes('data-join')?tiles.filter(t=>t.dataset.join):[]},getBoundingClientRect(){return {left:0,top:0,width:360,height:400}},appendChild(svg){created.push(svg)}}
        document.querySelector=()=>floorEl
        document.createElementNS=(ns,tag)=>mk(tag)
        page=5
        drawJoinBridges()
        document.querySelector=oldQ
        document.createElementNS=oldC
        const svg=created[0]
        if(!svg)return {lines:0,circles:0}
        return {lines:svg.children.filter(c=>c.tag==='line').map(c=>({stroke:c.attrs.stroke,dash:c.attrs['stroke-dasharray']||'',x1:c.attrs.x1,y1:c.attrs.y1,x2:c.attrs.x2,y2:c.attrs.y2})),circles:svg.children.filter(c=>c.tag==='circle').length}
      }
      const manual=run([T(10,10,108,86,{joinGroup:'합석 1',jgc:'0'}),T(10,104,108,103,{joinGroup:'합석 1',jgc:'0'})])
      const booked=run([T(10,10,108,86,{join:'bk_x',jc:'1'}),T(126,10,108,86,{join:'bk_x',jc:'1'})])
      const both=run([T(10,10,108,86,{joinGroup:'합석 1',jgc:'0'}),T(10,104,108,103,{joinGroup:'합석 1',jgc:'0'}),T(126,10,108,86,{join:'bk_x',jc:'1'}),T(242,10,108,86,{join:'bk_x',jc:'1'})])
      const far=run([T(10,10,108,86,{joinGroup:'합석 1',jgc:'0'}),T(126,104,108,103,{joinGroup:'합석 1',jgc:'0'})])
      return {manual,booked,both,far}
    })()`, ctx)
    check('세로로 인접한 1번(위)·4번(아래) 사이에 수동 그룹 점선 브리지(색 #7c3aed, dasharray 9 7, x=64, 96→104) + 양끝 점 2개', bridge.manual.lines.length === 2 && bridge.manual.lines[0].dash === '9 7' && bridge.manual.lines[1].stroke === '#7c3aed' && bridge.manual.lines[1].dash === '9 7' && bridge.manual.lines[1].x1 === 64 && bridge.manual.lines[1].x2 === 64 && bridge.manual.lines[1].y1 === 96 && bridge.manual.lines[1].y2 === 104 && bridge.manual.circles === 2, JSON.stringify(bridge.manual))
    check('합석 예약 브리지는 기존대로 굵은 실선(dasharray 없음, 청록 #0d9488) 가로 연결', bridge.booked.lines.length === 2 && bridge.booked.lines[1].stroke === '#0d9488' && bridge.booked.lines[1].dash === '' && bridge.booked.lines[1].y1 === 53 && bridge.booked.lines[1].y2 === 53 && bridge.booked.lines[1].x1 === 118 && bridge.booked.lines[1].x2 === 126, JSON.stringify(bridge.booked))
    check('수동 그룹과 합석 예약이 함께 있어도 둘 다 그리기(점선 2줄 + 실선 2줄)', bridge.both.lines.length === 4 && bridge.both.lines[1].dash === '9 7' && bridge.both.lines[3].dash === '' && bridge.both.lines[3].stroke === '#0d9488', JSON.stringify(bridge.both))
    check('서로 인접하지 않은(대각선) 테이블 사이에는 연결선을 그리지 않음', bridge.far.lines === 0, JSON.stringify(bridge.far))
  }
} finally {
  await stopServer(child)
  await fs.rm(tmpDir, { recursive: true, force: true })
}

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failed) { for (const f of failures) console.log(' - ' + f); process.exit(1) }
