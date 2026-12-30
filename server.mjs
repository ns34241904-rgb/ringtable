// 링테이블 × KAT Cloud 연동 서버
// 실행: node server.mjs
// 환경변수: PORT, DATABASE_URL, DATA_DIR, KAT_WEBHOOK_SECRET, KAT_TOOL_TOKEN,
//           ADMIN_USERNAME, ADMIN_PASSWORD(최초 관리자 계정 부트스트랩), AUTH_DISABLED(로컬 테스트 전용)
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createStore, DEFAULT_STORE_ID } from './src/store.mjs'
import { Repository } from './src/repo.mjs'
import {
  hashPassword, verifyPassword, sha256Hex, newSessionToken, newId, generateTempPassword,
  passwordProblem, normalizeUsername,
} from './src/auth.mjs'
import {
  ApiError, normalizeState, checkAvailability, createReservation, modifyReservation,
  cancelReservation, patchReservation, resolveBooking, findReservations,
  recordCallCompleted, recordRecordingEvent, logKatEvent, namesOf,
} from './src/ringtable.mjs'
import { kstDate, kstTime, dateTextKo, timeTextKo, peopleKo, nativeKo } from './src/time.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const UI_DIR = path.join(__dirname, 'ui')
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'))
const RECORDINGS_DIR = path.join(DATA_DIR, 'recordings')
const PORT = Number(process.env.PORT || 8787)
const HOST = process.env.HOST || '0.0.0.0'
const MAX_JSON = 1024 * 1024
const MAX_WEBHOOK = 5 * 1024 * 1024

const store = createStore({ ...process.env, DATA_DIR })
const repo = new Repository(store)
let warnedNoSecret = false

// ---------------- 인증 설정 ----------------

// AUTH_DISABLED=1 은 로컬 테스트(smoke/ui-sync 등) 전용. 운영(NODE_ENV=production)에서는 무시하고 항상 인증을 요구한다.
const AUTH_DISABLED = process.env.AUTH_DISABLED === '1' && process.env.NODE_ENV !== 'production'
const SESSION_COOKIE = 'rt_session'
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const SESSION_MAX_AGE_SEC = Math.floor(SESSION_TTL_MS / 1000)
const LOCAL_ADMIN = Object.freeze({ id: 'local-admin', username: 'admin', role: 'admin', storeId: null, createdAt: null })

// ---------------- HTTP helpers ----------------

function json(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Kat-Tool-Token, If-Match, X-Store-Id',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Expose-Headers': 'ETag',
    ...extraHeaders,
  })
  res.end(body)
}

function text(res, status, body, contentType = 'text/plain; charset=utf-8') {
  const buf = Buffer.from(body)
  res.writeHead(status, { 'Content-Type': contentType, 'Content-Length': buf.length, 'Cache-Control': 'no-store' })
  res.end(buf)
}

async function readRaw(req, maxBytes) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new ApiError(413, '요청 본문이 너무 큽니다.')
    chunks.push(chunk)
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0)
}

async function readJson(req, maxBytes = MAX_JSON) {
  const raw = await readRaw(req, maxBytes)
  if (!raw.length) return {}
  try {
    return JSON.parse(raw.toString('utf8'))
  } catch {
    throw new ApiError(400, 'JSON 본문을 해석할 수 없습니다.')
  }
}

// ---------------- 인증·권한 헬퍼 ----------------

function parseCookies(req) {
  const out = {}
  const raw = String(req.headers.cookie || '')
  for (const part of raw.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    if (!k) continue
    const v = part.slice(i + 1).trim()
    try { out[k] = decodeURIComponent(v) } catch { out[k] = v }
  }
  return out
}

function isSecureRequest(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase()
  return process.env.NODE_ENV === 'production' || proto === 'https'
}

function sessionCookie(req, token, maxAgeSec) {
  const parts = [`${SESSION_COOKIE}=${encodeURIComponent(token)}`, 'HttpOnly', 'SameSite=Lax', 'Path=/', `Max-Age=${maxAgeSec}`]
  if (isSecureRequest(req)) parts.push('Secure')
  return parts.join('; ')
}

function publicUser(u) {
  if (!u) return null
  return { id: u.id, username: u.username, role: u.role, storeId: u.storeId ?? null, createdAt: u.createdAt || null }
}

function publicStore(s) {
  return { id: s.id, name: s.name || '', phone: s.phone || '', createdAt: s.createdAt || null, revision: s.revision ?? 0, updatedAt: s.updatedAt || null }
}

async function currentAuth(req) {
  if (AUTH_DISABLED) return { user: LOCAL_ADMIN, tokenHash: null }
  const token = parseCookies(req)[SESSION_COOKIE]
  if (!token) return null
  const tokenHash = sha256Hex(token)
  const sess = await store.getSession(tokenHash)
  if (!sess) return null
  if (!sess.expiresAt || Date.parse(sess.expiresAt) <= Date.now()) {
    await store.deleteSession(tokenHash)
    return null
  }
  const user = await store.findUserById(sess.userId)
  if (!user) return null
  return { user, tokenHash }
}

async function requireUser(req) {
  const auth = await currentAuth(req)
  if (!auth) throw new ApiError(401, '로그인이 필요합니다.')
  return auth
}

async function requireAdmin(req) {
  const auth = await requireUser(req)
  if (!auth.user || auth.user.role !== 'admin') throw new ApiError(403, '관리자 권한이 필요합니다.')
  return auth
}

async function accessibleStores(user) {
  const all = await repo.listStores()
  if (user.role === 'admin') return all.map(publicStore)
  const own = all.find(s => s.id === user.storeId)
  return own ? [publicStore(own)] : []
}

// 매장 데이터 API(세션 인증)용: 요청한 매장을 해석하고 권한을 검사한다.
async function resolveStoreId(req, url, auth) {
  const { user } = auth
  const headerVal = req.headers['x-store-id']
  const requested = String(url.searchParams.get('storeId') || (typeof headerVal === 'string' ? headerVal : '') || '').trim()
  const all = await repo.listStores()
  if (user.role !== 'admin') {
    if (requested && requested !== user.storeId) throw new ApiError(403, '이 매장의 데이터에 접근할 권한이 없습니다.')
    if (!user.storeId) throw new ApiError(403, '매장이 연결되지 않은 계정입니다.')
    if (!all.some(s => s.id === user.storeId)) throw new ApiError(404, '매장을 찾을 수 없습니다.')
    return user.storeId
  }
  let sid = requested
  if (!sid) sid = all.some(s => s.id === DEFAULT_STORE_ID) ? DEFAULT_STORE_ID : (all[0]?.id || DEFAULT_STORE_ID)
  if (!all.some(s => s.id === sid)) throw new ApiError(404, '매장을 찾을 수 없습니다.')
  return sid
}

// KAT 전화/웹훅은 세션 쿠키가 없으므로 요청 안의 매장 식별자(storeId/calledNumber/to/groupId 등)를
// stores[].phone 과 대조해 매장을 찾고, 없으면 기본 매장(default)으로 폴백한다.
function phoneDigits(v) {
  return String(v ?? '').replace(/\D/g, '')
}
function phoneMatches(storePhone, candidate) {
  const a = phoneDigits(storePhone)
  const b = phoneDigits(candidate)
  if (!a || !b) return false
  if (a === b) return true
  return a.length >= 10 && b.length >= 10 && a.slice(-10) === b.slice(-10)
}

async function resolveKatStoreId(url, ...probes) {
  const all = await repo.listStores()
  const ids = new Set(all.map(s => s.id))
  const pick = (obj, keys) => keys.flatMap(k => (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') ? [obj[k]] : [])
  const explicit = [...pick(null, []), ...probes.flatMap(p => pick(p, ['storeId', 'store_id']))]
  if (url) explicit.push(url.searchParams.get('storeId'))
  for (const raw of explicit) {
    if (raw === undefined || raw === null || raw === '') continue
    const id = String(raw)
    if (ids.has(id)) return id
  }
  const phoneKeys = ['calledNumber', 'called_number', 'toNumber', 'to_number', 'to', 'groupId', 'group_id', 'phoneNumber', 'phone_number', 'storePhone', 'phone']
  const candidates = [...probes.flatMap(p => pick(p, phoneKeys))]
  if (url) candidates.push(url.searchParams.get('calledNumber'), url.searchParams.get('to'), url.searchParams.get('groupId'))
  for (const c of candidates) {
    const hit = all.find(s => phoneMatches(s.phone, c))
    if (hit) return hit.id
  }
  if (ids.has(DEFAULT_STORE_ID)) return DEFAULT_STORE_ID
  return all[0]?.id || DEFAULT_STORE_ID
}

function requireToolAuth(req) {
  const token = process.env.KAT_TOOL_TOKEN
  if (!token) return
  const auth = String(req.headers.authorization || '')
  const given = auth.startsWith('Bearer ') ? auth.slice(7).trim() : String(req.headers['x-kat-tool-token'] || '')
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new ApiError(401, '도구 인증 토큰이 올바르지 않습니다.')
  }
}

function verifyKatSignature(rawBody, timestamp, signature, secret) {
  if (!timestamp || !signature) return false
  const ts = Number(timestamp)
  if (!Number.isInteger(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false
  const expected = 'v1=' + crypto.createHmac('sha256', secret)
    .update(`${timestamp}.`).update(rawBody).digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(signature)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function idemKey(req) {
  const k = req.headers['idempotency-key']
  return typeof k === 'string' && k.length > 0 && k.length <= 200 ? k : null
}

function rememberIdempotency(state, key, statusCode, response) {
  if (!key) return
  state.idempotency = state.idempotency || {}
  state.idempotency[key] = { statusCode, body: JSON.parse(JSON.stringify(response)), at: Date.now() }
  const entries = Object.entries(state.idempotency)
  if (entries.length > 100) {
    entries.sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
    for (const [k] of entries.slice(0, entries.length - 100)) delete state.idempotency[k]
  }
}

function reservationView(state, b, index) {
  return { ...b, index, tables: namesOf(state, b) }
}

// PUT /api/state 의 기준 revision 해석: If-Match 헤더 > body.baseRevision > body.meta.revision > state.meta.revision
function parseRevisionValue(v) {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v)
  const s = String(v).trim().replace(/^W\//, '').replace(/^"|"$/g, '')
  if (s === '' || s === '*') return undefined
  if (!/^-?\d+$/.test(s)) throw new ApiError(400, 'baseRevision(또는 If-Match)은 0 이상의 정수여야 합니다.')
  return Number(s)
}

function parseBaseRevision(req, body, incomingRaw) {
  const ifMatch = req.headers['if-match']
  if (typeof ifMatch === 'string' && ifMatch.trim()) {
    const v = parseRevisionValue(ifMatch)
    if (v !== undefined) return v
  }
  const wrapped = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  const candidates = [
    wrapped.baseRevision,
    wrapped.meta && typeof wrapped.meta === 'object' ? wrapped.meta.revision : undefined,
    incomingRaw && typeof incomingRaw === 'object' && incomingRaw.meta && typeof incomingRaw.meta === 'object' ? incomingRaw.meta.revision : undefined,
  ]
  for (const c of candidates) {
    const v = parseRevisionValue(c)
    if (v !== undefined) return v
  }
  return undefined
}

// ---------------- KAT 웹훅 ----------------

async function downloadRecordings(callHistoryId, storeId = DEFAULT_STORE_ID) {
  if (process.env.KAT_RECORDINGS_DOWNLOAD === 'false') return
  const rep = repo.forStore(storeId)
  const { state } = await rep.read()
  const call = state.calls.find(c => c.katCallId === callHistoryId)
  const recs = call?.recordings
  if (!recs || typeof recs !== 'object') return
  await fs.mkdir(RECORDINGS_DIR, { recursive: true })
  for (const [kind, info] of Object.entries(recs)) {
    if (!info?.url || info.localFile) continue
    try {
      const resp = await fetch(info.url, { signal: AbortSignal.timeout(20000) })
      if (!resp.ok) continue
      const buf = Buffer.from(await resp.arrayBuffer())
      if (!buf.length || buf.length > 30 * 1024 * 1024) continue
      const ct = String(info.contentType || resp.headers.get('content-type') || '')
      const ext = /mpeg|mp3/.test(ct) ? 'mp3' : /ogg/.test(ct) ? 'ogg' : /mp4|m4a/.test(ct) ? 'm4a' : /webm/.test(ct) ? 'webm' : 'wav'
      const safeId = String(callHistoryId).replace(/[^a-zA-Z0-9_-]/g, '_')
      const filename = `${safeId}-${kind}.${ext}`
      await fs.writeFile(path.join(RECORDINGS_DIR, filename), buf)
      await rep.mutate(st => {
        const c = st.calls.find(x => x.katCallId === callHistoryId)
        if (!c) return { changed: false }
        c.localRecording = `/recordings/${filename}`
        if (c.recordings?.[kind]) c.recordings[kind].localFile = filename
        return { changed: true }
      })
    } catch (err) {
      console.warn('[recording] 내려받기 실패:', kind, err.message)
    }
  }
}

async function handleKatWebhook(req, res, url) {
  const raw = await readRaw(req, MAX_WEBHOOK)
  const signature = req.headers['x-webhook-signature']
  const timestamp = req.headers['x-webhook-timestamp']
  const secrets = [process.env.KAT_WEBHOOK_SECRET, process.env.KAT_WEBHOOK_SECRET_PREVIOUS].filter(Boolean)
  if (secrets.length) {
    const ok = secrets.some(secret => verifyKatSignature(raw, timestamp, signature, secret))
    if (!ok) return json(res, 401, { ok: false, error: 'invalid signature' })
  } else {
    if (!warnedNoSecret) {
      warnedNoSecret = true
      console.warn('[webhook] KAT_WEBHOOK_SECRET 미설정 — 서명 검증 없이 수신합니다(로컬 테스트용). 운영에서는 반드시 설정하세요.')
    }
  }

  let event
  try {
    event = JSON.parse(raw.toString('utf8'))
  } catch {
    return json(res, 400, { ok: false, error: 'invalid json' })
  }
  const eventType = String(event.eventType || '')
  const eventId = event.eventId ? String(event.eventId) : null
  const data = event.data && typeof event.data === 'object' ? event.data : {}

  if (eventId && await store.hasEvent(eventId)) {
    return json(res, 200, { ok: true, duplicate: true, eventId, eventType })
  }

  const nowMs = Date.now()
  // 매장 식별자(storeId/calledNumber/to/groupId 등) 또는 stores[].phone 매칭 → 없으면 default
  const storeId = await resolveKatStoreId(url, event, data)
  const rep = repo.forStore(storeId)
  let result = null
  try {
    result = await rep.mutate(state => {
      logKatEvent(state, event, nowMs)
      let value = null
      if (eventType === 'CALL_COMPLETED') {
        value = recordCallCompleted(state, data, event, nowMs)
      } else if (eventType === 'RECORDING_COMPLETED' || eventType === 'RECORDING_FAILED') {
        value = recordRecordingEvent(state, data, eventType, nowMs)
      }
      return { changed: true, value }
    })
    if (eventId) await store.addEvent(eventId, eventType, event)
  } catch (err) {
    console.error('[webhook] 처리 실패:', err)
    return json(res, 500, { ok: false, error: 'webhook 처리 실패' })
  }

  const callHistoryId = data.callHistoryId ? String(data.callHistoryId) : null
  json(res, 200, {
    ok: true, received: true, eventId, eventType, storeId,
    callId: result?.id || null,
    hasRecording: !!(result?.recordings || (eventType === 'RECORDING_COMPLETED' && data.recordings)),
  })
  if (callHistoryId && (eventType === 'CALL_COMPLETED' || eventType === 'RECORDING_COMPLETED')) {
    void downloadRecordings(callHistoryId, storeId).catch(err => console.warn('[recording]', err.message))
  }
}

// ---------------- KAT 에이전트 도구 ----------------

async function handleCheckAvailability(req, res, url) {
  requireToolAuth(req)
  const body = await readJson(req)
  const storeId = await resolveKatStoreId(url, body, body?.data)
  const rep = repo.forStore(storeId)
  const { state } = await rep.read()
  const result = checkAvailability(state, body, Date.now())
  return json(res, 200, result)
}

async function handleCreateReservation(req, res, url) {
  requireToolAuth(req)
  const key = idemKey(req)
  const body = await readJson(req)
  const storeId = await resolveKatStoreId(url, body, body?.data)
  const rep = repo.forStore(storeId)
  if (key) {
    const { state } = await rep.read()
    const hit = state.idempotency?.[key]
    if (hit) return json(res, hit.statusCode || 200, hit.body)
  }
  const katCallId = String(req.headers['x-zerocall-call-id'] || req.headers['x-kat-call-id'] || '').trim() || null
  const out = await rep.mutate(state => {
    if (key && state.idempotency?.[key]) return { changed: false, value: state.idempotency[key] }
    const result = createReservation(state, body, { source: 'KAT', requirePhone: true, katCallId, nowMs: Date.now() })
    const response = {
      ok: true,
      status: result.status,
      reservationId: result.reservation.id,
      name: result.reservation.name,
      date: result.reservation.date,
      time: result.reservation.time,
      num: result.reservation.num,
      tables: result.tables,
      requiresStaff: result.requiresStaff,
      note: result.reservation.note || '',
      message: result.message,
    }
    rememberIdempotency(state, key, 201, response)
    return { changed: true, value: { statusCode: 201, body: response } }
  })
  return json(res, 201, out.body)
}

async function handleCancelOrModify(req, res, url) {
  requireToolAuth(req)
  const key = idemKey(req)
  const body = await readJson(req)
  const storeId = await resolveKatStoreId(url, body, body?.data)
  const rep = repo.forStore(storeId)
  if (key) {
    const { state } = await rep.read()
    const hit = state.idempotency?.[key]
    if (hit) return json(res, hit.statusCode || 200, hit.body)
  }
  const katCallId = String(req.headers['x-zerocall-call-id'] || req.headers['x-kat-call-id'] || '').trim() || null
  let action = String(body.action || '').trim().toLowerCase()
  if (!action) {
    action = ['newDate', 'newTime', 'newNum', 'newNote'].some(k => body[k] !== undefined) ? 'modify' : body.cancel ? 'cancel' : 'lookup'
  }
  if (!['lookup', 'modify', 'cancel'].includes(action)) {
    throw new ApiError(400, 'action은 lookup(조회), modify(변경), cancel(취소) 중 하나여야 합니다.')
  }

  if (action === 'lookup') {
    const { state } = await rep.read()
    const matches = findReservations(state, body)
    if (!matches.length) {
      const notFound = {
        ok: false, code: 'NOT_FOUND', found: false,
        message: '조건에 맞는 기존 예약을 찾지 못했습니다. 예약자 성함·연락처·예약 날짜·시간을 다시 확인해 주세요.',
      }
      // 조회 실패는 상태를 바꾸지 않는다
      return json(res, 404, notFound)
    }
    const reservations = matches.map(m => ({
      reservationId: m.booking.id, name: m.booking.name, phone: m.booking.phone || null,
      date: m.booking.date, time: m.booking.time, num: m.booking.num, status: m.booking.status,
      note: m.booking.note || '', tables: namesOf(state, m.booking),
    }))
    const response = {
      ok: true, found: true, count: reservations.length, multiple: reservations.length > 1,
      reservations,
      message: reservations.length > 1
        ? `같은 조건의 예약이 ${nativeKo(reservations.length)} 건 있습니다. 날짜와 시간을 확인해 주세요. ${reservations.map(r => `${dateTextKo(r.date)} ${timeTextKo(r.time)} 인원 ${peopleKo(r.num)}, ${r.status}`).join('. ')}.`
        : `${reservations[0].name}님의 예약을 찾았습니다. ${dateTextKo(reservations[0].date)} ${timeTextKo(reservations[0].time)} 인원 ${peopleKo(reservations[0].num)}, ${reservations[0].status} 상태입니다.`,
    }
    if (key) {
      const saved = await rep.mutate(state => {
        if (state.idempotency?.[key]) return { changed: false, value: state.idempotency[key] }
        rememberIdempotency(state, key, 200, response)
        return { changed: true, value: { statusCode: 200, body: response } }
      })
      return json(res, 200, saved.body)
    }
    return json(res, 200, response)
  }

  const out = await rep.mutate(state => {
    if (key && state.idempotency?.[key]) return { changed: false, value: state.idempotency[key] }
    let result
    if (action === 'cancel') {
      result = cancelReservation(state, body, { nowMs: Date.now(), katCallId })
    } else {
      result = modifyReservation(state, body, { nowMs: Date.now(), katCallId, requireChanges: true })
    }
    const response = {
      ok: true,
      action,
      status: result.status,
      reservationId: result.reservation.id,
      name: result.reservation.name,
      date: result.reservation.date,
      time: result.reservation.time,
      num: result.reservation.num,
      tables: result.tables || (result.reservation.ids || []).map(id => state.tables.find(t => t.id === id)?.name).filter(Boolean),
      note: result.reservation.note || '',
      message: result.message,
    }
    rememberIdempotency(state, key, 200, response)
    return { changed: true, value: { statusCode: 200, body: response } }
  })
  return json(res, 200, out.body)
}

// ---------------- 인증 API ----------------

const loginFailures = new Map() // key: ip|username → { count, firstAt }
const LOGIN_FAIL_LIMIT = 10
const LOGIN_FAIL_WINDOW_MS = 10 * 60 * 1000

function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  return xff || req.socket?.remoteAddress || 'unknown'
}

function loginKey(req, username) {
  return `${clientIp(req)}|${username}`
}

function loginBlocked(key) {
  const rec = loginFailures.get(key)
  if (!rec) return false
  if (Date.now() - rec.firstAt > LOGIN_FAIL_WINDOW_MS) { loginFailures.delete(key); return false }
  return rec.count >= LOGIN_FAIL_LIMIT
}

function recordLoginFailure(key) {
  const rec = loginFailures.get(key)
  if (!rec || Date.now() - rec.firstAt > LOGIN_FAIL_WINDOW_MS) loginFailures.set(key, { count: 1, firstAt: Date.now() })
  else rec.count += 1
  if (loginFailures.size > 5000) {
    const cutoff = Date.now() - LOGIN_FAIL_WINDOW_MS
    for (const [k, v] of loginFailures) if (v.firstAt < cutoff) loginFailures.delete(k)
  }
}

async function handleLogin(req, res) {
  if (AUTH_DISABLED) {
    return json(res, 400, { ok: false, error: '로컬 테스트 모드(AUTH_DISABLED)에서는 로그인이 필요하지 않습니다.' })
  }
  const body = await readJson(req)
  const username = normalizeUsername(body.username)
  const password = typeof body.password === 'string' ? body.password : ''
  if (!username || !password) return json(res, 400, { ok: false, error: '아이디와 비밀번호를 모두 입력해 주세요.' })
  const key = loginKey(req, username)
  if (loginBlocked(key)) {
    return json(res, 429, { ok: false, error: '로그인 시도가 너무 많습니다. 10분 후 다시 시도해 주세요.' })
  }
  const user = await store.findUserByUsername(username)
  const ok = user ? verifyPassword(password, user.passwordHash) : false
  if (!user || !ok) {
    recordLoginFailure(key)
    return json(res, 401, { ok: false, error: '아이디 또는 비밀번호가 올바르지 않습니다.' })
  }
  loginFailures.delete(key)
  const token = newSessionToken()
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString()
  await store.createSession({ tokenHash: sha256Hex(token), userId: user.id, expiresAt })
  return json(res, 200, {
    ok: true,
    user: publicUser(user),
    stores: await accessibleStores(user),
  }, { 'Set-Cookie': sessionCookie(req, token, SESSION_MAX_AGE_SEC) })
}

async function handleLogout(req, res) {
  if (!AUTH_DISABLED) {
    const token = parseCookies(req)[SESSION_COOKIE]
    if (token) await store.deleteSession(sha256Hex(token))
  }
  return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) })
}

async function handleMe(req, res) {
  const auth = await currentAuth(req)
  if (!auth) return json(res, 401, { ok: false, error: '로그인이 필요합니다.' })
  return json(res, 200, {
    ok: true,
    user: publicUser(auth.user),
    stores: await accessibleStores(auth.user),
    authDisabled: AUTH_DISABLED,
  })
}

async function handleChangePassword(req, res) {
  if (AUTH_DISABLED) return json(res, 400, { ok: false, error: '로컬 테스트 모드에서는 비밀번호를 변경할 수 없습니다.' })
  const auth = await requireUser(req)
  const body = await readJson(req)
  const current = typeof body.currentPassword === 'string' ? body.currentPassword : ''
  const next = typeof body.newPassword === 'string' ? body.newPassword : ''
  const user = await store.findUserById(auth.user.id)
  if (!user || !verifyPassword(current, user.passwordHash)) {
    // 401 대신 400: 프론트엔드가 세션 만료(401)로 오인해 로그아웃하지 않도록
    return json(res, 400, { ok: false, error: '현재 비밀번호가 올바르지 않습니다.' })
  }
  const problem = passwordProblem(next)
  if (problem) return json(res, 400, { ok: false, error: problem })
  if (current === next) return json(res, 400, { ok: false, error: '새 비밀번호는 현재 비밀번호와 달라야 합니다.' })
  await store.updateUserPassword(user.id, hashPassword(next))
  await store.deleteSessionsForUser(user.id, auth.tokenHash) // 현재 세션만 유지
  return json(res, 200, { ok: true })
}

// ---------------- 관리자 API ----------------

async function handleAdminListStores(req, res) {
  await requireAdmin(req)
  const stores = await repo.listStores()
  const users = await store.listUsers()
  const storesOut = stores.map(s => ({
    ...publicStore(s),
    users: users.filter(u => u.storeId === s.id).map(u => ({ id: u.id, username: u.username, role: u.role, createdAt: u.createdAt })),
  }))
  const admins = users.filter(u => u.role === 'admin').map(u => ({ id: u.id, username: u.username, role: u.role, createdAt: u.createdAt }))
  return json(res, 200, { ok: true, stores: storesOut, admins })
}

async function handleAdminCreateStore(req, res) {
  await requireAdmin(req)
  const body = await readJson(req)
  const storeName = String(body.storeName || '').trim()
  const username = normalizeUsername(body.username)
  const password = typeof body.password === 'string' ? body.password : ''
  const phone = String(body.phone || '').trim()
  if (!storeName || storeName.length > 60) return json(res, 400, { ok: false, error: '매장 이름을 1~60자로 입력해 주세요.' })
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) return json(res, 400, { ok: false, error: '아이디는 영문 소문자·숫자·._- 로 3~30자여야 합니다.' })
  const problem = passwordProblem(password)
  if (problem) return json(res, 400, { ok: false, error: problem })
  if (phone && phoneDigits(phone).length < 8) return json(res, 400, { ok: false, error: '전화번호 형식을 확인해 주세요.' })
  if (await store.findUserByUsername(username)) return json(res, 409, { ok: false, error: '이미 사용 중인 아이디입니다.' })
  if (phone) {
    const all = await repo.listStores()
    if (all.some(s => s.phone && phoneMatches(s.phone, phone))) {
      return json(res, 409, { ok: false, error: '이미 다른 매장에 등록된 전화번호입니다.' })
    }
  }
  const storeId = newId('store', 4)
  const meta = await repo.createStore({ id: storeId, name: storeName, phone })
  if (!meta) return json(res, 409, { ok: false, error: '매장을 만들지 못했습니다. 다시 시도해 주세요.' })
  const user = await store.createUser({
    id: newId('usr', 6), username, passwordHash: hashPassword(password), role: 'store', storeId, createdAt: new Date().toISOString(),
  })
  if (!user) return json(res, 409, { ok: false, error: '이미 사용 중인 아이디입니다.' })
  return json(res, 201, { ok: true, store: publicStore(meta), user: publicUser(user) })
}

async function handleAdminResetPassword(req, res, userId) {
  await requireAdmin(req)
  const user = await store.findUserById(userId)
  if (!user) return json(res, 404, { ok: false, error: '계정을 찾을 수 없습니다.' })
  const body = await readJson(req)
  let pwd = typeof body.password === 'string' ? body.password : ''
  let generated = false
  if (!pwd) {
    pwd = generateTempPassword(12)
    generated = true
  } else {
    const problem = passwordProblem(pwd)
    if (problem) return json(res, 400, { ok: false, error: problem })
  }
  await store.updateUserPassword(user.id, hashPassword(pwd))
  await store.deleteSessionsForUser(user.id, null) // 기존 세션 모두 무효화
  return json(res, 200, {
    ok: true, userId: user.id, username: user.username,
    temporaryPassword: generated ? pwd : null,
  })
}

// ---------------- 일반 API ----------------

async function handleApi(req, res, url) {
  const p = url.pathname
  const method = req.method || 'GET'

  if (p === '/api/health' && method === 'GET') {
    const stores = await repo.listStores()
    const defaultId = stores.some(s => s.id === DEFAULT_STORE_ID) ? DEFAULT_STORE_ID : (stores[0]?.id || DEFAULT_STORE_ID)
    const { state, revision } = await repo.read(defaultId)
    return json(res, 200, {
      ok: true, status: 'ok', service: 'ringtable-app',
      storage: store.kind, revision, shop: state.shop,
      time: new Date().toISOString(), kst: `${kstDate()} ${kstTime()}`,
      uptimeSec: Math.round(process.uptime()),
      auth: { required: !AUTH_DISABLED, stores: stores.length, users: (await store.listUsers()).length },
      kat: {
        webhookSecretConfigured: !!process.env.KAT_WEBHOOK_SECRET,
        toolTokenRequired: !!process.env.KAT_TOOL_TOKEN,
      },
    })
  }

  // ---- 인증(공개) ----
  if (p === '/api/auth/login') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleLogin(req, res)
  }
  if (p === '/api/auth/logout') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleLogout(req, res)
  }
  if (p === '/api/auth/me') {
    if (method !== 'GET') throw new ApiError(405, 'Method Not Allowed')
    return handleMe(req, res)
  }
  if (p === '/api/auth/password') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleChangePassword(req, res)
  }

  // ---- 관리자 전용 ----
  if (p === '/api/admin/stores') {
    if (method === 'GET') return handleAdminListStores(req, res)
    if (method === 'POST') return handleAdminCreateStore(req, res)
    throw new ApiError(405, 'Method Not Allowed')
  }
  const resetMatch = p.match(/^\/api\/admin\/users\/([^/]+)\/reset-password$/)
  if (resetMatch) {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleAdminResetPassword(req, res, decodeURIComponent(resetMatch[1]))
  }

  // ---- KAT 에이전트 도구·웹훅: 세션 쿠키가 없으므로 KAT_WEBHOOK_SECRET / KAT_TOOL_TOKEN 으로 인증 ----
  if (p === '/api/kat/check-availability') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleCheckAvailability(req, res, url)
  }
  if (p === '/api/kat/create-reservation') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleCreateReservation(req, res, url)
  }
  if (p === '/api/kat/cancel-or-modify') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleCancelOrModify(req, res, url)
  }
  if (p === '/api/kat/webhook') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleKatWebhook(req, res, url)
  }

  // ---- 이하 모든 API 는 로그인(세션) 필요 ----
  const auth = await requireUser(req)
  const storeId = await resolveStoreId(req, url, auth)
  const rep = repo.forStore(storeId)

  if (p === '/api/state') {
    if (method === 'GET') {
      const c = await rep.read()
      return json(res, 200, { ok: true, storeId: rep.id, revision: c.revision, updatedAt: c.updatedAt, storage: store.kind, state: c.state }, { ETag: `"${c.revision}"` })
    }
    if (method === 'PUT' || method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024)
      const wrapped = body && typeof body === 'object' && !Array.isArray(body)
      const incomingRaw = wrapped ? (body.state ?? body) : body
      const incoming = normalizeState(incomingRaw)
      if (!incoming) throw new ApiError(400, 'state 객체가 필요합니다.')
      if (!Array.isArray(incoming.tables) || !incoming.tables.length) throw new ApiError(400, 'state.tables 가 필요합니다.')
      if (incoming.shop !== undefined && incoming.shop !== null) incoming.shop = String(incoming.shop)
      const baseRevision = parseBaseRevision(req, body, incomingRaw)
      // 선택: 명시적 삭제 의사(레거시 병합에서만 사용). 예) { bookIds: ['bk_x'], callIds: [], orderIds: [] }
      const deleted = wrapped && body.deleted && typeof body.deleted === 'object' ? body.deleted : undefined
      const saved = await rep.replaceState(incoming, baseRevision, { deleted })
      if (saved && saved.conflict) {
        const message = '그 사이 다른 곳(KAT 전화·다른 탭)에서 먼저 저장되었습니다. 최신 상태와 병합한 뒤 다시 저장해 주세요.'
        return json(res, 409, {
          ok: false, code: 'REVISION_CONFLICT', error: message, message, storeId: rep.id,
          baseRevision: baseRevision ?? null,
          revision: saved.revision, updatedAt: saved.updatedAt, storage: store.kind,
          state: saved.state,
        }, { ETag: `"${saved.revision}"` })
      }
      return json(res, 200, { ok: true, storeId: rep.id, revision: saved.revision, updatedAt: saved.updatedAt, storage: store.kind, state: saved.state }, { ETag: `"${saved.revision}"` })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  if (p === '/api/reservations') {
    if (method === 'GET') {
      const { state } = await rep.read()
      const date = url.searchParams.get('date')
      const all = url.searchParams.get('all') === '1' || url.searchParams.get('all') === 'true'
      const status = url.searchParams.get('status')
      const list = []
      state.book.forEach((b, index) => {
        if (!all && ['취소', '노쇼', '퇴점'].includes(b.status) && !status) return
        if (date && b.date !== date) return
        if (status && b.status !== status) return
        list.push(reservationView(state, b, index))
      })
      return json(res, 200, { ok: true, count: list.length, reservations: list })
    }
    if (method === 'POST') {
      const body = await readJson(req)
      const result = await rep.mutate(state => createReservation(state, body, { source: 'manual', requirePhone: false, nowMs: Date.now() }))
      return json(res, 201, { ok: true, ...result })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  const rMatch = p.match(/^\/api\/reservations\/([^/]+)$/)
  if (rMatch) {
    const id = decodeURIComponent(rMatch[1])
    if (method === 'GET') {
      const { state } = await rep.read()
      const t = resolveBooking(state, id)
      return json(res, 200, { ok: true, reservation: reservationView(state, t.booking, t.index) })
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJson(req)
      const katCallId = String(req.headers['x-zerocall-call-id'] || '').trim() || null
      const result = await rep.mutate(state => patchReservation(state, id, body, { nowMs: Date.now(), katCallId }))
      return json(res, 200, {
        ok: true, ...result,
        reservation: result.reservation,
      })
    }
    if (method === 'DELETE') {
      const result = await rep.mutate(state => cancelReservation(state, { reservationId: id }, { nowMs: Date.now() }))
      return json(res, 200, { ok: true, ...result })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  if (p === '/api/calls' && method === 'GET') {
    const { state } = await rep.read()
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100)))
    const calls = state.calls.slice(0, limit).map((c, index) => ({ ...c, index }))
    return json(res, 200, { ok: true, count: calls.length, total: state.calls.length, calls })
  }

  const cMatch = p.match(/^\/api\/calls\/([^/]+)$/)
  if (cMatch) {
    const id = decodeURIComponent(cMatch[1])
    if (method === 'GET') {
      const { state } = await rep.read()
      let idx = state.calls.findIndex(c => c.id === id || c.katCallId === id)
      if (idx < 0 && /^\d+$/.test(id)) idx = Number(id)
      if (idx < 0 || idx >= state.calls.length) throw new ApiError(404, '통화 기록을 찾을 수 없습니다.')
      return json(res, 200, { ok: true, call: { ...state.calls[idx], index: idx } })
    }
    if (method === 'PATCH') {
      const body = await readJson(req)
      const updated = await rep.mutate(state => {
        let idx = state.calls.findIndex(c => c.id === id || c.katCallId === id)
        if (idx < 0 && /^\d+$/.test(id)) idx = Number(id)
        if (idx < 0 || idx >= state.calls.length) throw new ApiError(404, '통화 기록을 찾을 수 없습니다.')
        const c = state.calls[idx]
        if (body.follow !== undefined) c.follow = !!body.follow
        if (body.review !== undefined) c.review = !!body.review
        if (body.follow !== undefined || body.review !== undefined) {
          const nowIso = new Date().toISOString()
          c.flagsAt = nowIso
          c.updatedAt = nowIso
        }
        return { ...c, index: idx }
      })
      return json(res, 200, { ok: true, call: updated })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  if (p === '/api/kat/events' && method === 'GET') {
    const { state } = await rep.read()
    return json(res, 200, { ok: true, count: state.katEvents.length, events: state.katEvents })
  }

  throw new ApiError(404, 'API 경로를 찾을 수 없습니다.')
}

// ---------------- 정적 파일 ----------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.webm': 'audio/webm',
}

async function serveFile(res, filePath, cacheControl = 'no-store') {
  try {
    const stat = await fs.stat(filePath)
    if (!stat.isFile()) return text(res, 404, 'Not found')
    const data = await fs.readFile(filePath)
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': cacheControl,
    })
    res.end(data)
  } catch {
    text(res, 404, 'Not found')
  }
}

async function serveStatic(req, res, pathname) {
  const method = req.method || 'GET'
  if (method !== 'GET' && method !== 'HEAD') return text(res, 405, 'Method Not Allowed')
  if (pathname === '/voice-status') return json(res, 200, { enabled: !!process.env.OPENAI_API_KEY })
  if (pathname === '/answer') return json(res, 403, { error: true })

  if (pathname.startsWith('/recordings/')) {
    const name = path.basename(decodeURIComponent(pathname.slice('/recordings/'.length)))
    const file = path.join(RECORDINGS_DIR, name)
    return serveFile(res, file, 'private, max-age=300')
  }

  let rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '')
  if (rel.startsWith('ui/')) rel = rel.slice(3)
  if (!['index.html', 'app.js', 'add.css'].includes(rel)) return text(res, 404, 'Not found')
  return serveFile(res, path.join(UI_DIR, rel), 'no-store')
}

// ---------------- 서버 ----------------

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Kat-Tool-Token, If-Match, X-Store-Id',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      })
      return res.end()
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url)
    return await serveStatic(req, res, url.pathname)
  } catch (err) {
    if (res.headersSent) { try { res.end() } catch {} return }
    if (err instanceof ApiError) {
      const body = { ok: false, error: err.message, message: err.message, ...err.extra }
      return json(res, err.status, body)
    }
    console.error('[server] 처리되지 않은 오류:', err)
    return json(res, 500, { ok: false, error: '서버 오류가 발생했습니다.', message: '서버 오류가 발생했습니다.' })
  }
})

server.keepAliveTimeout = 65_000
server.headersTimeout = 70_000

// 최초 부트스트랩: 계정이 하나도 없을 때 ADMIN_USERNAME / ADMIN_PASSWORD 가 있으면 관리자 계정 생성
async function bootstrapAdmin() {
  if (AUTH_DISABLED) {
    console.warn('[auth] AUTH_DISABLED=1 — 로컬 테스트 모드: 세션 없이 관리자 권한으로 동작합니다. 운영(NODE_ENV=production)에서는 적용되지 않습니다.')
    return
  }
  const users = await store.listUsers()
  if (users.length > 0) return
  const username = normalizeUsername(process.env.ADMIN_USERNAME || 'admin') || 'admin'
  const password = typeof process.env.ADMIN_PASSWORD === 'string' ? process.env.ADMIN_PASSWORD : ''
  if (!password) {
    console.warn('[auth] 등록된 계정이 없습니다. ADMIN_USERNAME(기본 admin)·ADMIN_PASSWORD 환경변수를 설정하고 서버를 다시 시작하면 초기 관리자 계정이 생성됩니다. (로컬 미리보기: node scripts/seed-local-users.mjs)')
    return
  }
  const problem = passwordProblem(password)
  if (problem) {
    console.error(`[auth] ADMIN_PASSWORD 설정 오류: ${problem} 관리자 계정을 만들지 않았습니다.`)
    return
  }
  const created = await store.createUser({
    id: newId('usr', 6), username, passwordHash: hashPassword(password), role: 'admin', storeId: null, createdAt: new Date().toISOString(),
  })
  if (created) console.log(`[auth] 초기 관리자 계정 '${username}'을(를) ADMIN_PASSWORD 환경변수로 생성했습니다.`)
}

await repo.init()
await bootstrapAdmin()
server.listen(PORT, HOST, () => {
  console.log(`[ringtable] 서버 시작: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT} (저장소: ${store.kind}, DATA_DIR: ${DATA_DIR})`)
})

async function shutdown(signal) {
  console.log(`[ringtable] ${signal} 수신 — 종료합니다.`)
  server.close(async () => {
    try { await store.close() } catch {}
    process.exit(0)
  })
  setTimeout(() => process.exit(0), 5000).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
