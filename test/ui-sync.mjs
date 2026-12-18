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
    env: { ...process.env, KAT_WEBHOOK_SECRET: '', KAT_TOOL_TOKEN: '', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, KAT_RECORDINGS_DOWNLOAD: 'false' },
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
} finally {
  await stopServer(child)
  await fs.rm(tmpDir, { recursive: true, force: true })
}

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failed) { for (const f of failures) console.log(' - ' + f); process.exit(1) }
