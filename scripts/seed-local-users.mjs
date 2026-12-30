// 로컬 미리보기·스크린샷·개발용 계정 시드 스크립트 (운영 배포에 쓰지 마세요)
// 사용법: node scripts/seed-local-users.mjs   (DATA_DIR 환경변수 또는 기본 data/)
// 환경변수: ADMIN_USERNAME(기본 admin), SEED_ADMIN_PASSWORD, SEED_STORE_PASSWORD
//   비밀번호 환경변수가 없으면 무작위 임시 비밀번호를 만들어 콘솔에 한 번만 출력한다(코드에 하드코딩하지 않음).
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { JsonStore, DEFAULT_STORE_ID, DEFAULT_STORE_NAME } from '../src/store.mjs'
import { hashPassword, newId, generateTempPassword, normalizeUsername, passwordProblem } from '../src/auth.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'))
const store = new JsonStore(DATA_DIR)
await store.init()

const stores0 = await store.listStores()
if (!stores0.some(s => s.id === DEFAULT_STORE_ID)) {
  await store.createStore({ id: DEFAULT_STORE_ID, name: DEFAULT_STORE_NAME, phone: '' })
}

const users = await store.listUsers()
const made = []

if (!users.some(u => u.role === 'admin')) {
  const username = normalizeUsername(process.env.ADMIN_USERNAME || 'admin') || 'admin'
  const pw = process.env.SEED_ADMIN_PASSWORD || generateTempPassword(12)
  const problem = passwordProblem(pw)
  if (problem) throw new Error('SEED_ADMIN_PASSWORD: ' + problem)
  await store.createUser({ id: newId('usr'), username, passwordHash: hashPassword(pw), role: 'admin', storeId: null, createdAt: new Date().toISOString() })
  made.push({ role: 'admin', username, password: pw })
}

const demos = [
  { storeName: '한옥집', username: 'hanok', phone: '070-1111-2222' },
  { storeName: '바다회관', username: 'badahoe', phone: '070-2222-3333' },
]
for (const d of demos) {
  const uname = normalizeUsername(d.username)
  const all = await store.listUsers()
  if (all.some(u => u.username === uname)) continue
  const pw = process.env.SEED_STORE_PASSWORD || generateTempPassword(12)
  const problem = passwordProblem(pw)
  if (problem) throw new Error('SEED_STORE_PASSWORD: ' + problem)
  const existing = (await store.listStores()).find(s => s.name === d.storeName)
  const storeId = existing?.id || newId('store', 4)
  if (!existing) await store.createStore({ id: storeId, name: d.storeName, phone: d.phone })
  await store.createUser({ id: newId('usr'), username: uname, passwordHash: hashPassword(pw), role: 'store', storeId, createdAt: new Date().toISOString() })
  made.push({ role: 'store', storeId, storeName: d.storeName, username: uname, password: pw })
}

if (made.length) {
  console.log(`[seed] 로컬 미리보기 계정을 만들었습니다 (${DATA_DIR}):`)
  for (const o of made) console.log(`  - ${o.role === 'admin' ? '관리자' : `매장(${o.storeName})`} ${o.username} / ${o.password}`)
  console.log('  ※ 임시 비밀번호는 이 출력을 지나면 다시 볼 수 없습니다.')
} else {
  console.log('[seed] 이미 계정이 있어 아무것도 만들지 않았습니다.')
}
