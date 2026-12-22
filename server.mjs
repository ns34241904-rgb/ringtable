// 링테이블 × KAT Cloud 연동 서버
// 실행: node server.mjs   (환경변수 PORT, DATABASE_URL, DATA_DIR, KAT_WEBHOOK_SECRET, KAT_TOOL_TOKEN)
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { createStore } from './src/store.mjs'
import { Repository } from './src/repo.mjs'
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

// ---------------- HTTP helpers ----------------

function json(res, status, obj, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(obj))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Kat-Tool-Token, If-Match',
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

async function downloadRecordings(callHistoryId) {
  if (process.env.KAT_RECORDINGS_DOWNLOAD === 'false') return
  const { state } = await repo.read()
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
      await repo.mutate(st => {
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

async function handleKatWebhook(req, res) {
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
  let result = null
  try {
    result = await repo.mutate(state => {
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
    ok: true, received: true, eventId, eventType,
    callId: result?.id || null,
    hasRecording: !!(result?.recordings || (eventType === 'RECORDING_COMPLETED' && data.recordings)),
  })
  if (callHistoryId && (eventType === 'CALL_COMPLETED' || eventType === 'RECORDING_COMPLETED')) {
    void downloadRecordings(callHistoryId).catch(err => console.warn('[recording]', err.message))
  }
}

// ---------------- KAT 에이전트 도구 ----------------

async function handleCheckAvailability(req, res) {
  requireToolAuth(req)
  const body = await readJson(req)
  const { state } = await repo.read()
  const result = checkAvailability(state, body, Date.now())
  return json(res, 200, result)
}

async function handleCreateReservation(req, res) {
  requireToolAuth(req)
  const key = idemKey(req)
  if (key) {
    const { state } = await repo.read()
    const hit = state.idempotency?.[key]
    if (hit) return json(res, hit.statusCode || 200, hit.body)
  }
  const body = await readJson(req)
  const katCallId = String(req.headers['x-zerocall-call-id'] || req.headers['x-kat-call-id'] || '').trim() || null
  const out = await repo.mutate(state => {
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

async function handleCancelOrModify(req, res) {
  requireToolAuth(req)
  const key = idemKey(req)
  if (key) {
    const { state } = await repo.read()
    const hit = state.idempotency?.[key]
    if (hit) return json(res, hit.statusCode || 200, hit.body)
  }
  const body = await readJson(req)
  const katCallId = String(req.headers['x-zerocall-call-id'] || req.headers['x-kat-call-id'] || '').trim() || null
  let action = String(body.action || '').trim().toLowerCase()
  if (!action) {
    action = ['newDate', 'newTime', 'newNum', 'newNote'].some(k => body[k] !== undefined) ? 'modify' : body.cancel ? 'cancel' : 'lookup'
  }
  if (!['lookup', 'modify', 'cancel'].includes(action)) {
    throw new ApiError(400, 'action은 lookup(조회), modify(변경), cancel(취소) 중 하나여야 합니다.')
  }

  if (action === 'lookup') {
    const { state } = await repo.read()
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
      const saved = await repo.mutate(state => {
        if (state.idempotency?.[key]) return { changed: false, value: state.idempotency[key] }
        rememberIdempotency(state, key, 200, response)
        return { changed: true, value: { statusCode: 200, body: response } }
      })
      return json(res, 200, saved.body)
    }
    return json(res, 200, response)
  }

  const out = await repo.mutate(state => {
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

// ---------------- 일반 API ----------------

async function handleApi(req, res, url) {
  const p = url.pathname
  const method = req.method || 'GET'

  if (p === '/api/health' && method === 'GET') {
    const { state, revision } = await repo.read()
    return json(res, 200, {
      ok: true, status: 'ok', service: 'ringtable-app',
      storage: store.kind, revision, shop: state.shop,
      time: new Date().toISOString(), kst: `${kstDate()} ${kstTime()}`,
      uptimeSec: Math.round(process.uptime()),
      kat: {
        webhookSecretConfigured: !!process.env.KAT_WEBHOOK_SECRET,
        toolTokenRequired: !!process.env.KAT_TOOL_TOKEN,
      },
    })
  }

  if (p === '/api/state') {
    if (method === 'GET') {
      const c = await repo.read()
      return json(res, 200, { ok: true, revision: c.revision, updatedAt: c.updatedAt, storage: store.kind, state: c.state }, { ETag: `"${c.revision}"` })
    }
    if (method === 'PUT' || method === 'POST') {
      const body = await readJson(req, 4 * 1024 * 1024)
      const wrapped = body && typeof body === 'object' && !Array.isArray(body)
      const incomingRaw = wrapped ? (body.state ?? body) : body
      const incoming = normalizeState(incomingRaw)
      if (!incoming) throw new ApiError(400, 'state 객체가 필요합니다.')
      if (!Array.isArray(incoming.tables) || !incoming.tables.length) throw new ApiError(400, 'state.tables 가 필요합니다.')
      const baseRevision = parseBaseRevision(req, body, incomingRaw)
      // 선택: 명시적 삭제 의사(레거시 병합에서만 사용). 예) { bookIds: ['bk_x'], callIds: [], orderIds: [] }
      const deleted = wrapped && body.deleted && typeof body.deleted === 'object' ? body.deleted : undefined
      const saved = await repo.replaceState(incoming, baseRevision, { deleted })
      if (saved && saved.conflict) {
        const message = '그 사이 다른 곳(KAT 전화·다른 탭)에서 먼저 저장되었습니다. 최신 상태와 병합한 뒤 다시 저장해 주세요.'
        return json(res, 409, {
          ok: false, code: 'REVISION_CONFLICT', error: message, message,
          baseRevision: baseRevision ?? null,
          revision: saved.revision, updatedAt: saved.updatedAt, storage: store.kind,
          state: saved.state,
        }, { ETag: `"${saved.revision}"` })
      }
      return json(res, 200, { ok: true, revision: saved.revision, updatedAt: saved.updatedAt, storage: store.kind, state: saved.state }, { ETag: `"${saved.revision}"` })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  if (p === '/api/reservations') {
    if (method === 'GET') {
      const { state } = await repo.read()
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
      const result = await repo.mutate(state => createReservation(state, body, { source: 'manual', requirePhone: false, nowMs: Date.now() }))
      return json(res, 201, { ok: true, ...result })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  const rMatch = p.match(/^\/api\/reservations\/([^/]+)$/)
  if (rMatch) {
    const id = decodeURIComponent(rMatch[1])
    if (method === 'GET') {
      const { state } = await repo.read()
      const t = resolveBooking(state, id)
      return json(res, 200, { ok: true, reservation: reservationView(state, t.booking, t.index) })
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await readJson(req)
      const katCallId = String(req.headers['x-zerocall-call-id'] || '').trim() || null
      const result = await repo.mutate(state => patchReservation(state, id, body, { nowMs: Date.now(), katCallId }))
      return json(res, 200, {
        ok: true, ...result,
        reservation: result.reservation,
      })
    }
    if (method === 'DELETE') {
      const result = await repo.mutate(state => cancelReservation(state, { reservationId: id }, { nowMs: Date.now() }))
      return json(res, 200, { ok: true, ...result })
    }
    throw new ApiError(405, 'Method Not Allowed')
  }

  if (p === '/api/calls' && method === 'GET') {
    const { state } = await repo.read()
    const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 100)))
    const calls = state.calls.slice(0, limit).map((c, index) => ({ ...c, index }))
    return json(res, 200, { ok: true, count: calls.length, total: state.calls.length, calls })
  }

  const cMatch = p.match(/^\/api\/calls\/([^/]+)$/)
  if (cMatch) {
    const id = decodeURIComponent(cMatch[1])
    if (method === 'GET') {
      const { state } = await repo.read()
      let idx = state.calls.findIndex(c => c.id === id || c.katCallId === id)
      if (idx < 0 && /^\d+$/.test(id)) idx = Number(id)
      if (idx < 0 || idx >= state.calls.length) throw new ApiError(404, '통화 기록을 찾을 수 없습니다.')
      return json(res, 200, { ok: true, call: { ...state.calls[idx], index: idx } })
    }
    if (method === 'PATCH') {
      const body = await readJson(req)
      const updated = await repo.mutate(state => {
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

  if (p === '/api/kat/check-availability') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleCheckAvailability(req, res)
  }
  if (p === '/api/kat/create-reservation') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleCreateReservation(req, res)
  }
  if (p === '/api/kat/cancel-or-modify') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleCancelOrModify(req, res)
  }
  if (p === '/api/kat/webhook') {
    if (method !== 'POST') throw new ApiError(405, 'Method Not Allowed')
    return handleKatWebhook(req, res)
  }
  if (p === '/api/kat/events' && method === 'GET') {
    const { state } = await repo.read()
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
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Kat-Tool-Token, If-Match',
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

await repo.init()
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
