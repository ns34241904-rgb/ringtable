// 매장별 로그인·권한·매장 격리·다중 매장 저장소 테스트.
// 실행: node test/auth.mjs
// 주의: AUTH_DISABLED 없이(운영과 같은 인증 필수 모드로) 서버를 띄워 검증한다.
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
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function startServer({ port, dataDir, env = {} }) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      KAT_WEBHOOK_SECRET: '', KAT_TOOL_TOKEN: '',
      PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dataDir, KAT_RECORDINGS_DOWNLOAD: 'false',
      AUTH_DISABLED: '', ADMIN_USERNAME: '', ADMIN_PASSWORD: '', NODE_ENV: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  child.stdout.on('data', d => { log += d })
  child.stderr.on('data', d => { log += d })
  const base = `http://127.0.0.1:${port}`
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`${base}/api/health`)
      if (r.ok) return { child, base, getLog: () => log }
    } catch {}
    await sleep(100)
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

async function req(base, method, urlPath, { body, headers = {}, cookie } = {}) {
  const h = { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers }
  if (cookie) h.Cookie = cookie
  const res = await fetch(base + urlPath, {
    method,
    headers: h,
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  const setCookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : [])
  return { status: res.status, json, text, headers: res.headers, setCookies }
}

// Set-Cookie 에서 rt_session 쿠키를 꺼내 요청용 Cookie 헤더와 원문 토큰을 돌려준다.
function sessionOf(res) {
  const raw = res.setCookies.find(c => c.startsWith('rt_session='))
  if (!raw) return null
  const pair = raw.split(';')[0]
  const token = decodeURIComponent(pair.slice('rt_session='.length))
  return { header: raw, pair, token }
}

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())
const ymdAdd = (ymd, n) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10) }
const tomorrow = ymdAdd(today, 1)

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-auth-'))
let port = 20000 + Math.floor(Math.random() * 2000)
let srv = await startServer({ port: port++, dataDir: tmpDir, env: { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'admin-pass-1234' } })

let adminCookie = null, storeACookie = null, storeBCookie = null
let storeA = null, storeB = null, userA = null, userB = null

try {
  console.log('\n[1] 인증 없는 접근 차단 · 헬스 공개')
  {
    const h = await req(srv.base, 'GET', '/api/health')
    check('GET /api/health 는 로그인 없이 200', h.status === 200 && h.json.ok === true && h.json.auth?.required === true, h.text)
    const st = await req(srv.base, 'GET', '/api/state')
    check('미로그인 GET /api/state 401', st.status === 401, `${st.status} ${st.text.slice(0, 120)}`)
    const put = await req(srv.base, 'PUT', '/api/state', { body: { state: { tables: [{ id: 1, seats: 2, name: '1번' }] }, baseRevision: 0 } })
    check('미로그인 PUT /api/state 401', put.status === 401)
    const rv = await req(srv.base, 'GET', '/api/reservations')
    check('미로그인 GET /api/reservations 401', rv.status === 401)
    const calls = await req(srv.base, 'GET', '/api/calls')
    check('미로그인 GET /api/calls 401', calls.status === 401)
    const me = await req(srv.base, 'GET', '/api/auth/me')
    check('미로그인 GET /api/auth/me 401', me.status === 401)
    const adm = await req(srv.base, 'GET', '/api/admin/stores')
    check('미로그인 GET /api/admin/stores 401', adm.status === 401)
    const page = await req(srv.base, 'GET', '/')
    check('로그인 화면 정적 파일은 로그인 없이 제공(200)', page.status === 200 && page.text.includes('loginForm'), String(page.status))
  }

  console.log('\n[2] 로그인 실패 · 초기 관리자 로그인')
  {
    const bad = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong-password' } })
    check('잘못된 비밀번호 401', bad.status === 401 && !sessionOf(bad), bad.text)
    const missing = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'admin' } })
    check('비밀번호 없음 400', missing.status === 400)
    const unknown = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'nobody', password: 'whatever-123' } })
    check('없는 아이디 401', unknown.status === 401)

    const login = await req(srv.base, 'POST', '/api/auth/login', { headers: { 'X-Forwarded-Proto': 'https' }, body: { username: 'admin', password: 'admin-pass-1234' } })
    const sess = sessionOf(login)
    check('관리자 로그인 200 + user.role=admin', login.status === 200 && login.json.user?.role === 'admin' && login.json.user?.storeId === null, login.text)
    check('로그인 응답에 매장 목록(기본 매장 소담식당)', Array.isArray(login.json.stores) && login.json.stores.length === 1 && login.json.stores[0].id === 'default' && login.json.stores[0].name === '소담식당', JSON.stringify(login.json.stores))
    check('세션 쿠키: HttpOnly · SameSite=Lax · Path=/ · Max-Age', !!sess && /HttpOnly/.test(sess.header) && /SameSite=Lax/.test(sess.header) && /Path=\//.test(sess.header) && /Max-Age=\d+/.test(sess.header), sess?.header)
    check('x-forwarded-proto: https 면 Secure 부여', !!sess && /;\s*Secure/.test(sess.header), sess?.header)
    const httpLogin = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'admin-pass-1234' } })
    const httpSess = sessionOf(httpLogin)
    check('평문 http 로그인은 Secure 없음', !!httpSess && !/Secure/.test(httpSess.header), httpSess?.header)
    adminCookie = httpSess.pair
    const me = await req(srv.base, 'GET', '/api/auth/me', { cookie: adminCookie })
    check('GET /api/auth/me 관리자 반환', me.status === 200 && me.json.user?.username === 'admin' && me.json.user?.role === 'admin')
  }

  console.log('\n[3] 관리자: 매장 생성 · 목록 · 매장 전환 조회')
  {
    const c1 = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '한옥집', username: 'hanok', password: 'hanok-pass-1234', phone: '070-1111-2222' } })
    check('매장 A(한옥집) 생성 201', c1.status === 201 && c1.json.store?.name === '한옥집' && c1.json.user?.role === 'store' && c1.json.user?.storeId === c1.json.store?.id, c1.text)
    storeA = c1.json.store; userA = c1.json.user
    const c2 = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '바다회관', username: 'Badahoe', password: 'badahoe-pass-1234', phone: '070-2222-3333' } })
    check('매장 B(바다회관) 생성 201 · 아이디 소문자 정규화', c2.status === 201 && c2.json.user?.username === 'badahoe' && c2.json.user?.storeId === c2.json.store?.id, c2.text)
    storeB = c2.json.store; userB = c2.json.user
    check('매장 id 는 default 와 다른 고유 id', storeA.id !== 'default' && storeB.id !== 'default' && storeA.id !== storeB.id && storeA.id.startsWith('store_'))

    const dup = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '중복집', username: 'hanok', password: 'another-pass-1234' } })
    check('이미 있는 아이디로 생성 시 409', dup.status === 409, dup.text)
    const weak = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '약한비번', username: 'weakpw', password: '1234' } })
    check('짧은 비밀번호 400', weak.status === 400 && /8자/.test(weak.text), weak.text)
    const badName = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '', username: 'noname', password: 'noname-pass-1234' } })
    check('매장 이름 없음 400', badName.status === 400)
    const badUser = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '이상한아이디', username: '한글아이디', password: 'good-pass-1234' } })
    check('형식에 맞지 않는 아이디 400', badUser.status === 400)
    const dupPhone = await req(srv.base, 'POST', '/api/admin/stores', { cookie: adminCookie, body: { storeName: '전화중복', username: 'dupphone', password: 'good-pass-1234', phone: '070-1111-2222' } })
    check('다른 매장과 같은 전화번호 409', dupPhone.status === 409, dupPhone.text)

    const list = await req(srv.base, 'GET', '/api/admin/stores', { cookie: adminCookie })
    const ids = (list.json?.stores || []).map(s => s.id)
    check('GET /api/admin/stores: 3개 매장(기본·A·B) + 소속 계정', list.status === 200 && ids.length === 3 && list.json.stores.find(s => s.id === storeA.id)?.users?.[0]?.username === 'hanok')
    check('매장 목록 응답에 비밀번호 해시 없음', !/passwordHash|password_hash|scrypt\$/.test(list.text))

    const d0 = await req(srv.base, 'GET', '/api/state', { cookie: adminCookie })
    check('admin 기본 조회는 default 매장(소담식당)', d0.status === 200 && d0.json.storeId === 'default' && d0.json.state?.shop === '소담식당' && d0.json.state.tables.length === 4)
    const a0 = await req(srv.base, 'GET', `/api/state?storeId=${storeA.id}`, { cookie: adminCookie })
    check('admin ?storeId=A 조회: 매장명·기본 테이블 4개 시드', a0.status === 200 && a0.json.state?.shop === '한옥집' && a0.json.state.tables.length === 4, a0.text.slice(0, 200))
    const b0 = await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })
    check('admin ?storeId=B 조회: 매장명 바다회관', b0.status === 200 && b0.json.state?.shop === '바다회관')

    const aState = JSON.parse(JSON.stringify(a0.json.state))
    aState.menu = '한옥집 메뉴: 한정식 15,000원'
    const aPut = await req(srv.base, 'PUT', `/api/state?storeId=${storeA.id}`, { cookie: adminCookie, body: { state: aState, baseRevision: a0.json.revision } })
    check('admin 이 A 매장 저장 200 · revision 증가', aPut.status === 200 && aPut.json.revision === a0.json.revision + 1 && aPut.json.storeId === storeA.id, aPut.text.slice(0, 200))
    const stale = await req(srv.base, 'PUT', `/api/state?storeId=${storeA.id}`, { cookie: adminCookie, body: { state: aState, baseRevision: a0.json.revision } })
    check('A 매장 낙관적 잠금: 낡은 baseRevision 409', stale.status === 409 && stale.json.code === 'REVISION_CONFLICT')
    const b1 = await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })
    const d1 = await req(srv.base, 'GET', '/api/state', { cookie: adminCookie })
    check('A 저장이 B·default 매장에 새지 않음', b1.json.state.menu !== aState.menu && d1.json.state.menu !== aState.menu && !b1.json.state.menu.includes('한옥집'))
    const nf = await req(srv.base, 'GET', '/api/state?storeId=no-such-store', { cookie: adminCookie })
    check('없는 매장 지정 404', nf.status === 404)
  }

  console.log('\n[4] 매장 계정 로그인: 자기 매장만 접근')
  {
    const la = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'hanok-pass-1234' } })
    const sa = sessionOf(la)
    check('storeA(한옥집) 로그인 200 · 접근 매장은 본인 매장 1개', la.status === 200 && la.json.user?.role === 'store' && la.json.user?.storeId === storeA.id && la.json.stores?.length === 1 && la.json.stores[0].id === storeA.id, la.text)
    storeACookie = sa.pair
    const lb = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'badahoe', password: 'badahoe-pass-1234' } })
    storeBCookie = sessionOf(lb)?.pair
    check('storeB(바다회관) 로그인 200', lb.status === 200 && lb.json.user?.storeId === storeB.id)

    const meA = await req(srv.base, 'GET', '/api/auth/me', { cookie: storeACookie })
    check('storeA /api/auth/me: 본인 매장만', meA.status === 200 && meA.json.user?.username === 'hanok' && meA.json.stores.length === 1 && meA.json.stores[0].id === storeA.id)

    const own = await req(srv.base, 'GET', '/api/state', { cookie: storeACookie })
    check('storeA 자기 매장 조회 성공(한옥집·앞서 저장한 메뉴)', own.status === 200 && own.json.state?.shop === '한옥집' && own.json.state.menu === '한옥집 메뉴: 한정식 15,000원')
    const ownState = JSON.parse(JSON.stringify(own.json.state))
    ownState.menu = '한옥집 메뉴(매장 계정 수정)'
    const ownPut = await req(srv.base, 'PUT', '/api/state', { cookie: storeACookie, body: { state: ownState, baseRevision: own.json.revision } })
    check('storeA 자기 매장 저장 성공', ownPut.status === 200 && ownPut.json.revision === own.json.revision + 1 && ownPut.json.storeId === storeA.id)
    const ownAgain = await req(srv.base, 'GET', `/api/state?storeId=${storeA.id}`, { cookie: storeACookie })
    check('storeA 본인 storeId 를 명시해도 200', ownAgain.status === 200 && ownAgain.json.state.menu === '한옥집 메뉴(매장 계정 수정)')

    const peek = await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: storeACookie })
    check('storeA 가 ?storeId=B 로 다른 매장 조회 → 403', peek.status === 403, `${peek.status} ${peek.text.slice(0, 120)}`)
    const before = await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })
    const hackState = JSON.parse(JSON.stringify(before.json.state)); hackState.menu = '침입 메뉴'
    const hack = await req(srv.base, 'PUT', `/api/state?storeId=${storeB.id}`, { cookie: storeACookie, body: { state: hackState, baseRevision: before.json.revision } })
    check('storeA 가 ?storeId=B 로 다른 매장 저장 → 403', hack.status === 403)
    const afterHack = await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })
    check('차단된 저장 시도 후 B 매장 상태 변화 없음', afterHack.json.revision === before.json.revision && afterHack.json.state.menu !== '침입 메뉴')
    const hdr = await req(srv.base, 'GET', '/api/state', { cookie: storeACookie, headers: { 'X-Store-Id': storeB.id } })
    check('storeA 가 X-Store-Id 헤더로 B 지정 → 403', hdr.status === 403, `${hdr.status}`)
    const hdrPut = await req(srv.base, 'PUT', '/api/state', { cookie: storeACookie, headers: { 'X-Store-Id': storeB.id }, body: { state: before.json.state, baseRevision: before.json.revision } })
    check('storeA 가 X-Store-Id 헤더로 B 저장 → 403', hdrPut.status === 403, `${hdrPut.status}`)
    const rv = await req(srv.base, 'GET', `/api/reservations?storeId=${storeB.id}`, { cookie: storeACookie })
    check('storeA 가 ?storeId=B 로 예약 목록 → 403', rv.status === 403)
    const del = await req(srv.base, 'POST', '/api/reservations', { cookie: storeACookie, body: { name: '한옥손님', phone: '010-5555-0001', date: tomorrow, time: '18:00', num: 2 } })
    check('storeA 예약 생성 201', del.status === 201 && del.json.reservation?.name === '한옥손님', del.text.slice(0, 150))
    const aAfter = await req(srv.base, 'GET', '/api/state', { cookie: storeACookie })
    const bAfter = await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })
    const dAfter = await req(srv.base, 'GET', '/api/state', { cookie: adminCookie })
    check('storeA 예약이 A 매장에만 저장됨', aAfter.json.state.book.some(b => b.name === '한옥손님') && !bAfter.json.state.book.some(b => b.name === '한옥손님') && !dAfter.json.state.book.some(b => b.name === '한옥손님'))

    console.log('\n[4b] 매장 계정은 관리자 기능 차단(403)')
    const l = await req(srv.base, 'GET', '/api/admin/stores', { cookie: storeACookie })
    check('storeA GET /api/admin/stores 403', l.status === 403)
    const c = await req(srv.base, 'POST', '/api/admin/stores', { cookie: storeACookie, body: { storeName: '몰래매장', username: 'rogue', password: 'rogue-pass-1234' } })
    check('storeA POST /api/admin/stores 403', c.status === 403)
    const r = await req(srv.base, 'POST', `/api/admin/users/${userB.id}/reset-password`, { cookie: storeACookie, body: { password: 'hacked-pass-1234' } })
    check('storeA 남의 계정 비밀번호 초기화 403', r.status === 403)
    const lb2 = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'badahoe', password: 'badahoe-pass-1234' } })
    check('차단 시도 후 storeB 비밀번호는 그대로', lb2.status === 200)
  }

  console.log('\n[5] 비밀번호 변경(본인) · 초기화(관리자) · 세션 무효화')
  {
    const la2 = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'hanok-pass-1234' } })
    const cookie2 = sessionOf(la2)?.pair
    const wrongCur = await req(srv.base, 'POST', '/api/auth/password', { cookie: storeACookie, body: { currentPassword: 'not-my-password', newPassword: 'hanok-new-pass-5678' } })
    check('현재 비밀번호 틀리면 400(세션 유지)', wrongCur.status === 400 && /현재 비밀번호/.test(wrongCur.text))
    const shortPw = await req(srv.base, 'POST', '/api/auth/password', { cookie: storeACookie, body: { currentPassword: 'hanok-pass-1234', newPassword: 'short' } })
    check('새 비밀번호 8자 미만 400', shortPw.status === 400)
    const chg = await req(srv.base, 'POST', '/api/auth/password', { cookie: storeACookie, body: { currentPassword: 'hanok-pass-1234', newPassword: 'hanok-new-pass-5678' } })
    check('본인 비밀번호 변경 200', chg.status === 200 && chg.json.ok === true, chg.text)
    const curSess = await req(srv.base, 'GET', '/api/state', { cookie: storeACookie })
    check('변경한 현재 세션은 유지', curSess.status === 200)
    const otherSess = await req(srv.base, 'GET', '/api/state', { cookie: cookie2 })
    check('같은 계정의 다른 세션은 무효화(401)', otherSess.status === 401)
    const oldLogin = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'hanok-pass-1234' } })
    check('이전 비밀번호 로그인 401', oldLogin.status === 401)
    const newLogin = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'hanok-new-pass-5678' } })
    check('새 비밀번호 로그인 200', newLogin.status === 200)

    const resetExplicit = await req(srv.base, 'POST', `/api/admin/users/${userA.id}/reset-password`, { cookie: adminCookie, body: { password: 'reset-pass-9999' } })
    check('관리자 비밀번호 초기화(직접 지정) 200', resetExplicit.status === 200 && resetExplicit.json.temporaryPassword === null && resetExplicit.json.username === 'hanok', resetExplicit.text)
    const afterReset = await req(srv.base, 'GET', '/api/state', { cookie: storeACookie })
    check('초기화 후 기존 세션 401', afterReset.status === 401)
    const oldAgain = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'hanok-new-pass-5678' } })
    check('초기화 후 이전 비밀번호 401', oldAgain.status === 401)
    const withReset = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'reset-pass-9999' } })
    check('초기화된 비밀번호로 로그인 200', withReset.status === 200)

    const resetAuto = await req(srv.base, 'POST', `/api/admin/users/${userA.id}/reset-password`, { cookie: adminCookie, body: {} })
    const temp = resetAuto.json?.temporaryPassword
    check('비밀번호 비우면 임시 비밀번호 자동 생성(12자)', resetAuto.status === 200 && typeof temp === 'string' && temp.length === 12)
    const withTemp = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: temp } })
    check('자동 생성 임시 비밀번호로 로그인 200', withTemp.status === 200)
    storeACookie = sessionOf(withTemp)?.pair
    const resetMissing = await req(srv.base, 'POST', '/api/admin/users/usr_nope/reset-password', { cookie: adminCookie, body: {} })
    check('없는 계정 초기화 404', resetMissing.status === 404)
  }

  console.log('\n[6] 로그아웃 · 세션 저장 방식(해시만) · 파일 검사')
  {
    // storeA 현재 비밀번호를 다시 알 수 없으므로 admin 초기화로 새 비밀번호를 정해 로그아웃 검증
    await req(srv.base, 'POST', `/api/admin/users/${userA.id}/reset-password`, { cookie: adminCookie, body: { password: 'logout-test-1234' } })
    const login = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'hanok', password: 'logout-test-1234' } })
    const sess = sessionOf(login)
    const out = await req(srv.base, 'POST', '/api/auth/logout', { cookie: sess.pair })
    check('로그아웃 200 + 쿠키 만료(Max-Age=0)', out.status === 200 && out.setCookies.some(c => c.startsWith('rt_session=;') && /Max-Age=0/.test(c)), JSON.stringify(out.setCookies))
    const after = await req(srv.base, 'GET', '/api/state', { cookie: sess.pair })
    check('로그아웃한 세션 쿠키로 접근 401', after.status === 401)

    // 파일에 저장된 계정·세션 검사
    const file = await fs.readFile(path.join(tmpDir, 'ringtable.json'), 'utf8')
    const data = JSON.parse(file)
    const users = data.users || []
    check('data 파일: users 비밀번호가 평문이 아니라 scrypt 해시', users.length >= 3 && users.every(u => /^scrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/.test(u.passwordHash)))
    const plain = ['admin-pass-1234', 'logout-test-1234', 'hanok-new-pass-5678', 'reset-pass-9999', 'hanok-pass-1234']
    check('data 파일 어디에도 평문 비밀번호 없음', plain.every(p => !file.includes(p)))
    const sessKeys = Object.keys(data.sessions || {})
    check('data 파일: 세션 토큰은 SHA-256 해시(64자 hex)만 저장', sessKeys.length > 0 && sessKeys.every(k => /^[0-9a-f]{64}$/.test(k)) && !file.includes(sess.pair.split('=')[1]))
    check('sessions 는 userId·만료시각만 보관', sessKeys.every(k => data.sessions[k].userId && data.sessions[k].expiresAt))
    // 유출된 해시로 원래 비밀번호를 검증할 수 없는지(scrypt salt 마다 다름)
    const salts = new Set(users.map(u => u.passwordHash.split('$')[1]))
    check('비밀번호 해시마다 랜덤 salt 사용', salts.size === users.length)
  }

  console.log('\n[7] KAT 도구·웹훅: 세션 없이 기본 매장(default) 폴백 + 전화번호 매칭')
  {
    const hookDefault = {
      eventId: 'evt-auth-call-default', eventType: 'CALL_COMPLETED', timestamp: new Date().toISOString(),
      data: { callHistoryId: 'ch-auth-default', fromNumber: '010-1111-0000', toNumber: '07052755951', isInbound: true, status: 'ANSWERED', tag: 'AI', duration: 40, summary: '기본 매장 전화 문의', sttAI: [{ role: 'agent', text: '안녕하세요', timestamp: 0 }], sttDirect: [], startedAt: new Date().toISOString(), completedAt: new Date().toISOString() },
    }
    const wd = await req(srv.base, 'POST', '/api/kat/webhook', { body: hookDefault })
    check('세션 없이 웹훅 수신 200 · storeId=default 폴백', wd.status === 200 && wd.json.ok === true && wd.json.storeId === 'default', wd.text)
    const dState = (await req(srv.base, 'GET', '/api/state', { cookie: adminCookie })).json.state
    const aState = (await req(srv.base, 'GET', `/api/state?storeId=${storeA.id}`, { cookie: adminCookie })).json.state
    const bState = (await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })).json.state
    check('default 웹훅 통화가 default 매장에만 기록', dState.calls.some(c => c.katCallId === 'ch-auth-default') && !aState.calls.some(c => c.katCallId === 'ch-auth-default') && !bState.calls.some(c => c.katCallId === 'ch-auth-default'))

    const toolDefault = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '전화예약손님', phone: '010-7777-8888', date: tomorrow, time: '18:00', num: 2 } })
    check('세션 없이 KAT 도구 create-reservation 201', toolDefault.status === 201 && toolDefault.json.ok === true, toolDefault.text.slice(0, 150))
    const dState2 = (await req(srv.base, 'GET', '/api/state', { cookie: adminCookie })).json.state
    check('도구 예약이 default 매장에 저장', dState2.book.some(b => b.name === '전화예약손님'))

    const toolA = await req(srv.base, 'POST', '/api/kat/create-reservation', { body: { name: '한옥전화손님', phone: '010-2222-3333', date: tomorrow, time: '18:30', num: 2, calledNumber: '070-1111-2222' } })
    check('calledNumber=매장 A 전화번호 → A 매장으로 라우팅 201', toolA.status === 201 && toolA.json.ok === true, toolA.text.slice(0, 150))
    const aState2 = (await req(srv.base, 'GET', `/api/state?storeId=${storeA.id}`, { cookie: adminCookie })).json.state
    const dState3 = (await req(srv.base, 'GET', '/api/state', { cookie: adminCookie })).json.state
    check('전화번호 매칭 예약은 A 매장에만 저장', aState2.book.some(b => b.name === '한옥전화손님') && !dState3.book.some(b => b.name === '한옥전화손님'))

    const hookB = { ...hookDefault, eventId: 'evt-auth-call-b', data: { ...hookDefault.data, callHistoryId: 'ch-auth-b', toNumber: '07022223333', summary: '바다회관 전화' } }
    const wb = await req(srv.base, 'POST', '/api/kat/webhook', { body: hookB })
    check('toNumber=매장 B 전화번호 → B 매장 웹훅 라우팅', wb.status === 200 && wb.json.storeId === storeB.id, wb.text)
    const bState2 = (await req(srv.base, 'GET', `/api/state?storeId=${storeB.id}`, { cookie: adminCookie })).json.state
    check('웹훅 통화가 B 매장에 저장', bState2.calls.some(c => c.katCallId === 'ch-auth-b'))

    const avail = await req(srv.base, 'POST', '/api/kat/check-availability', { body: { date: tomorrow, time: '19:00', num: 2, calledNumber: '07011112222' } })
    check('KAT check-availability 세션 없이 200(A 매장)', avail.status === 200 && avail.json.ok === true, avail.text.slice(0, 150))
  }

  console.log('\n[8] 서버 재시작: 계정·세션·매장 데이터 영속')
  {
    await stopServer(srv.child)
    srv = await startServer({ port: port++, dataDir: tmpDir, env: { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'different-password-1234' } })
    const me = await req(srv.base, 'GET', '/api/auth/me', { cookie: adminCookie })
    check('재시작 후에도 관리자 세션 유효', me.status === 200 && me.json.user?.role === 'admin', me.text.slice(0, 120))
    const list = await req(srv.base, 'GET', '/api/admin/stores', { cookie: adminCookie })
    check('재시작 후 매장·계정 유지(3개)', list.status === 200 && list.json.stores.length === 3)
    const aState = await req(srv.base, 'GET', `/api/state?storeId=${storeA.id}`, { cookie: adminCookie })
    check('재시작 후 매장별 상태 유지(A 매장 메뉴·예약)', aState.json.state.menu === '한옥집 메뉴(매장 계정 수정)' && aState.json.state.book.some(b => b.name === '한옥손님'))
    const login = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'different-password-1234' } })
    check('이미 계정이 있으면 ADMIN_PASSWORD 로 덮어쓰지 않음(바뀐 비번 로그인 401)', login.status === 401)
    const relogin = await req(srv.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'admin-pass-1234' } })
    check('기존 관리자 비밀번호 로그인 유지', relogin.status === 200)
    adminCookie = sessionOf(relogin)?.pair
  }
} finally {
  await stopServer(srv.child)
}

console.log('\n[9] 기존 단일 매장 JSON 자동 마이그레이션')
{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-auth-legacy-'))
  let s = null
  try {
    const legacyState = {
      schema: 1, shop: '옛소담', open: '10:00', close: '22:00', capacity: 10, duration: 90,
      tables: [{ id: 1, seats: 2, name: '1번', pos: 0, group: '창가' }, { id: 2, seats: 4, name: '2번', pos: 1, group: '' }, { id: 3, seats: 4, name: '3번', pos: 2, group: '' }, { id: 4, seats: 6, name: '4번', pos: 3, group: '' }, { id: 5, seats: 2, name: '5번', pos: 4, group: '' }],
      book: [{ id: 'bk_legacy_1', name: '기존손님', phone: '010-0000-0000', date: tomorrow, time: '18:00', num: 2, status: '확정', ids: [1], src: '전화' }],
      calls: [], orders: [], katEvents: [], pendingRecordings: {}, idempotency: {}, seq: { bk: 1, call: 0 },
      meta: { schema: 1, initializedByClient: true, updatedAt: '12:00' },
    }
    const legacy = { revision: 7, updatedAt: '2026-12-01T03:00:00.000Z', state: legacyState, processedEvents: [{ eventId: 'evt-old', eventType: 'CALL_COMPLETED', receivedAt: '2026-12-01T03:00:00.000Z' }] }
    await fs.writeFile(path.join(dir, 'ringtable.json'), JSON.stringify(legacy), 'utf8')
    s = await startServer({ port: port++, dataDir: dir, env: { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'legacy-admin-1234' } })
    const login = await req(s.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'legacy-admin-1234' } })
    const ck = sessionOf(login)?.pair
    check('마이그레이션 후 관리자 로그인 200', login.status === 200 && login.json.stores?.length === 1 && login.json.stores[0].id === 'default' && login.json.stores[0].name === '옛소담', login.text.slice(0, 200))
    const st = await req(s.base, 'GET', '/api/state', { cookie: ck })
    check('기존 데이터가 default 매장으로 보존: 매장명·테이블 5개·예약·revision 7', st.status === 200 && st.json.state.shop === '옛소담' && st.json.state.tables.length === 5 && st.json.state.tables[0].group === '창가' && st.json.state.book.some(b => b.id === 'bk_legacy_1') && st.json.revision === 7, `${st.status} ${st.text.slice(0, 200)}`)
    const disk = JSON.parse(await fs.readFile(path.join(dir, 'ringtable.json'), 'utf8'))
    check('디스크 파일이 다중 매장 형식(schema 2)으로 저장됨', disk.schema === 2 && !!disk.stores?.default && disk.stores.default.state?.shop === '옛소담' && disk.stores.default.revision === 7)
    check('마이그레이션 시 기존 processedEvents 보존', Array.isArray(disk.processedEvents) && disk.processedEvents.some(e => e.eventId === 'evt-old'))
    // KAT 웹훅이 마이그레이션된 default 매장으로 들어가는지
    const w = await req(s.base, 'POST', '/api/kat/webhook', { body: { eventId: 'evt-legacy-new', eventType: 'MESSAGE_RECEIVED', timestamp: new Date().toISOString(), data: { content: '안녕' } } })
    check('마이그레이션된 매장에도 KAT 웹훅 default 폴백 동작', w.status === 200 && w.json.storeId === 'default')
    // 재시작해도 다시 마이그레이션하지 않고 데이터 유지
    await stopServer(s.child); s.child = null
    s = await startServer({ port: port++, dataDir: dir, env: {} })
    const st2 = await req(s.base, 'GET', '/api/state', { cookie: ck })
    check('재시작 후에도 마이그레이션 데이터·세션 유지', st2.status === 200 && st2.json.state.book.some(b => b.id === 'bk_legacy_1'))
  } finally {
    if (s) await stopServer(s.child)
    await fs.rm(dir, { recursive: true, force: true })
  }
}

console.log('\n[10] 안전장치: 프로덕션은 AUTH_DISABLED 무시 · ADMIN_PASSWORD 없으면 계정 미생성')
{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-auth-prod-'))
  let s = null
  try {
    s = await startServer({ port: port++, dataDir: dir, env: { NODE_ENV: 'production', AUTH_DISABLED: '1', ADMIN_PASSWORD: 'prod-admin-pass-1234' } })
    const st = await req(s.base, 'GET', '/api/state')
    check('NODE_ENV=production 에서는 AUTH_DISABLED=1 이어도 미로그인 401', st.status === 401, `${st.status}`)
    const login = await req(s.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'prod-admin-pass-1234' } })
    const sess = sessionOf(login)
    check('프로덕션 로그인 쿠키에 Secure', login.status === 200 && !!sess && /;\s*Secure/.test(sess.header), sess?.header)
    check('프로덕션 health: auth.required=true', (await req(s.base, 'GET', '/api/health')).json.auth?.required === true)
  } finally {
    if (s) await stopServer(s.child)
    await fs.rm(dir, { recursive: true, force: true })
  }
  const dir2 = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-auth-empty-'))
  let s2 = null
  try {
    s2 = await startServer({ port: port++, dataDir: dir2, env: {} })
    check('ADMIN_PASSWORD 없으면 안내 로그만 남기고 계정을 만들지 않음', /등록된 계정이 없습니다/.test(s2.getLog()) && !/ADMIN_PASSWORD 환경변수로 생성했습니다/.test(s2.getLog()), s2.getLog())
    const login = await req(s2.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'admin' } })
    check('계정 없을 때 로그인 401 · 기본 비밀번호 같은 것도 없음', login.status === 401)
    const usersEmpty = (await req(s2.base, 'GET', '/api/health')).json.auth?.users === 0
    check('health users 0', usersEmpty)
  } finally {
    if (s2) await stopServer(s2.child)
    await fs.rm(dir2, { recursive: true, force: true })
  }
}

console.log('\n[11] 로그인 실패 횟수 제한')
{
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ringtable-auth-throttle-'))
  let s = null
  try {
    s = await startServer({ port: port++, dataDir: dir, env: { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'throttle-pass-1234' } })
    let last = null
    for (let i = 0; i < 11; i++) last = await req(s.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong-pass-' + i } })
    check('연속 실패 10회 초과 시 429 잠금', last.status === 429, `${last.status} ${last.text.slice(0, 100)}`)
    const rightPw = await req(s.base, 'POST', '/api/auth/login', { body: { username: 'admin', password: 'throttle-pass-1234' } })
    check('잠금 중에는 올바른 비밀번호도 429', rightPw.status === 429)
  } finally {
    if (s) await stopServer(s.child)
    await fs.rm(dir, { recursive: true, force: true })
  }
}

await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failed) {
  console.log('실패 항목:')
  for (const f of failures) console.log(' - ' + f)
  process.exit(1)
}
