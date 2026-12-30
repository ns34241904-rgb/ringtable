// 로컬 스모크 테스트: 서버를 띄워 API·KAT 도구·웹훅·UI 서빙·재시작 영속성을 검증한다.
// 실행: node test/smoke.mjs
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
let passed = 0
let failed = 0
const failures = []

function check(name, cond, detail = '') {
  if (cond) { passed++; console.log(`  ✓ ${name}`) }
  else { failed++; failures.push(`${name}${detail ? ` — ${detail}` : ''}`); console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`) }
}

async function startServer({ port, dataDir, env = {} }) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...process.env, KAT_WEBHOOK_SECRET: '', KAT_TOOL_TOKEN: '', PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, KAT_RECORDINGS_DOWNLOAD: 'false', AUTH_DISABLED: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stdout.on('data', d => { log += d })
  child.stderr.on('data', d => { log += d })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${base}/api/health`)
      if (r.ok) return { child, base, getLog: () => log }
    } catch {}
    await new Promise(r => setTimeout(r, 100))
  }
  child.kill('SIGKILL')
  throw new Error(`server did not start:\n${log}`)
}

async function stopServer(child) {
  if (!child || child.killed) return
  child.kill('SIGTERM')
  await new Promise(resolve => {
    const t = setTimeout(() => { try { child.kill('SIGKILL') } catch {}; resolve() }, 3000)
    child.once('exit', () => { clearTimeout(t); resolve() })
  })
}

async function req(base, method, urlPath, { body, headers = {} } = {}) {
  const res = await fetch(base + urlPath, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, json, text, headers: res.headers }
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())
const ymdAdd = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) }
const tomorrow = ymdAdd(today, 1)
const dayAfter = ymdAdd(today, 2)
const WEEKDAY_KO = '일월화수목금토'
const spokenDate = ymd => {
  const [y, m, d] = ymd.split('-').map(Number)
  const wd = WEEKDAY_KO[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${m}월 ${d}일 ${wd}요일`
}
// 음성(TTS) 안전 표기 검사: 시각 콜론·기호(괄호/물결/가운데점/더하기)나 숫자+단위(명·분·석·번)가 없어야 한다.
// 날짜의 '12월 19일' 같은 숫자는 계획된 표기이므로 허용한다.
const ttsSafe = s => {
  const t = String(s ?? '')
  return !/\d{1,2}:\d{2}/.test(t) && !/\d+\s*(명|분|석|번|건)/.test(t)
    && !/[~·()+\/]/.test(t)
}
// 시각 바로 뒤에 '인원' 없이 순우리말 인원이 붙으면('오후 일곱 시 두 분') '몇 시 몇 분'으로 잘못 들릴 수 있다.
const timePeopleSafe = s => !/(시|반)\s+(?:한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*분/.test(String(s ?? ''))

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-smoke-'))
const port = 18000 + Math.floor(Math.random() * 1000)
let srv = await startServer({ port, dataDir: tmpDir })

try {
  console.log('\n[1] 헬스·초기 상태·UI 서빙')
  {
    const h = await req(srv.base, 'GET', '/api/health')
    check('GET /api/health 200 ok', h.status === 200 && h.json.ok === true && h.json.storage === 'json', h.text)
    const s = await req(srv.base, 'GET', '/api/state')
    const st = s.json.state
    check('GET /api/state 초기 매장 소담식당', s.status === 200 && st.shop === '소담식당')
    check('테이블 4개: 1·2번 2인 창가, 3·4번 4인 단독',
      st.tables.length === 4 && st.tables[0].seats === 2 && st.tables[0].group === '창가' && st.tables[1].group === '창가' && st.tables[2].seats === 4 && st.tables[2].group === '' && st.tables[3].group === '')
    check('기본 규칙: 11:00~21:00, 30분 간격, 90분 이용, 60일, 8명', st.open === '11:00' && st.close === '21:00' && st.interval === 30 && st.duration === 90 && st.period === 60 && st.party === 8)
    check('초기 샘플 예약·통화·주문 없음(깨끗한 시작)', Array.isArray(st.book) && st.book.length === 0 && Array.isArray(st.calls) && st.calls.length === 0 && Array.isArray(st.orders) && st.orders.length === 0, JSON.stringify({ book: st.book?.length, calls: st.calls?.length, orders: st.orders?.length }))
    check('가상 전용 설정 필드 없음', !('mode' in st) && !('voice' in st) && !('delay' in st) && !('hello' in st) && !('enabled' in st) && st.auto === true)
    const home = await req(srv.base, 'GET', '/')
    check('GET / UI HTML 200', home.status === 200 && home.text.includes('링테이블'))
    const app = await req(srv.base, 'GET', '/app.js')
    check('GET /app.js 서버 동기화 코드 포함', app.status === 200 && app.text.includes('/api/state') && app.text.includes('loadServerState'))
    check('홈 배너: AI 전화 매니저 070-5275-5951 안내', app.text.includes('AI 전화 매니저 가동 중') && app.text.includes('070-5275-5951') && app.text.includes('오늘 통화 기록'))
    check('가상 전화 체험·가상 전화 분류 코드 제거', !app.text.includes('전화 체험 시작') && !app.text.includes('가상 전화 걸기') && !app.text.includes('가상 통화') && !app.text.includes('routeDemo') && !app.text.includes('/voice-status'))
    check('가상 전용 응대 설정 항목 제거', !app.text.includes('가상 전화 응대 방식') && !app.text.includes('혼잡 시작') && !app.text.includes('부재중 전환 시간') && !app.text.includes('응답 읽기'))
    const css = await req(srv.base, 'GET', '/add.css')
    check('GET /add.css 200', css.status === 200 && css.text.includes('.'))
  }

  console.log('\n[2] 첫 브라우저 상태 저장(로컬 마이그레이션)')
  let clientState
  {
    const s = await req(srv.base, 'GET', '/api/state')
    clientState = s.json.state
    clientState.meta = { ...(clientState.meta || {}), clientMarker: 'from-browser' }
    // 브라우저처럼 로컬 예약 1건 추가 후 baseRevision 0 으로 PUT
    clientState.book.push({ id: 'bk_local1', name: '로컬손님', date: tomorrow, time: '11:30', num: 2, duration: 90, ids: [2], status: '확정', src: '수기' })
    const put = await req(srv.base, 'PUT', '/api/state', { body: { state: clientState, baseRevision: 0 } })
    check('PUT /api/state 200, revision 증가', put.status === 200 && put.json.revision > s.json.revision, put.text.slice(0, 200))
    check('첫 저장은 서버 시드를 대체하고 로컬 데이터를 보존', put.json.state.meta?.clientMarker === 'from-browser' && put.json.state.meta?.initializedByClient === true && put.json.state.book.some(b => b.id === 'bk_local1'))
  }

  console.log('\n[3] KAT 도구 · 빈자리 조회')
  {
    // 샘플 예약이 없으므로 테스트가 기준 예약(내일 17:30 · 4명 → 3번)을 직접 만든다
    const blocker = await req(srv.base, 'POST', '/api/reservations', { body: { name: '기준손님', phone: '010-0000-0001', date: tomorrow, time: '17:30', num: 4 } })
    check('기준 예약 생성(내일 17:30 4명 → 3번)', blocker.status === 201 && blocker.json.tables?.join(',') === '3번', blocker.text)

    const a = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '18:00', num: 2 } })
    check('내일 18:00 2명: 조회 가능', a.status === 200 && a.json.available === true)
    check('빈자리 안내문은 한글 구어체(숫자·콜론 없음): 오후 여섯 시·두 분',
      a.json.message.includes(spokenDate(tomorrow)) && a.json.message.includes('오후 여섯 시') && a.json.message.includes('두 분')
      && ttsSafe(a.json.message) && !a.json.message.includes(':'), a.json.message)
    check('빈자리 안내문: 시각 뒤 "인원"을 붙여 몇 시 몇 분과 구분',
      a.json.message.includes('오후 여섯 시 인원 두 분') && timePeopleSafe(a.json.message), a.json.message)
    const t3 = a.json.tables?.find(t => t.id === 3)
    const t4 = a.json.tables?.find(t => t.id === 4)
    check('3번(4인)은 17:30 기준 예약과 겹쳐 불가, 4번은 가능', t3 && t3.available === false && t4 && t4.available === true)
    check('빈자리 reason도 한글 구어체(숫자 없음)', ttsSafe(t3.reason) && t3.reason.includes('오후 다섯 시 반') && t3.reason.includes('네 분'), t3.reason)
    check('창가 합석 1+2번(4석) 가능으로 반환', a.json.joinGroups?.[0]?.ids?.join(',') === '1,2' && a.json.joinGroups[0].available === true)
    check('2명 첫 배정 후보는 1번(2석)', a.json.assignable?.[0]?.ids?.join(',') === '1')

    const b = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '18:00', num: 4 } })
    const assignNames = (b.json.assignable || []).map(x => x.ids.join(','))
    check('내일 18:00 4명: 4번·1+2번만 가능(3번 제외)', b.json.available === true && assignNames.includes('4') && assignNames.includes('1,2') && !assignNames.includes('3'), JSON.stringify(assignNames))
    check('4명 안내문도 한글 구어체: 네 분', b.json.message.includes('네 분') && ttsSafe(b.json.message), b.json.message)

    const c = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '18:00', num: 5 } })
    check('5명: 자동 배정 불가 + 직원 확인 필요 안내', c.json.available === false && c.json.requiresStaff === true && c.json.message.includes('직원 확인'))
    check('5명 안내문도 한글 구어체: 다섯 분·네 석', c.json.message.includes('다섯 분') && c.json.message.includes('네 석') && ttsSafe(c.json.message), c.json.message)

    const d = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '18:10', num: 2 } })
    check('18:10: 30분 단위 아님 + 대체 시간 제시', d.status === 200 && d.json.valid === false && d.json.reason === 'align' && d.json.alternatives.length > 0)
    check('시간 안내문·대체 시간도 한글 구어체(숫자·콜론 없음)',
      d.json.message.includes('삼십분 단위') && d.json.message.includes('오전 열한 시') && d.json.message.includes('오후 여섯 시') && ttsSafe(d.json.message)
      && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d.json.alternatives[0]), d.json.message)

    const e = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '21:00', num: 2 } })
    check('21:00: 영업시간/마지막 예약 아님', e.status === 200 && e.json.valid === false && e.json.reason === 'hours')
    check('영업시간 안내문도 한글 구어체(숫자·물결 없음)', e.json.message.includes('영업시간은 오전 열한 시부터 오후 아홉 시까지') && ttsSafe(e.json.message) && !e.json.message.includes('~'), e.json.message)

    const f = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: ymdAdd(today, -1), time: '18:00', num: 2 } })
    check('지난 날짜 거절', f.status === 200 && f.json.valid === false && f.json.reason === 'past')
    check('지난 날짜 안내문 한글', f.json.message.includes('이미 지난 날짜와 시간') && ttsSafe(f.json.message), f.json.message)

    const g = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: '12/19', time: '18:00', num: 2 } })
    check('날짜 형식 오류는 400', g.status === 400)
  }

  console.log('\n[4] KAT 도구 · 예약 생성·자동 배정·직원 확인 대기·멱등성')
  let hong, waitCallBooking
  {
    const h1 = await req(srv.base, 'POST', '/api/kat/create-reservation', {
      headers: { 'Idempotency-Key': 'idem-create-1' },
      body: { name: '홍길동', phone: '010-1111-2222', date: tomorrow, time: '18:30', num: 2 },
    })
    check('내일 18:30 2명 예약 생성 201 · 확정 · 1번 배정', h1.status === 201 && h1.json.status === '확정' && h1.json.tables?.join(',') === '1번', h1.text)
    hong = h1.json.reservationId
    check('확정 안내문: 날짜·시간·인원·성함·확정만 한글 구어체로 담고 좌석·예약번호·숫자는 없음',
      h1.json.message.includes('홍길동님') && h1.json.message.includes(spokenDate(tomorrow)) && h1.json.message.includes('오후 여섯 시 반') && h1.json.message.includes('두 분') && h1.json.message.includes('확정되었습니다')
      && ttsSafe(h1.json.message) && !h1.json.message.includes(':')
      && !h1.json.message.includes('1번') && !h1.json.message.includes(hong) && !h1.json.message.includes('예약번호') && !h1.json.message.includes('좌석'), h1.json.message)
    check('확정 안내문: 시각 뒤 "인원"을 붙여 몇 시 몇 분과 구분',
      h1.json.message.includes('오후 여섯 시 반 인원 두 분') && timePeopleSafe(h1.json.message), h1.json.message)
    check('JSON 필드 date·time·num은 기계 형식 그대로 유지', h1.json.time === '18:30' && h1.json.num === 2 && h1.json.date === tomorrow)
    const h1b = await req(srv.base, 'POST', '/api/kat/create-reservation', {
      headers: { 'Idempotency-Key': 'idem-create-1' },
      body: { name: '홍길동', phone: '010-1111-2222', date: tomorrow, time: '18:30', num: 2 },
    })
    check('같은 Idempotency-Key 재호출은 같은 예약 반환', h1b.status === 201 && h1b.json.reservationId === hong)

    const k1 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '김철수', phone: '010-2222-3333', date: dayAfter, time: '18:00', num: 4 } })
    check('모레 18:00 4명 → 3번 확정', k1.status === 201 && k1.json.status === '확정' && k1.json.tables?.join(',') === '3번', k1.text)
    check('4명 확정 안내문 한글 구어체: 네 분·오후 여섯 시', k1.json.message.includes('네 분') && k1.json.message.includes('오후 여섯 시') && ttsSafe(k1.json.message), k1.json.message)
    const k2 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '이영희', phone: '010-3333-4444', date: dayAfter, time: '18:00', num: 4 } })
    check('다음 4명 → 4번 확정', k2.status === 201 && k2.json.status === '확정' && k2.json.tables?.join(',') === '4번', k2.text)
    const k3 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '박민수', phone: '010-4444-5555', date: dayAfter, time: '18:00', num: 4 } })
    check('세 번째 4명 → 창가 1+2번 합석 확정', k3.status === 201 && k3.json.status === '확정' && k3.json.tables?.join(',') === '1번,2번', k3.text)
    check('합석 확정 안내문에도 테이블 번호·숫자가 없음', !k3.json.message.includes('1번') && !k3.json.message.includes('2번') && !k3.json.message.includes(k3.json.reservationId) && ttsSafe(k3.json.message), k3.json.message)
    const k4 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '조기철', phone: '010-4545-5555', date: dayAfter, time: '18:00', num: 4 } })
    check('네 번째 4명 → 409 자리 없음 + 대체 시간', k4.status === 409 && k4.json.alternatives?.length > 0, k4.text)
    check('자리 없음 오류 안내문도 한글 구어체(숫자·콜론 없음)', k4.json.message.includes('오후 여섯 시') && k4.json.message.includes('네 분') && k4.json.message.includes('가능한 시간은') && ttsSafe(k4.json.message), k4.json.message)

    const big = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '단체손님', phone: '010-5555-6666', date: tomorrow, time: '13:00', num: 5, note: '단체 모임' } })
    check('5명 → 직원 확인 대기(대기·미배정)', big.status === 201 && big.json.status === '대기' && big.json.tables.length === 0 && big.json.requiresStaff === true, big.text)
    check('대기 안내문: 직원 확인 후 연락 안내, 예약번호·좌석 없음',
      big.json.message.includes('직원 확인') && big.json.message.includes('연락드립니다')
      && !big.json.message.includes(big.json.reservationId) && !big.json.message.includes('예약번호') && !big.json.message.includes('좌석'), big.json.message)
    check('대기 안내문도 한글 구어체: 오후 한 시·다섯 분·단체 모임 사유',
      big.json.message.includes('오후 한 시') && big.json.message.includes('다섯 분') && big.json.message.includes('단체 모임 사유') && ttsSafe(big.json.message), big.json.message)

    const party8 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '여덟손님', phone: '010-5555-7777', date: tomorrow, time: '14:30', num: 8 } })
    check('8명 단체 → 직원 확인 대기, 안내문 한글 구어체: 여덟 분·단체 여덟 분',
      party8.status === 201 && party8.json.status === '대기' && party8.json.message.includes('여덟 분')
      && party8.json.message.includes('단체 여덟 분 사유') && party8.json.message.includes('오후 두 시 반') && ttsSafe(party8.json.message), party8.json.message)

    const noted = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '창가손님', phone: '010-6666-7777', date: dayAfter, time: '15:00', num: 2, note: '창가 자리 부탁드려요' } })
    check('요청사항 있는 예약 → 대기(직원 확인)', noted.status === 201 && noted.json.status === '대기' && noted.json.requiresStaff === true && noted.json.tables.length === 1, noted.text)
    check('요청사항 대기 안내문에도 예약번호·좌석 없음', !noted.json.message.includes(noted.json.reservationId) && !noted.json.message.includes('1번') && !noted.json.message.includes('2번') && !noted.json.message.includes('예약번호'), noted.json.message)
    check('요청사항 대기 안내문 한글 구어체: 오후 세 시·두 분', noted.json.message.includes('오후 세 시') && noted.json.message.includes('두 분') && ttsSafe(noted.json.message), noted.json.message)

    const noPhone = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '번호없음', date: dayAfter, time: '15:00', num: 2 } })
    check('연락처 없는 KAT 예약은 400', noPhone.status === 400)

    waitCallBooking = await req(srv.base, 'POST', '/api/kat/create-reservation', {
      headers: { 'X-Zerocall-Call-Id': 'ch-call-002', 'Idempotency-Key': 'idem-call-002' },
      body: { name: '통화손님', phone: '010-7777-8888', date: tomorrow, time: '12:00', num: 3, note: '유아 의자 필요' },
    })
    check('통화 중 도구 호출 예약(대기) 생성', waitCallBooking.status === 201 && waitCallBooking.json.status === '대기')
    check('통화 안내문: 낮 열두 시·세 분(삼 분으로 읽히지 않게) · 숫자 없음',
      waitCallBooking.json.message.includes('낮 열두 시') && waitCallBooking.json.message.includes('세 분') && ttsSafe(waitCallBooking.json.message)
      && waitCallBooking.json.time === '12:00' && waitCallBooking.json.num === 3, waitCallBooking.json.message)

    const st = (await req(srv.base, 'GET', '/api/state')).json.state
    const countHong = st.book.filter(b => b.id === hong).length
    check('멱등 호출로 중복 예약이 생기지 않음', countHong === 1)
  }

  console.log('\n[5] KAT 도구 · 예약 조회·변경·취소')
  {
    const look = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'lookup', name: '홍길동', phone: '010-1111-2222' } })
    check('이름+연락처로 예약 조회', look.status === 200 && look.json.found === true && look.json.reservations?.[0]?.reservationId === hong, look.text)
    check('조회 안내문에는 좌석·예약번호 없음(JSON reservationId는 유지)', look.json.reservations[0].reservationId === hong && look.json.reservations[0].tables === '1번' && !look.json.message.includes('좌석') && !look.json.message.includes(hong), look.json.message)
    check('조회 안내문도 한글 구어체(숫자·콜론 없음), JSON time·num은 유지',
      look.json.message.includes(spokenDate(tomorrow)) && look.json.message.includes('오후 여섯 시 반') && look.json.message.includes('두 분')
      && look.json.message.includes('확정 상태입니다') && ttsSafe(look.json.message)
      && look.json.reservations[0].time === '18:30' && look.json.reservations[0].num === 2, look.json.message)
    const wrong = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'lookup', name: '홍길동', phone: '010-9999-9999' } })
    check('다른 연락처로는 조회 안 됨(404)', wrong.status === 404)

    const mod = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'modify', name: '홍길동', phone: '010-1111-2222', newTime: '19:00' } })
    check('예약 시간 변경 → 19:00 확정 유지', mod.status === 200 && mod.json.date === tomorrow && mod.json.time === '19:00' && mod.json.status === '확정', mod.text)
    check('변경 안내문에는 좌석·예약번호 없음', mod.json.message.includes('오후 일곱 시') && mod.json.message.includes('확정')
      && ttsSafe(mod.json.message) && mod.json.time === '19:00'
      && !mod.json.message.includes(hong) && !mod.json.message.includes('예약번호') && !mod.json.message.includes('1번') && !mod.json.message.includes('좌석'), mod.json.message)
    const modBig = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'modify', reservationId: hong, newNum: 5 } })
    check('인원 5명으로 변경 → 직원 확인 대기', modBig.status === 200 && modBig.json.status === '대기' && modBig.json.num === 5)
    check('인원 변경 대기 안내문 한글 구어체: 다섯 분·직원 확인 대기', modBig.json.message.includes('다섯 분') && modBig.json.message.includes('직원 확인 대기') && modBig.json.message.includes('아직 확정되지 않았습니다') && ttsSafe(modBig.json.message), modBig.json.message)

    const cancel = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'cancel', name: '홍길동', phone: '010-1111-2222' } })
    check('예약 취소 → 상태 취소', cancel.status === 200 && cancel.json.status === '취소', cancel.text)
    check('취소 안내문에는 예약번호 없음', cancel.json.message.includes('취소되었습니다') && !cancel.json.message.includes(hong) && !cancel.json.message.includes('예약번호'), cancel.json.message)
    check('취소 안내문 한글 구어체: 다섯 분·날짜·숫자 없음', cancel.json.message.includes('다섯 분') && cancel.json.message.includes(spokenDate(tomorrow)) && ttsSafe(cancel.json.message), cancel.json.message)
    check('조회·변경·취소 안내문도 시각 뒤 "인원" 표기(timePeopleSafe)',
      look.json.message.includes('오후 여섯 시 반 인원 두 분') && mod.json.message.includes('오후 일곱 시 인원 두 분')
      && cancel.json.message.includes('인원 다섯 분') && [look, mod, modBig, cancel].every(r => timePeopleSafe(r.json.message)),
      [look.json.message, mod.json.message, cancel.json.message].join(' | '))
    const cancelAgain = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'cancel', name: '홍길동', phone: '010-1111-2222' } })
    check('이미 취소된 예약 재취소는 404', cancelAgain.status === 404)

    const noChange = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'modify', name: '김철수', phone: '010-2222-3333' } })
    check('변경 내용 없는 modify는 400', noChange.status === 400)

    // 이름·연락처가 같은 예약이 여러 건일 때의 조회 안내문도 한글 구어체
    const m1 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '다건손님', phone: '010-8888-9999', date: dayAfter, time: '11:00', num: 2 } })
    const m2 = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '다건손님', phone: '010-8888-9999', date: dayAfter, time: '13:00', num: 2 } })
    const multi = await req(srv.base, 'POST', '/api/kat/cancel-or-modify', { body: { action: 'lookup', name: '다건손님', phone: '010-8888-9999' } })
    check('같은 조건 예약 여러 건 조회: multiple=true + 한글 구어체 안내문(숫자 없음)',
      m1.status === 201 && m2.status === 201 && multi.status === 200 && multi.json.multiple === true && multi.json.count === 2
      && multi.json.message.includes('두 건') && multi.json.message.includes('오전 열한 시') && multi.json.message.includes('오후 한 시')
      && multi.json.message.includes('두 분') && ttsSafe(multi.json.message), multi.json.message)
  }

  console.log('\n[6] 일반 예약 CRUD API')
  {
    const create = await req(srv.base, 'POST', '/api/reservations', { body: { name: '수기손님', phone: '010-1234-5678', date: tomorrow, time: '15:00', num: 2, src: '수기' } })
    check('POST /api/reservations 201', create.status === 201 && create.json.reservation?.name === '수기손님' && create.json.reservation?.status === '확정', create.text)
    const id = create.json.reservation.id
    const patch = await req(srv.base, 'PATCH', `/api/reservations/${id}`, { body: { status: '취소' } })
    check('PATCH /api/reservations/:id 취소', patch.status === 200 && patch.json.reservation?.status === '취소')
    const notFound = await req(srv.base, 'PATCH', '/api/reservations/no-such-id', { body: { num: 3 } })
    check('없는 예약 PATCH 404', notFound.status === 404)
    const list = await req(srv.base, 'GET', `/api/reservations?date=${tomorrow}&all=1`)
    check('GET /api/reservations?date=&all=1 목록', list.status === 200 && Array.isArray(list.json.reservations) && list.json.reservations.some(r => r.id === id))
    const create2 = await req(srv.base, 'POST', '/api/reservations', { body: { name: '삭제손님', phone: '010-4321-8765', date: tomorrow, time: '16:00', num: 2 } })
    const del = await req(srv.base, 'DELETE', `/api/reservations/${create2.json.reservation.id}`)
    check('DELETE /api/reservations/:id 소프트 취소', del.status === 200 && del.json.reservation?.status === '취소')
  }

  console.log('\n[7] KAT 웹훅 · CALL_COMPLETED / RECORDING_COMPLETED / 중복')
  {
    const payload = {
      eventId: 'evt-call-001',
      eventType: 'CALL_COMPLETED',
      timestamp: new Date().toISOString(),
      data: {
        callHistoryId: 'ch-call-001', groupId: 1, channelId: 100, channelDisplayName: '소담식당 예약',
        fromNumber: '010-1111-2222', toNumber: '07052755951', isInbound: true,
        status: 'ANSWERED', tag: 'AI', duration: 96,
        summary: '내일 저녁 6시 30분 2명 예약 문의 — 좌석 확인 안내',
        sttAI: [{ role: 'agent', text: '안녕하세요. 소담식당 AI 상담원입니다.', timestamp: 0.5 }, { role: 'agent', text: '예약 도와드리겠습니다.', timestamp: 12.0 }],
        sttDirect: [{ role: 'customer', text: '내일 저녁 6시 30분에 2명 예약하고 싶어요.', timestamp: 3.2 }],
        recordings: { ai: { url: 'https://storage.example.com/rec-ai.wav', expiresAt: new Date(Date.now() + 3600e3).toISOString(), contentLength: 12345, contentType: 'audio/wav' } },
        startedAt: new Date(Date.now() - 120e3).toISOString(),
        completedAt: new Date().toISOString(),
      },
    }
    const w1 = await req(srv.base, 'POST', '/api/kat/webhook', { body: payload })
    check('CALL_COMPLETED 웹훅 200', w1.status === 200 && w1.json.ok === true && w1.json.callId === 'kat_ch-call-001', w1.text)
    const st = (await req(srv.base, 'GET', '/api/state')).json.state
    const call = st.calls.find(c => c.katCallId === 'ch-call-001')
    check('통화 기록 DB(state) 저장: 제목·요약·길이·발신번호', !!call && call.title === '예약 문의' && call.summary.includes('예약') && call.duration === 96 && call.fromNumber === '010-1111-2222')
    check('통화 대화 로그 변환(상담원 0 / 손님 1)', Array.isArray(call.logs) && call.logs.length === 3 && call.logs[0][0] === 0 && call.logs.some(l => l[0] === 1))
    check('녹취 정보 메타 저장', call.recordings?.ai?.url === 'https://storage.example.com/rec-ai.wav' && call.recordings?.ai?.contentType === 'audio/wav')
    check('웹훅 이벤트 감사 로그 기록', st.katEvents.some(e => e.eventId === 'evt-call-001' && e.eventType === 'CALL_COMPLETED'))

    const w1dup = await req(srv.base, 'POST', '/api/kat/webhook', { body: payload })
    const st2 = (await req(srv.base, 'GET', '/api/state')).json.state
    check('같은 eventId 재전송은 중복 처리 안 함', w1dup.status === 200 && w1dup.json.duplicate === true && st2.calls.filter(c => c.katCallId === 'ch-call-001').length === 1)

    const w2 = await req(srv.base, 'POST', '/api/kat/webhook', { body: {
      eventId: 'evt-call-002', eventType: 'CALL_COMPLETED', timestamp: new Date().toISOString(),
      data: {
        callHistoryId: 'ch-call-002', fromNumber: '010-7777-8888', toNumber: '07052755951', isInbound: true,
        status: 'ANSWERED', tag: 'AI', duration: 61, summary: '유아 의자 요청, 3명 예약 접수 — 직원 확인 필요',
        sttAI: [{ role: 'agent', text: '직원 확인 후 연락드리겠습니다.', timestamp: 1 }],
        sttDirect: [{ role: 'customer', text: '유아 의자 필요해요.', timestamp: 0.4 }],
        startedAt: new Date(Date.now() - 70e3).toISOString(), completedAt: new Date().toISOString(),
      },
    } })
    check('두 번째 통화 웹훅 200', w2.status === 200)
    const st3 = (await req(srv.base, 'GET', '/api/state')).json.state
    const linked = st3.calls.find(c => c.katCallId === 'ch-call-002')
    check('도구로 만든 대기 예약과 통화 기록이 연결(bookingId·review·follow)',
      linked?.bookingId === waitCallBooking.json.reservationId && linked.review === true && linked.follow === true, JSON.stringify({ b: linked?.bookingId, r: linked?.review, f: linked?.follow }))

    const rec = await req(srv.base, 'POST', '/api/kat/webhook', { body: {
      eventId: 'evt-rec-001', eventType: 'RECORDING_COMPLETED', timestamp: new Date().toISOString(),
      data: { callHistoryId: 'ch-call-001', groupId: 1, channelId: 100, status: 'COMPLETED', duration: 96,
        downloadUrl: 'https://api.katcloud.kr/group/1/call-history/ch-call-001/recording',
        recordings: { ai: { url: 'https://storage.example.com/rec-ai.wav', expiresAt: new Date(Date.now() + 3600e3).toISOString(), contentLength: 12345, contentType: 'audio/wav' } } },
    } })
    const st4 = (await req(srv.base, 'GET', '/api/state')).json.state
    const c1 = st4.calls.find(c => c.katCallId === 'ch-call-001')
    check('RECORDING_COMPLETED 로 녹음 다운로드 URL 저장', rec.status === 200 && c1.recordingDownloadUrl?.includes('/recording') && c1.recordingStatus === 'COMPLETED')

    const other = await req(srv.base, 'POST', '/api/kat/webhook', { body: { eventId: 'evt-msg-001', eventType: 'MESSAGE_RECEIVED', timestamp: new Date().toISOString(), data: { content: '안녕하세요' } } })
    check('기타 이벤트도 200 수신·기록', other.status === 200 && (await req(srv.base, 'GET', '/api/kat/events')).json.events.some(e => e.eventId === 'evt-msg-001'))

    const testEmpty = await req(srv.base, 'POST', '/api/kat/webhook', { body: { eventId: 'evt-test-empty', eventType: 'CALL_COMPLETED', timestamp: new Date().toISOString(), isTest: true, data: {} } })
    check('빈 data 시험 웹훅도 200', testEmpty.status === 200 && testEmpty.json.ok === true)
  }

  console.log('\n[7b] 웹 저장 ↔ KAT 전화 동시 저장 충돌 방지 (baseRevision·409·안전 병합)')
  {
    // 1) 웹이 revision R을 읽은 뒤 KAT 전화 예약이 들어와 서버 revision이 R+1이 된 상황
    const before = (await req(srv.base, 'GET', '/api/state')).json
    const baseRev = before.revision
    const staleState = JSON.parse(JSON.stringify(before.state))
    staleState.menu = '들깨 칼국수 12,000원, 수육 한 접시 26,000원'
    const katPhone = await req(srv.base, 'POST', '/api/kat/create-reservation', {
      headers: { 'X-Zerocall-Call-Id': 'ch-race-1' },
      body: { name: '전화예약손님', phone: '010-9090-1010', date: dayAfter, time: '12:30', num: 2 },
    })
    check('그 사이 KAT 전화 예약이 들어와 revision 증가', katPhone.status === 201 && !!katPhone.json.reservationId, katPhone.text)
    const mid = (await req(srv.base, 'GET', '/api/state')).json
    check('서버 revision이 웹이 읽은 기준보다 커짐', mid.revision > baseRev)

    // 2) 웹이 낡은 baseRevision으로 PUT → 409 + 최신 상태(전화 예약 포함), 서버는 변경되지 않음
    const conflict = await req(srv.base, 'PUT', '/api/state', { body: { state: staleState, baseRevision: baseRev } })
    check('낡은 baseRevision 저장은 409 REVISION_CONFLICT', conflict.status === 409 && conflict.json.code === 'REVISION_CONFLICT', conflict.text.slice(0, 200))
    check('409 응답에 최신 revision과 KAT 전화 예약이 담긴 최신 state 포함', conflict.json.revision === mid.revision && conflict.json.state.book.some(b => b.id === katPhone.json.reservationId))
    check('409일 때 서버 상태는 수정되지 않음(메뉴 그대로)', conflict.json.state.menu !== '들깨 칼국수 12,000원, 수육 한 접시 26,000원' && (await req(srv.base, 'GET', '/api/state')).json.revision === mid.revision)

    // 3) 클라이언트가 409의 최신 상태를 받아 자기 수정(menu)만 적용해 재저장 → 둘 다 살아남음
    const merged = JSON.parse(JSON.stringify(conflict.json.state))
    merged.menu = '들깨 칼국수 12,000원, 수육 한 접시 26,000원'
    const retry = await req(srv.base, 'PUT', '/api/state', { body: { state: merged, baseRevision: conflict.json.revision } })
    check('최신 상태 기준 재저장 200', retry.status === 200 && retry.json.revision === mid.revision + 1, retry.text.slice(0, 200))
    const afterRetry = (await req(srv.base, 'GET', '/api/state')).json.state
    check('KAT 전화 예약과 웹 설정 수정이 둘 다 살아남음', afterRetry.book.some(b => b.id === katPhone.json.reservationId) && afterRetry.menu === '들깨 칼국수 12,000원, 수육 한 접시 26,000원')

    // 4) If-Match 헤더로도 같은 보호 동작
    const revNow = (await req(srv.base, 'GET', '/api/state')).json.revision
    const staleIfMatch = await req(srv.base, 'PUT', '/api/state', { body: { state: afterRetry }, headers: { 'If-Match': `"${revNow - 1}"` } })
    check('낡은 If-Match 헤더는 409', staleIfMatch.status === 409 && staleIfMatch.json.code === 'REVISION_CONFLICT')
    const okIfMatch = await req(srv.base, 'PUT', '/api/state', { body: { state: JSON.parse(JSON.stringify(afterRetry)) }, headers: { 'If-Match': `"${revNow}"` } })
    check('현재 revision If-Match는 200', okIfMatch.status === 200 && okIfMatch.json.revision === revNow + 1)

    // 5) 하위 호환: baseRevision 없는 레거시 PUT은 서버의 KAT 예약·통화를 보존하며 병합
    const legacyBase = (await req(srv.base, 'GET', '/api/state')).json.state
    const legacyStale = JSON.parse(JSON.stringify(legacyBase))
    const katLegacy = await req(srv.base, 'POST', '/api/kat/create-reservation', {
      headers: { 'X-Zerocall-Call-Id': 'ch-race-2' },
      body: { name: '레거시확인손님', phone: '010-3030-4040', date: dayAfter, time: '13:30', num: 2 },
    })
    legacyStale.orders.push({ id: 8801, name: '레거시포장', items: [{ item: '만두', num: 1 }], date: tomorrow, time: '15:00', stage: 0, note: '' })
    legacyStale.menu = '들깨 칼국수 11,000원'
    const legacyPut = await req(srv.base, 'PUT', '/api/state', { body: { state: legacyStale } })
    check('baseRevision 없는 레거시 PUT도 200(하위 호환)', legacyPut.status === 200, legacyPut.text.slice(0, 200))
    const legacyState = legacyPut.json.state
    check('레거시 PUT: 서버에만 있던 KAT 전화 예약·통화 기록 보존', legacyState.book.some(b => b.id === katLegacy.json.reservationId) && legacyState.calls.some(c => c.katCallId === 'ch-call-001') && legacyState.calls.some(c => c.katCallId === 'ch-call-002'))
    check('레거시 PUT: 웹이 추가한 주문·설정 수정은 반영', legacyState.orders.some(o => o.id === 8801) && legacyState.menu === '들깨 칼국수 11,000원')
    check('레거시 PUT: katCallId 예약(통화손님)의 예약자 정보도 그대로', legacyState.book.some(b => b.name === '통화손님' && b.katCallId === 'ch-call-002'))

    // 6) 기준 revision이 같으면 웹 UI에서 KAT 예약을 수정(취소)한 것이 의도대로 반영된다
    const cur = (await req(srv.base, 'GET', '/api/state')).json
    const edited = JSON.parse(JSON.stringify(cur.state))
    const target = edited.book.find(b => b.id === katLegacy.json.reservationId)
    target.status = '취소'; target.cancelledAt = new Date().toISOString(); target.updatedAt = new Date().toISOString()
    const editPut = await req(srv.base, 'PUT', '/api/state', { body: { state: edited, baseRevision: cur.revision } })
    check('baseRevision 일치 시 웹의 KAT 예약 수정(취소) 반영', editPut.status === 200 && editPut.json.state.book.find(b => b.id === katLegacy.json.reservationId)?.status === '취소')

    // 7) baseRevision 형식 오류는 400
    const badBase = await req(srv.base, 'PUT', '/api/state', { body: { state: edited, baseRevision: 'abc' } })
    check('baseRevision 형식 오류는 400', badBase.status === 400)

    // 8) 서버의 통화 웹훅 갱신이 웹의 낡은 스냅샷으로 덮이지 않는다(레거시 병합에서 통화 내용은 서버 우선, 웹 확인 플래그만 반영)
    const callSnap = (await req(srv.base, 'GET', '/api/state')).json.state
    const staleCallState = JSON.parse(JSON.stringify(callSnap))
    const c1 = staleCallState.calls.find(c => c.katCallId === 'ch-call-001')
    c1.recordingStatus = 'OLD'; c1.updatedAt = '2000-01-01T00:00:00.000Z'; c1.receivedAt = '2000-01-01T00:00:00.000Z'
    c1.follow = !c1.follow; c1.flagsAt = new Date(Date.now() + 5000).toISOString()
    const flagPut = await req(srv.base, 'PUT', '/api/state', { body: { state: staleCallState } })
    const afterFlag = flagPut.json.state.calls.find(c => c.katCallId === 'ch-call-001')
    check('레거시 병합: 웹이 바꾼 통화 확인 플래그(follow)는 반영, 웹훅 내용(recordingStatus)은 서버 값 유지', flagPut.status === 200 && afterFlag.follow === c1.follow && afterFlag.recordingStatus === 'COMPLETED', JSON.stringify({ follow: afterFlag.follow, rs: afterFlag.recordingStatus }))

    // 9) 레거시 PUT이라도 삭제 의사(deleted)를 명시하면 그 항목만 삭제 반영
    const delBase = (await req(srv.base, 'GET', '/api/state')).json.state
    const delSnap = JSON.parse(JSON.stringify(delBase))
    const delTarget = delSnap.book.find(b => b.id === katPhone.json.reservationId)
    const delPut = await req(srv.base, 'PUT', '/api/state', { body: { state: delSnap, deleted: { bookIds: [delTarget.id] } } })
    check('레거시 병합: 삭제 의사(deleted.bookIds)를 명시한 예약만 삭제 반영, 나머지 KAT 예약은 보존', delPut.status === 200 && !delPut.json.state.book.some(b => b.id === delTarget.id) && delPut.json.state.book.some(b => b.id === katLegacy.json.reservationId))
  }

  console.log('\n[8] GET /api/calls · PATCH /api/calls')
  {
    const calls = await req(srv.base, 'GET', '/api/calls?limit=10')
    check('GET /api/calls 최신 통화 반환', calls.status === 200 && calls.json.calls[0].katCallId === 'ch-call-002', calls.text.slice(0, 200))
    const patch = await req(srv.base, 'PATCH', '/api/calls/kat_ch-call-001', { body: { follow: true } })
    check('PATCH /api/calls/:id follow 변경', patch.status === 200 && patch.json.call?.follow === true)
  }

  console.log('\n[9] JSON 파일 영속성 — 서버 재시작')
  {
    const file = path.join(tmpDir, 'ringtable.json')
    const stat = await fs.stat(file)
    check('data/ringtable.json 생성됨', stat.size > 1000)
    await stopServer(srv.child)
    srv = await startServer({ port, dataDir: tmpDir })
    const st = (await req(srv.base, 'GET', '/api/state')).json.state
    check('재시작 후 예약·통화 기록 유지', st.calls.some(c => c.katCallId === 'ch-call-001') && st.book.some(b => b.name === '김철수') && st.meta?.clientMarker === 'from-browser')
  }

  console.log('\n[10] 웹훅 서명 검증 + 도구 토큰 인증 (별도 서버)')
  {
    const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-smoke2-'))
    const port2 = port + 1
    const s2 = await startServer({ port: port2, dataDir: dir2, env: { KAT_WEBHOOK_SECRET: 'whsec_smoke', KAT_TOOL_TOKEN: 'tool-secret-123' } })
    try {
      const bodyStr = JSON.stringify({ eventId: 'evt-sig-1', eventType: 'CALL_COMPLETED', timestamp: new Date().toISOString(), data: { callHistoryId: 'ch-sig', status: 'ANSWERED', tag: 'AI', summary: '서명 테스트' } })
      const bad = await req(s2.base, 'POST', '/api/kat/webhook', { body: bodyStr, headers: { 'X-Webhook-Timestamp': String(Math.floor(Date.now() / 1000)), 'X-Webhook-Signature': 'v1=deadbeef' } })
      check('서명이 틀리면 401', bad.status === 401)
      const ts = String(Math.floor(Date.now() / 1000))
      const sig = 'v1=' + crypto.createHmac('sha256', 'whsec_smoke').update(`${ts}.`).update(bodyStr).digest('hex')
      const good = await req(s2.base, 'POST', '/api/kat/webhook', { body: bodyStr, headers: { 'X-Webhook-Timestamp': ts, 'X-Webhook-Signature': sig } })
      check('올바른 HMAC 서명은 200', good.status === 200 && good.json.ok === true, good.text)
      const staleTs = String(Math.floor(Date.now() / 1000) - 600)
      const staleSig = 'v1=' + crypto.createHmac('sha256', 'whsec_smoke').update(`${staleTs}.`).update(bodyStr).digest('hex')
      const stale = await req(s2.base, 'POST', '/api/kat/webhook', { body: bodyStr, headers: { 'X-Webhook-Timestamp': staleTs, 'X-Webhook-Signature': staleSig } })
      check('5분 지난 타임스탬프는 401', stale.status === 401)

      const noAuth = await req(s2.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '18:00', num: 2 } })
      check('도구 토큰 없으면 401', noAuth.status === 401)
      const withAuth = await req(s2.base, 'POST', '/api/kat/check-availability', { headers: { Authorization: 'Bearer tool-secret-123' }, body: { date: tomorrow, time: '18:00', num: 2 } })
      check('Bearer 도구 토큰이면 200', withAuth.status === 200 && withAuth.json.ok === true)
      const health = await req(s2.base, 'GET', '/api/health')
      check('health 에 보안 설정 상태 표시', health.json.kat?.webhookSecretConfigured === true && health.json.kat?.toolTokenRequired === true)
    } finally {
      await stopServer(s2.child)
      await fs.rm(dir2, { recursive: true, force: true })
    }
  }
} finally {
  await stopServer(srv.child)
  await fs.rm(tmpDir, { recursive: true, force: true })
}

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failed) {
  console.log('실패 항목:')
  for (const f of failures) console.log(' - ' + f)
  process.exit(1)
}
