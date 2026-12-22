// 링테이블 도메인 로직 — 원본 ui/app.js의 예약·테이블·배정·직원확인 규칙을 서버에서 그대로 재현한다.
import {
  KST_OFFSET_MS, WEEKDAY_KO, pad2, kstDate, kstTime, kstDateTime,
  isYmd, isHm, ymdAdd, ymdWeekday, weekdayKo, dateTextKo, mins, clock, stamp, isoToKst,
  nativeKo, sinoKo, peopleKo, timeTextKo, alternativeTextKo,
} from './time.mjs'

export class ApiError extends Error {
  constructor(status, message, extra = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.extra = extra
  }
}

export const CLOSED_STATUSES = ['노쇼', '취소', '퇴점', '현장 대기']
export const isLive = b => !CLOSED_STATUSES.includes(b.status)
export const isBusy = b => b.status === '이용 중'
export const durationOf = (state, b) => Number(b.duration || state.duration || 90)
export const finishMs = (state, b) => stamp(b.date, b.time) + durationOf(state, b) * 60000

const clean = v => (v === null || v === undefined ? '' : String(v)).trim()
const cleanNote = v => { const s = clean(v).slice(0, 500); return /^(없음|없어요|없습니다|없다|-|none)$/i.test(s) ? '' : s }
const normDate = v => clean(v).replace(/[./]/g, '-')
const honor = name => (/님$/.test(String(name || '')) ? String(name) : `${name}님`)
const normTime = v => { const s = clean(v); const m = s.match(/^(\d{1,2}):(\d{2})$/); return m ? `${pad2(Number(m[1]))}:${m[2]}` : s }
const toInt = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : NaN
  const s = clean(v).replace(/[^\d-]/g, '')
  if (!s) return NaN
  return Number.parseInt(s, 10)
}

// 음성 발음(TTS)용 표기 도우미 — AI가 그대로 읽어도 헷갈리지 않게 숫자·기호를 한글 구어체로 풀어 쓴다.
const tableKo = s => String(s || '')
  .replace(/(\d+)\s*번/g, (_, n) => `${sinoKo(Number(n))}번`)
  .replace(/\s*\+\s*/g, '과 ')
const seatKo = n => {
  const v = Number(n)
  return `${Number.isFinite(v) && v >= 0 && v < 10 ? nativeKo(v) : sinoKo(v)} 석`
}
const altsKo = alts => alts.map(alternativeTextKo).join(', ')

export function normalizePhone(v) {
  return clean(v).replace(/\D/g, '')
}

export function phoneMatches(stored, given) {
  const a = normalizePhone(stored)
  const b = normalizePhone(given)
  if (!a || !b) return false
  if (a === b) return true
  if (b.length >= 4 && a.endsWith(b)) return true
  if (a.length >= 4 && b.endsWith(a)) return true
  return false
}

export function newId(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function ensureIds(state) {
  if (!Array.isArray(state.book)) state.book = []
  if (!Array.isArray(state.calls)) state.calls = []
  if (!Array.isArray(state.orders)) state.orders = []
  if (!Array.isArray(state.tables)) state.tables = []
  if (!Array.isArray(state.katEvents)) state.katEvents = []
  if (!state.pendingRecordings || typeof state.pendingRecordings !== 'object') state.pendingRecordings = {}
  if (!state.idempotency || typeof state.idempotency !== 'object') state.idempotency = {}
  if (!state.seq || typeof state.seq !== 'object') state.seq = { bk: 0, call: 0 }

  for (const b of state.book) {
    if (!b.id) b.id = newId('bk_')
    if (!Array.isArray(b.ids)) b.ids = []
    if (b.duration === undefined) b.duration = Number(state.duration || 90)
  }
  for (const c of state.calls) {
    if (!c.id) c.id = newId('call_')
    if (c.ts === undefined) {
      const ms = isYmd(c.date) && isHm(c.time) ? stamp(c.date, c.time) : 0
      c.ts = Number.isNaN(ms) ? 0 : ms
    }
    if (c.review === undefined) c.review = false
    if (c.follow === undefined) c.follow = false
  }
  return state
}

export function normalizeState(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) return null
  return ensureIds(state)
}

// ---------- 좌석·시간 계산 (ui/app.js 포팅) ----------

export function nameOf(state, id) {
  return state.tables.find(t => t.id === id)?.name || '미배정'
}
export function namesOf(state, b) {
  return (b.ids || []).map(id => nameOf(state, id)).join(' + ') || '미배정'
}
export function capacityOf(state, ids) {
  return state.tables.filter(t => ids.includes(t.id)).reduce((a, t) => a + t.seats, 0)
}
export function activeBookings(state) {
  return state.book.filter(isLive)
}
export function occupying(state, id) {
  return activeBookings(state).find(b => isBusy(b) && (b.ids || []).includes(id))
}
export function waitingBookings(state) {
  return state.book.filter(b => b.status === '현장 대기')
}

export function clashes(state, b, skip = null, nowMs = Date.now()) {
  const ids = b.ids || []
  if (!ids.length) return []
  const bStart = stamp(b.date, b.time)
  const bDur = Number(b.duration || state.duration || 90)
  const bEnd = bStart + bDur * 60000
  const tomorrowStart = stamp(ymdAdd(kstDate(new Date(nowMs)), 1), '00:00')
  return activeBookings(state).filter((x, idx) => {
    if (skip !== null && skip !== undefined && (x.id === skip || idx === skip)) return false
    if (!(x.ids || []).some(id => ids.includes(id))) return false
    const xStart = stamp(x.date, x.time)
    const xEnd = finishMs(state, x)
    if (!(xStart < bEnd && bStart < xEnd)) return false
    if (isBusy(x) && xEnd <= nowMs) return bStart < Math.max(xEnd, tomorrowStart)
    return true
  })
}

export function tableGroups(state) {
  const groups = state.tables.map(t => [t.id])
  const names = [...new Set(state.tables.map(t => t.group).filter(Boolean))]
  for (const g of names) {
    const ids = state.tables.filter(t => t.group === g).map(t => t.id)
    if (ids.length > 1) groups.push(ids)
  }
  return groups
}

export function maxTableCapacity(state) {
  return Math.max(0, ...tableGroups(state).map(ids => capacityOf(state, ids)))
}

export function optionsFor(state, b, skip = null, nowMs = Date.now()) {
  return tableGroups(state)
    .filter(ids => capacityOf(state, ids) >= Number(b.num) && !clashes(state, { ...b, ids }, skip, nowMs).length)
    .sort((a, c) => capacityOf(state, a) - capacityOf(state, c))
}

export function working(state, date, time, len = 1) {
  const wd = WEEKDAY_KO[ymdWeekday(date)]
  if ((state.rest || '').includes(wd)) return false
  const holidays = (state.holidays || '').split(',').map(s => s.trim()).filter(Boolean)
  if (holidays.includes(date)) return false
  if (!(time >= state.open && mins(time) + len <= mins(state.close))) return false
  if (state.pause && state.until && time < state.until && mins(time) + len > mins(state.pause)) return false
  return true
}

export function validBooking(state, b, nowMs = Date.now()) {
  return stamp(b.date, b.time) > nowMs
    && b.date <= ymdAdd(kstDate(new Date(nowMs)), Number(state.period || 60))
    && working(state, b.date, b.time, durationOf(state, b))
    && b.time <= state.last
}

export function requiresStaff(state, b) {
  return !state.auto || Number(b.num) >= Number(state.party || 8) || !!clean(b.note)
}

export function exceptionSummary(state, b) {
  return [
    Number(b.num) >= Number(state.party || 8) ? `단체 ${peopleKo(b.num)}` : '',
    clean(b.note),
  ].filter(Boolean).join(', ') || '직원 승인 필요'
}

export function smsText(state, b) {
  return `[${state.shop}] ${b.name}님, ${b.date} ${b.time} ${b.num}명 예약`
    + (b.status === '대기' ? ' 요청을 접수했습니다. 매장 확인 후 확정됩니다.'
      : b.status === '취소' ? '이 취소되었습니다.' : '이 확정되었습니다.')
    + ' ' + state.location
}

export function draftMessage(state, b, old, nowMs = Date.now()) {
  if (b.status !== '확정' || stamp(b.date, b.time) <= nowMs) return
  if (old?.status === '확정' && ['date', 'time', 'num', 'name'].every(k => String(b[k]) === String(old[k]))) return
  b.message = smsText(state, b)
  b.messageAt = `${kstDate(new Date(nowMs))} ${kstTime(new Date(nowMs))}`
  b.messageDone = false
}

export function slotProblem(state, date, time, dur, nowMs = Date.now()) {
  if (!isYmd(date)) return { code: 'format', message: '날짜 형식이 올바르지 않습니다. 연도-월-일 순서의 숫자로 다시 보내 주세요.' }
  if (!isHm(time)) return { code: 'format', message: '시간 형식이 올바르지 않습니다. 시와 분을 숫자로 다시 보내 주세요.' }
  if (stamp(date, time) <= nowMs) return { code: 'past', message: '이미 지난 날짜와 시간입니다.' }
  const today = kstDate(new Date(nowMs))
  const limit = ymdAdd(today, Number(state.period || 60))
  if (date > limit) return { code: 'period', message: `예약은 오늘부터 ${sinoKo(Number(state.period || 60))} 일 이내, ${dateTextKo(today)}부터 ${dateTextKo(limit)}까지만 가능합니다.` }
  const wd = WEEKDAY_KO[ymdWeekday(date)]
  if ((state.rest || '').includes(wd)) return { code: 'closed', message: `${wd}요일은 정기 휴무일입니다.` }
  if ((state.holidays || '').split(',').map(s => s.trim()).includes(date)) return { code: 'closed', message: `${dateTextKo(date)}은 임시 휴무일입니다.` }
  const interval = Number(state.interval || 30)
  if ((mins(time) - mins(state.open)) % interval !== 0) {
    return { code: 'align', message: `예약은 ${sinoKo(interval)}분 단위로만 가능합니다. ${timeTextKo(state.open)}부터 ${timeTextKo(state.last)}까지 가능합니다.` }
  }
  if (time < state.open || time > state.last || mins(time) + dur > mins(state.close)) {
    return { code: 'hours', message: `영업시간은 ${timeTextKo(state.open)}부터 ${timeTextKo(state.close)}까지이고, 마지막 예약은 ${timeTextKo(clock(mins(state.close) - dur))}입니다.` }
  }
  if (state.pause && state.until && time < state.until && mins(time) + dur > mins(state.pause)) {
    return { code: 'hours', message: `휴식 시간인 ${timeTextKo(state.pause)}부터 ${timeTextKo(state.until)}까지와 겹칩니다.` }
  }
  return null
}

export function suggestAlternatives(state, b, skip = null, nowMs = Date.now()) {
  const interval = Number(state.interval || 30)
  const dur = Number(b.duration || state.duration || 90)
  const targetMs = isYmd(b.date) && isHm(b.time) ? stamp(b.date, b.time) : nowMs
  const sameDay = []
  if (isYmd(b.date)) {
    for (let m = mins(state.open); m < mins(state.close); m += interval) {
      const t = clock(m)
      if (slotProblem(state, b.date, t, dur, nowMs)) continue
      if (optionsFor(state, { ...b, date: b.date, time: t, duration: dur }, skip, nowMs).length) {
        sameDay.push({ label: `${b.date} ${t}`, dist: Math.abs(stamp(b.date, t) - targetMs) })
      }
    }
  }
  sameDay.sort((a, c) => a.dist - c.dist)
  const out = sameDay.slice(0, 3).map(x => x.label)
  if (out.length) return out
  // 같은 날이 안 되면 다음 1~3일 같은 시간대
  if (isYmd(b.date) && isHm(b.time)) {
    for (let d = 1; d <= 3 && out.length < 3; d++) {
      const nd = ymdAdd(b.date, d)
      if (slotProblem(state, nd, b.time, dur, nowMs)) continue
      if (optionsFor(state, { ...b, date: nd, time: b.time, duration: dur }, skip, nowMs).length) out.push(`${nd} ${b.time}`)
    }
  }
  return out
}

function candidateSummary(state, m) {
  return {
    reservationId: m.booking.id,
    name: m.booking.name,
    date: m.booking.date,
    time: m.booking.time,
    num: m.booking.num,
    status: m.booking.status,
    tables: (m.booking.ids || []).map(id => nameOf(state, id)).join(' + ') || '미배정',
  }
}

// ---------- KAT 도구: 빈자리 조회 ----------

export function checkAvailability(state, input, nowMs = Date.now()) {
  const date = normDate(input.date)
  const time = normTime(input.time)
  let num = toInt(input.num ?? input.partySize ?? input.people ?? input.guests ?? input.count)
  if (!isYmd(date)) throw new ApiError(400, '날짜 형식이 올바르지 않습니다. 연도-월-일 순서의 숫자로 다시 보내 주세요.')
  if (!isHm(time)) throw new ApiError(400, '시간 형식이 올바르지 않습니다. 시와 분을 숫자로 다시 보내 주세요.')
  if (!Number.isFinite(num) || num < 1 || num > 500) throw new ApiError(400, '인원은 한 명에서 오백 명 사이의 숫자로 보내 주세요.')
  const dur = toInt(input.duration) > 0 ? toInt(input.duration) : Number(state.duration || 90)
  const maxCap = maxTableCapacity(state)
  const staffBySize = num >= Number(state.party || 8) || num > maxCap
  const base = { date, time, num, duration: dur, weekday: weekdayKo(date), requiresStaff: staffBySize }

  const problem = slotProblem(state, date, time, dur, nowMs)
  if (problem) {
    const alts = suggestAlternatives(state, { date, time, num, duration: dur }, null, nowMs)
    return {
      ok: true, ...base, valid: false, available: false, reason: problem.code,
      tables: state.tables.map(t => ({ id: t.id, name: t.name, seats: t.seats, group: t.group || '단독', available: false, reason: problem.message })),
      joinGroups: [],
      assignable: [],
      alternatives: alts,
      message: problem.message + (alts.length ? ` 가능한 시간은 ${altsKo(alts)}입니다.` : ''),
    }
  }

  const tables = state.tables.map(t => {
    const capOk = t.seats >= num
    const clash = capOk ? clashes(state, { date, time, num, duration: dur, ids: [t.id] }, null, nowMs) : []
    let reason = ''
    if (!capOk) reason = `${seatKo(t.seats)}이라 ${peopleKo(num)} 앉기 어려움`
    else if (clash.length) reason = `겹치는 예약: ${clash.map(x => `${timeTextKo(x.time)} ${x.name} ${peopleKo(x.num)}`).join(', ')}`
    return { id: t.id, name: t.name, seats: t.seats, group: t.group || '단독', available: capOk && !clash.length, reason }
  })

  const joinGroups = []
  for (const g of [...new Set(state.tables.map(t => t.group).filter(Boolean))]) {
    const ts = state.tables.filter(t => t.group === g)
    if (ts.length < 2) continue
    const ids = ts.map(t => t.id)
    const seats = ts.reduce((a, t) => a + t.seats, 0)
    const capOk = seats >= num
    const clash = capOk ? clashes(state, { date, time, num, duration: dur, ids }, null, nowMs) : []
    joinGroups.push({
      ids, name: ts.map(t => t.name).join('+'), group: g, seats,
      available: capOk && !clash.length,
      reason: !capOk ? `${seatKo(seats)}이라 ${peopleKo(num)} 앉기 어려움` : clash.length ? `겹치는 예약: ${clash.map(x => `${timeTextKo(x.time)} ${x.name} ${peopleKo(x.num)}`).join(', ')}` : '',
    })
  }

  const candidates = [
    ...state.tables.map(t => ({ ids: [t.id], name: t.name, seats: t.seats, group: t.group || '단독' })),
    ...joinGroups.map(j => ({ ids: j.ids, name: j.name, seats: j.seats, group: j.group })),
  ]
  const assignable = candidates
    .filter(c => c.seats >= num && !clashes(state, { date, time, num, duration: dur, ids: c.ids }, null, nowMs).length)
    .sort((a, b) => a.seats - b.seats)

  const available = assignable.length > 0
  const alts = available ? [] : suggestAlternatives(state, { date, time, num, duration: dur }, null, nowMs)
  let message
  if (available) {
    message = `${dateTextKo(date)} ${timeTextKo(time)} 인원 ${peopleKo(num)} 예약이 가능합니다. 배정 가능한 자리는 ${assignable.map(a => `${tableKo(a.name)} 테이블 ${seatKo(a.seats)}`).join(', ')}입니다.`
    if (staffBySize) message += ` 한 테이블 최대 ${seatKo(maxCap)}이라 ${peopleKo(num)}은 직원 확인 후 확정됩니다. 직원 확인 대기로 접수할 수 있습니다.`
    else if (num >= Number(state.party || 8)) message += ` ${peopleKo(state.party)} 이상 단체는 직원 확인이 필요합니다.`
  } else if (staffBySize) {
    message = `${dateTextKo(date)} ${timeTextKo(time)} 인원 ${peopleKo(num)}은 한 테이블 최대 ${seatKo(maxCap)}이라 자동 배정이 어렵습니다. 직원 확인 대기로 접수할 수 있습니다.` + (num >= Number(state.party || 8) ? ` ${peopleKo(state.party)} 이상 단체입니다.` : '')
  } else {
    message = `${dateTextKo(date)} ${timeTextKo(time)} 인원 ${peopleKo(num)}은 자동 배정 가능한 자리가 없습니다.` + (alts.length ? ` 가능한 시간은 ${altsKo(alts)}입니다.` : '')
  }

  return {
    ok: true, ...base, valid: true, available,
    tables, joinGroups, assignable,
    alternatives: alts,
    message,
  }
}

// ---------- KAT 도구/API: 예약 생성 ----------

export function createReservation(state, input, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const name = clean(input.name ?? input.customerName ?? input.customer).slice(0, 60)
  const phone = normalizePhone(input.phone ?? input.phoneNumber ?? input.contact)
  const date = normDate(input.date)
  const time = normTime(input.time)
  const num = toInt(input.num ?? input.partySize ?? input.people ?? input.guests)
  const note = cleanNote(input.note)
  const dur = toInt(input.duration) > 0 ? toInt(input.duration) : Number(state.duration || 90)

  if (!name) throw new ApiError(400, '예약자 성함이 필요합니다.')
  if (opts.requirePhone && phone.length < 8) throw new ApiError(400, '예약자 연락처가 필요합니다. 휴대폰 번호를 숫자로 보내 주세요.')
  if (!Number.isFinite(num) || num < 1 || num > 500) throw new ApiError(400, '인원은 한 명에서 오백 명 사이의 숫자로 보내 주세요.')

  const problem = slotProblem(state, date, time, dur, nowMs)
  if (problem) {
    const alts = isYmd(date) && isHm(time) ? suggestAlternatives(state, { date, time, num, duration: dur }, null, nowMs) : []
    const msg = problem.message + (alts.length ? ` 가능한 시간은 ${altsKo(alts)}입니다.` : '')
    throw new ApiError(problem.code === 'format' ? 400 : 409, msg, {
      ok: false, code: problem.code, alternatives: alts, message: msg,
    })
  }

  const maxCap = maxTableCapacity(state)
  const staffBySize = num >= Number(state.party || 8) || num > maxCap
  const options = optionsFor(state, { date, time, num, duration: dur }, null, nowMs)

  let ids = []
  if (Array.isArray(input.ids) && input.ids.length) {
    // 수기 API에서 테이블을 직접 지정한 경우 검증
    const wanted = input.ids.map(Number)
    const exist = wanted.every(id => state.tables.some(t => t.id === id))
    if (!exist) throw new ApiError(400, '지정한 테이블 ID가 없습니다.')
    if (capacityOf(state, wanted) < num) throw new ApiError(409, `지정한 테이블 ${tableKo(namesOf(state, { ids: wanted }))}은 ${seatKo(capacityOf(state, wanted))}이라 ${peopleKo(num)}을 앉힐 수 없습니다.`)
    const clash = clashes(state, { date, time, num, duration: dur, ids: wanted }, null, nowMs)
    if (clash.length) throw new ApiError(409, `지정한 테이블이 ${clash.map(x => `${timeTextKo(x.time)} ${x.name} ${peopleKo(x.num)}`).join(', ')} 예약과 겹칩니다.`, { ok: false, code: 'clash' })
    ids = wanted
  } else if (staffBySize) {
    ids = options[0] || [] // 최대 좌석으로도 못 앉히면 미배정 대기
  } else {
    if (!options.length) {
      const alts = suggestAlternatives(state, { date, time, num, duration: dur }, null, nowMs)
      const msg = `${dateTextKo(date)} ${timeTextKo(time)}에는 ${peopleKo(num)}이 앉을 수 있는 테이블이 없습니다.` + (alts.length ? ` 가능한 시간은 ${altsKo(alts)}입니다.` : '')
      throw new ApiError(409, msg, { ok: false, code: 'full', alternatives: alts, message: msg })
    }
    ids = options[0]
  }

  const staffNeeded = requiresStaff(state, { num, note }) || staffBySize
  const status = staffNeeded ? '대기' : '확정'
  const b = {
    id: newId('bk_'),
    name, phone, date, time, num,
    duration: dur, ids, src: opts.source === 'manual' ? (clean(input.src) || '수기') : '전화',
    status, note,
    createdAt: nowIso,
    source: opts.source || 'KAT',
    katCallId: opts.katCallId || null,
    serverTouchedAt: nowIso,
  }
  if (staffNeeded) b.staffReason = staffBySize && !clean(note) ? exceptionSummary(state, { num, note: '' }) : exceptionSummary(state, { num, note })
  draftMessage(state, b, null, nowMs)
  assignBookingId(state, b)
  state.book.push(b)
  const index = state.book.length - 1

  // 손님에게 그대로 읽어 줄 안내문(message)에는 좌석(테이블 번호)과 영문 예약번호를 넣지 않고,
  // 숫자·기호도 음성(TTS)이 헷갈리지 않게 한글 구어체로 풀어 쓴다. 좌석·예약번호는 응답 JSON의 tables·reservationId 필드로만 제공한다.
  const message = status === '확정'
    ? `${honor(name)}, ${dateTextKo(date)} ${timeTextKo(time)} 인원 ${peopleKo(num)} 예약이 확정되었습니다.`
    : `${honor(name)}의 ${dateTextKo(date)} ${timeTextKo(time)} 인원 ${peopleKo(num)} 예약 요청을 접수했습니다. ${exceptionSummary(state, b)} 사유로 직원 확인 후 확정되며, 아직 확정된 예약이 아닙니다. 매장에서 확인한 뒤 연락드립니다.`

  return { ok: true, status, reservation: b, bookingIndex: index, tables: (b.ids || []).map(id => nameOf(state, id)), requiresStaff: staffNeeded, message }
}

function assignBookingId(state, b) {
  if (!b.id || state.book.some(x => x.id === b.id)) b.id = newId('bk_')
}

// ---------- 기존 예약 조회·변경·취소 ----------

export function findReservations(state, q = {}) {
  const qid = q.reservationId ?? q.id
  const includeClosed = q.includeClosed === true
  const name = clean(q.name)
  const phone = q.phone
  const date = clean(q.date)
  const time = clean(q.time)
  const matches = []
  state.book.forEach((b, index) => {
    if (!includeClosed && ['취소', '노쇼', '퇴점'].includes(b.status)) return
    if (qid && b.id !== qid && String(index) !== String(qid)) return
    if (name && clean(b.name) !== name) return
    if (phone && b.phone && !phoneMatches(b.phone, phone)) return
    if (date && b.date !== date) return
    if (time && b.time !== time) return
    matches.push({ booking: b, index })
  })
  return matches
}

export function resolveBooking(state, ref) {
  if (ref === undefined || ref === null) throw new ApiError(400, '예약 ID가 필요합니다.')
  const s = String(ref)
  let index = state.book.findIndex(b => b.id === s)
  if (index < 0 && /^\d+$/.test(s)) index = Number(s)
  if (index < 0 || index >= state.book.length) throw new ApiError(404, '예약을 찾을 수 없습니다.', { ok: false, code: 'NOT_FOUND' })
  return { booking: state.book[index], index }
}

function clearCallReviews(state, booking) {
  for (const c of state.calls) {
    const ref = c.bookingId && c.bookingId === booking.id
    const legacy = !c.bookingId && typeof c.booking === 'number' && state.book[c.booking] === booking
    if ((ref || legacy) && c.review) {
      c.review = false
      c.follow = false
    }
  }
}

export function modifyReservation(state, input, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const qid = input.reservationId ?? input.id
  const hasIdentifier = qid || clean(input.name) || normalizePhone(input.phone)
  if (!hasIdentifier) throw new ApiError(400, '예약을 찾기 위해 예약자 성함·연락처가 필요합니다.')

  const matches = findReservations(state, qid ? { reservationId: qid } : {
    name: input.name, phone: input.phone, date: input.date, time: input.time,
  })
  if (!matches.length) {
    throw new ApiError(404, '조건에 맞는 기존 예약을 찾지 못했습니다. 예약자 성함·연락처·예약 날짜·시간을 확인해 주세요.', { ok: false, code: 'NOT_FOUND' })
  }
  if (matches.length > 1) {
    throw new ApiError(409, '같은 조건의 예약이 여러 건입니다. 날짜·시간을 확인해 주세요.', {
      ok: false, code: 'MULTIPLE', candidates: matches.map(m => candidateSummary(state, m)),
    })
  }
  const { booking: b, index } = matches[0]
  if (['취소', '노쇼', '퇴점'].includes(b.status)) {
    throw new ApiError(409, `이미 ${b.status}된 예약입니다.`, { ok: false, code: 'CLOSED' })
  }
  const old = { ...b, ids: [...(b.ids || [])] }

  const hasNew = ['newDate', 'newTime', 'newNum', 'newNote'].some(k => input[k] !== undefined)
  // 날짜·시간·인원·요청 변경. KAT 도구 입력은 newDate/newTime/newNum/newNote 를 쓴다.
  if (opts.requireChanges && !hasNew) {
    throw new ApiError(400, '변경할 내용이 필요합니다. 날짜·시간·인원·요청사항 중 바뀌는 값을 보내 주세요.')
  }
  const newDate = normDate(input.newDate ?? old.date) || old.date
  const newTime = normTime(input.newTime ?? old.time) || old.time
  const newNum = input.newNum !== undefined ? toInt(input.newNum) : old.num
  const newNote = input.newNote !== undefined ? cleanNote(input.newNote) : old.note
  const dur = Number(old.duration || state.duration || 90)
  if (!Number.isFinite(newNum) || newNum < 1 || newNum > 500) throw new ApiError(400, '인원은 한 명에서 오백 명 사이의 숫자로 보내 주세요.')

  const slotChanged = newDate !== old.date || newTime !== old.time || newNum !== old.num
  const maxCap = maxTableCapacity(state)
  const staffBySize = newNum >= Number(state.party || 8) || newNum > maxCap

  let ids = [...(old.ids || [])]
  let status = old.status
  let staffNeeded = requiresStaff(state, { num: newNum, note: newNote }) || staffBySize

  if (slotChanged || old.status === '대기') {
    if (slotChanged) {
      const problem = slotProblem(state, newDate, newTime, dur, nowMs)
      if (problem) {
        const alts = suggestAlternatives(state, { date: newDate, time: newTime, num: newNum, duration: dur }, index, nowMs)
        const msg = problem.message + (alts.length ? ` 가능한 시간은 ${altsKo(alts)}입니다.` : '')
        throw new ApiError(problem.code === 'format' ? 400 : 409, msg, { ok: false, code: problem.code, alternatives: alts, message: msg })
      }
    }
    const v = { date: newDate, time: newTime, num: newNum, duration: dur, ids: [] }
    const options = optionsFor(state, v, index, nowMs)
    if (staffBySize) {
      ids = options[0] || []
      status = '대기'
    } else {
      const keepOk = ids.length && capacityOf(state, ids) >= newNum && !clashes(state, { ...v, ids }, index, nowMs).length
      if (keepOk) {
        // 기존 테이블 유지
      } else if (options.length) {
        ids = options[0]
      } else {
        const alts = suggestAlternatives(state, { date: newDate, time: newTime, num: newNum, duration: dur }, index, nowMs)
        const msg = `${dateTextKo(newDate)} ${timeTextKo(newTime)}에는 ${peopleKo(newNum)}이 앉을 수 있는 테이블이 없습니다.` + (alts.length ? ` 가능한 시간은 ${altsKo(alts)}입니다.` : '')
        throw new ApiError(409, msg, { ok: false, code: 'full', alternatives: alts, message: msg })
      }
      status = old.status === '이용 중' ? '이용 중' : (staffNeeded ? '대기' : '확정')
    }
  } else {
    // 좌석 변동 없이 요청사항만 바뀐 경우 상태 재판정
    status = old.status === '이용 중' ? '이용 중' : (staffNeeded ? '대기' : '확정')
    if (status === '확정' && (!ids.length || capacityOf(state, ids) < newNum)) {
      const options = optionsFor(state, { date: newDate, time: newTime, num: newNum, duration: dur }, index, nowMs)
      if (!options.length) throw new ApiError(409, '자동 배정 가능한 테이블이 없어 확정할 수 없습니다.', { ok: false, code: 'full' })
      ids = options[0]
    }
  }

  Object.assign(b, {
    date: newDate, time: newTime, num: newNum, note: newNote, ids, status,
    updatedAt: nowIso, serverTouchedAt: nowIso,
    katCallId: opts.katCallId || b.katCallId || null,
  })
  if (status === '대기') b.staffReason = exceptionSummary(state, b)
  else delete b.staffReason
  draftMessage(state, b, old, nowMs)
  clearCallReviews(state, b)

  // 안내문에는 좌석(테이블 번호)과 예약번호를 넣지 않고, 숫자·기호는 한글 구어체로 풀어 쓴다.
  const statusText = b.status === '확정' ? '확정되었습니다'
    : b.status === '대기' ? '직원 확인 대기 상태이며 아직 확정되지 않았습니다'
      : `${b.status} 상태입니다`
  const message = `예약이 변경되었습니다. ${honor(b.name)}, ${dateTextKo(b.date)} ${timeTextKo(b.time)} 인원 ${peopleKo(b.num)}, ${statusText}.`
  return { ok: true, status: b.status, reservation: b, bookingIndex: index, tables: (b.ids || []).map(id => nameOf(state, id)), message }
}

export function cancelReservation(state, input, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const qid = input.reservationId ?? input.id
  const hasIdentifier = qid || clean(input.name) || normalizePhone(input.phone)
  if (!hasIdentifier) throw new ApiError(400, '예약 취소를 위해 예약자 성함·연락처가 필요합니다.')
  const matches = findReservations(state, qid ? { reservationId: qid } : {
    name: input.name, phone: input.phone, date: input.date, time: input.time,
  })
  if (!matches.length) throw new ApiError(404, '조건에 맞는 기존 예약을 찾지 못했습니다. 예약자 성함·연락처·예약 날짜·시간을 확인해 주세요.', { ok: false, code: 'NOT_FOUND' })
  if (matches.length > 1) {
    throw new ApiError(409, '같은 조건의 예약이 여러 건입니다. 날짜·시간을 확인해 주세요.', {
      ok: false, code: 'MULTIPLE', candidates: matches.map(m => candidateSummary(state, m)),
    })
  }
  const { booking: b, index } = matches[0]
  if (['취소', '노쇼', '퇴점'].includes(b.status)) {
    throw new ApiError(409, `이미 ${b.status}된 예약입니다.`, { ok: false, code: 'CLOSED' })
  }
  b.status = '취소'
  b.cancelledAt = nowIso
  b.updatedAt = nowIso
  b.serverTouchedAt = nowIso
  clearCallReviews(state, b)
  draftMessage(state, b, null, nowMs)
  return {
    ok: true, status: '취소', reservation: b, bookingIndex: index,
    message: `${honor(b.name)}의 ${dateTextKo(b.date)} ${timeTextKo(b.time)} 인원 ${peopleKo(b.num)} 예약이 취소되었습니다.`,
  }
}

// 일반 PATCH /api/reservations/:id 처리
export function patchReservation(state, ref, patch = {}, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const target = resolveBooking(state, ref)
  const b = target.booking
  const old = { ...b, ids: [...(b.ids || [])] }

  // 이름·연락처만 바뀌는 경우 바로 반영
  if (patch.name !== undefined) b.name = clean(patch.name).slice(0, 60)
  if (patch.phone !== undefined) b.phone = normalizePhone(patch.phone)

  const hasSlotChange = ['date', 'time', 'num', 'duration', 'note'].some(k => patch[k] !== undefined)
  if (hasSlotChange) {
    const r = modifyReservation(state, {
      reservationId: b.id,
      newDate: patch.date ?? old.date,
      newTime: patch.time ?? old.time,
      newNum: patch.num ?? old.num,
      newNote: patch.note !== undefined ? patch.note : old.note,
    }, { nowMs, katCallId: opts.katCallId })
    if (patch.status === undefined && patch.ids === undefined) {
      b.updatedAt = nowIso
      return { ok: true, reservation: b, bookingIndex: target.index, message: r.message }
    }
    Object.assign(b, r.reservation)
  }

  if (patch.ids !== undefined) {
    const wanted = Array.isArray(patch.ids) ? patch.ids.map(Number) : []
    const dur = Number(b.duration || state.duration || 90)
    if (wanted.length) {
      if (!wanted.every(id => state.tables.some(t => t.id === id))) throw new ApiError(400, '없는 테이블 ID입니다.')
      if (capacityOf(state, wanted) < Number(b.num)) throw new ApiError(409, `지정한 테이블은 ${capacityOf(state, wanted)}석이라 ${b.num}명을 앉힐 수 없습니다.`)
      const clash = clashes(state, { ...b, ids: wanted, duration: dur }, target.index, nowMs)
      if (clash.length) throw new ApiError(409, `지정한 테이블이 ${clash.map(x => `${x.time} ${x.name} ${x.num}명`).join(', ')} 예약과 겹칩니다.`, { ok: false, code: 'clash' })
    }
    b.ids = wanted
    b.serverTouchedAt = nowIso
  }

  if (patch.status !== undefined) {
    const allowed = ['확정', '대기', '취소', '노쇼', '퇴점', '이용 중', '현장 대기']
    if (!allowed.includes(patch.status)) throw new ApiError(400, `상태는 ${allowed.join(', ')} 중 하나여야 합니다.`)
    const dur = Number(b.duration || state.duration || 90)
    if (patch.status === '확정') {
      if (!b.ids?.length || capacityOf(state, b.ids) < Number(b.num) || clashes(state, { ...b, ids: b.ids, duration: dur }, target.index, nowMs).length) {
        const options = optionsFor(state, { ...b, duration: dur }, target.index, nowMs)
        if (!options.length) throw new ApiError(409, '확정할 수 있는 빈 테이블이 없습니다. 시간이나 인원을 조정해 주세요.', { ok: false, code: 'full' })
        b.ids = options[0]
      }
      b.status = '확정'
      delete b.staffReason
      draftMessage(state, b, old, nowMs)
      clearCallReviews(state, b)
    } else {
      b.status = patch.status
      if (['취소', '노쇼', '퇴점'].includes(patch.status)) {
        b.closedAt = nowIso
        if (patch.status === '취소') b.cancelledAt = nowIso
        clearCallReviews(state, b)
      }
      if (patch.status === '대기') b.staffReason = exceptionSummary(state, b)
    }
    b.serverTouchedAt = nowIso
  }

  b.updatedAt = nowIso
  return { ok: true, reservation: b, bookingIndex: target.index, message: `예약이 업데이트되었습니다(예약번호 ${b.id}, 상태 ${b.status}).` }
}

// ---------- KAT 웹훅 → 통화 기록 ----------

function callTitleFrom(state, data, text, matched) {
  if (data.status === 'MISSED' || data.status === 'REJECTED') return '부재중 전화'
  if (matched) return matched.status === '대기' ? '예약 요청' : '예약 접수'
  const s = `${data.summary || ''} ${text || ''}`
  if (/직원\s*(연결|상담|요청)|상담원\s*연결/.test(s)) return '직원 확인 요청'
  if (/예약/.test(s) && /(변경|취소)/.test(s)) return '예약 변경·취소'
  if (/예약|자리|방문/.test(s)) return '예약 문의'
  if (/주차/.test(s)) return '주차 문의'
  if (/메뉴|가격|칼국수|수육|만두/.test(s)) return '메뉴 문의'
  if (/영업|몇\s*시|마감|휴무/.test(s)) return '영업시간 문의'
  if (/위치|주소|어디/.test(s)) return '위치 문의'
  return '전화 문의'
}

export function recordCallCompleted(state, data, event, nowMs = Date.now()) {
  const callHistoryId = data.callHistoryId
  if (!callHistoryId) return null
  const id = `kat_${callHistoryId}`

  const sttAI = Array.isArray(data.sttAI) ? data.sttAI : []
  const sttDirect = Array.isArray(data.sttDirect) ? data.sttDirect : []
  const turns = []
  sttAI.forEach((x, i) => turns.push({ t: Number(x.timestamp ?? i), order: i, me: x.role === 'customer' ? 1 : 0, text: clean(x.text) }))
  sttDirect.forEach((x, i) => turns.push({ t: Number(x.timestamp ?? i), order: 10000 + i, me: x.role === 'agent' ? 0 : 1, text: clean(x.text) }))
  turns.sort((a, b) => (a.t - b.t) || (a.order - b.order))
  const logs = turns.filter(x => x.text).map(x => [x.me, x.text])
  const spoken = logs.map(x => x[1]).join(' ')

  let matchedIndex = -1
  for (let i = state.book.length - 1; i >= 0; i--) {
    if (state.book[i].katCallId === callHistoryId) { matchedIndex = i; break }
  }
  const matched = matchedIndex >= 0 ? state.book[matchedIndex] : null

  const started = isoToKst(data.startedAt) || isoToKst(data.completedAt) || isoToKst(event?.timestamp) || { date: kstDate(new Date(nowMs)), time: kstTime(new Date(nowMs)), ms: nowMs }
  const tag = clean(data.tag) || 'UNKNOWN'
  const status = clean(data.status) || 'UNKNOWN'
  const summary = clean(data.summary)
    || logs.filter(x => x[0] === 1).map(x => x[1]).join(' ').slice(0, 200)
    || (status === 'MISSED' ? '부재중 전화 (응대 없음)' : '통화 요약 없음')
  const follow = ['AI_TO_DIRECT', 'DIRECT'].includes(tag)
    || /직원|확인\s*필요|단체|변경|취소/.test(summary)
    || !!(matched && matched.status === '대기')
  const pending = state.pendingRecordings?.[callHistoryId]
  const recordings = data.recordings || pending?.recordings || null

  const call = {
    id,
    source: 'KAT',
    katCallId: callHistoryId,
    callHistoryId,
    title: callTitleFrom(state, { ...data, status, summary }, spoken, matched),
    date: started.date,
    time: started.time,
    summary,
    follow,
    review: !!(matched && matched.status === '대기'),
    logs,
    duration: Number(data.duration || 0),
    status, tag,
    fromNumber: data.fromNumber || null,
    toNumber: data.toNumber || null,
    isInbound: data.isInbound ?? true,
    groupId: data.groupId ?? null,
    channelId: data.channelId ?? null,
    sttAI,
    sttDirect,
    recordings,
    recordingDownloadUrl: pending?.downloadUrl || data.downloadUrl || null,
    recordingStatus: data.recordings ? 'COMPLETED' : (pending?.status || null),
    startedAt: data.startedAt || null,
    completedAt: data.completedAt || null,
    ts: started.ms || nowMs,
    receivedAt: new Date(nowMs).toISOString(),
    updatedAt: new Date(nowMs).toISOString(),
    flagsAt: new Date(nowMs).toISOString(),
  }
  if (matched) {
    call.booking = matchedIndex
    call.bookingId = matched.id
  }
  if (pending) delete state.pendingRecordings[callHistoryId]

  const existing = state.calls.findIndex(c => c.id === id || c.katCallId === callHistoryId)
  if (existing >= 0) state.calls[existing] = { ...state.calls[existing], ...call }
  else state.calls.unshift(call)
  return call
}

export function recordRecordingEvent(state, data, eventType, nowMs = Date.now()) {
  const callHistoryId = data.callHistoryId
  if (!callHistoryId) return null
  const status = eventType === 'RECORDING_FAILED' ? 'FAILED' : clean(data.status) || 'COMPLETED'
  const payload = {
    recordings: data.recordings || null,
    downloadUrl: data.downloadUrl || null,
    status,
    duration: data.duration ?? null,
    receivedAt: new Date(nowMs).toISOString(),
  }
  const idx = state.calls.findIndex(c => c.katCallId === callHistoryId || c.id === `kat_${callHistoryId}`)
  if (idx >= 0) {
    const c = state.calls[idx]
    if (payload.recordings) c.recordings = payload.recordings
    if (payload.downloadUrl) c.recordingDownloadUrl = payload.downloadUrl
    c.recordingStatus = status
    c.updatedAt = new Date(nowMs).toISOString()
    return c
  }
  state.pendingRecordings[callHistoryId] = payload
  return payload
}

export function logKatEvent(state, event, nowMs = Date.now()) {
  if (!event?.eventType) return null
  let brief = ''
  try {
    const d = event.data || {}
    brief = [d.callHistoryId && `call=${d.callHistoryId}`, d.type && `type=${d.type}`, d.fromNumber && `from=${d.fromNumber}`, d.senderPhoneNumber && `from=${d.senderPhoneNumber}`]
      .filter(Boolean).join(' ')
  } catch { brief = '' }
  const item = {
    eventId: event.eventId || null,
    eventType: event.eventType,
    timestamp: event.timestamp || null,
    receivedAt: new Date(nowMs).toISOString(),
    isTest: !!event.isTest,
    brief,
  }
  state.katEvents = [item, ...(state.katEvents || [])].slice(0, 50)
  return item
}

// 전체 상태 병합: 로컬 저장(PUT /api/state)과 KAT(전화 도구·웹훅)이 동시에 바꾼 내용을 잃지 않게 한다.
// baseRevision이 있는 정상 저장은 repo.replaceState가 revision 일치/409 충돌을 먼저 판정하고,
// 이 함수는 ① baseRevision 없는 레거시 저장 ② 첫 브라우저 마이그레이션 병합에 쓰인다.
// - 웹 스냅샷에서 빠진 서버 예약/통화는 삭제 의사(opts.deleted)가 명시되지 않은 한 보존한다.
// - KAT이 더 최근에 생성/변경한 예약은 serverTouchedAt 비교로 서버 값을 유지한다.
// - 통화는 웹 UI가 바꾸는 확인 플래그(follow/review)만 시각 비교로 반영하고 웹훅 내용은 서버 값을 유지한다.
export function mergeStates(current, incoming, opts = {}) {
  if (!current) return ensureIds(incoming)
  const out = { ...incoming }
  const deletedBook = new Set((opts.deleted?.bookIds || []).map(String))
  const deletedCalls = new Set((opts.deleted?.callIds || []).map(String))
  const deletedOrders = new Set((opts.deleted?.orderIds || []).map(String))

  const curBook = Array.isArray(current.book) ? current.book : []
  const curById = new Map(curBook.map((b, i) => [b.id, { b, i }]))
  const inBook = (Array.isArray(incoming.book) ? incoming.book.slice() : [])
    .filter(b => !b?.id || !deletedBook.has(String(b.id)))
  const inIds = new Set(inBook.map(b => b.id).filter(Boolean))
  const mergedBook = inBook.map(b => {
    const c = curById.get(b.id)
    if (!c) return b
    // 서버(KAT 전화/도구)가 웹 스냅샷보다 나중에 손댄 예약은 서버 값 유지
    if (c.b.serverTouchedAt && (!b.serverTouchedAt || String(c.b.serverTouchedAt) > String(b.serverTouchedAt))) return c.b
    return b
  })
  // 웹 스냅샷에 없는 서버 예약(KAT 전화로 들어온 예약 포함) 보존
  for (const b of curBook) {
    if (b.id && !inIds.has(b.id) && !deletedBook.has(String(b.id))) mergedBook.push(b)
  }
  out.book = mergedBook

  const curCalls = Array.isArray(current.calls) ? current.calls : []
  const curCallsById = new Map(curCalls.filter(c => c.id).map(c => [c.id, c]))
  const inCalls = (Array.isArray(incoming.calls) ? incoming.calls.slice() : [])
    .filter(c => !c?.id || !deletedCalls.has(String(c.id)))
  const seenCalls = new Set()
  const mergedCalls = []
  for (const ic of inCalls) {
    const key = ic.id || null
    if (key) seenCalls.add(key)
    const cc = key ? curCallsById.get(key) : null
    mergedCalls.push(cc ? mergeCallRecord(cc, ic) : ic)
  }
  for (const cc of curCalls) {
    if (cc.id && !seenCalls.has(cc.id) && !deletedCalls.has(String(cc.id))) mergedCalls.push(cc)
  }
  const tsOf = c => Number(c.ts) || (isYmd(c.date) && isHm(c.time) ? stamp(c.date, c.time) : 0)
  mergedCalls.sort((a, b) => tsOf(b) - tsOf(a))
  out.calls = mergedCalls

  const curOrders = Array.isArray(current.orders) ? current.orders : []
  const inOrders = (Array.isArray(incoming.orders) ? incoming.orders.slice() : [])
    .filter(o => !o?.id || !deletedOrders.has(String(o.id)))
  const orderIds = new Set(inOrders.map(o => o.id))
  out.orders = inOrders.concat(curOrders.filter(o => !orderIds.has(o.id) && !deletedOrders.has(String(o.id))))

  const inSeq = incoming.seq || {}, curSeq = current.seq || {}
  out.seq = {
    bk: Math.max(Number(inSeq.bk || 0), Number(curSeq.bk || 0)),
    call: Math.max(Number(inSeq.call || 0), Number(curSeq.call || 0)),
  }
  const curEvents = Array.isArray(current.katEvents) ? current.katEvents : []
  const inEvents = Array.isArray(incoming.katEvents) ? incoming.katEvents : []
  const evSeen = new Set()
  out.katEvents = inEvents.concat(curEvents)
    .filter(e => { const k = e.eventId || JSON.stringify(e); if (evSeen.has(k)) return false; evSeen.add(k); return true })
    .slice(0, 50)
  out.pendingRecordings = { ...(current.pendingRecordings || {}), ...(incoming.pendingRecordings || {}) }
  const inIdem = { ...(incoming.idempotency || {}) }
  for (const [k, v] of Object.entries(current.idempotency || {})) {
    if (!(k in inIdem)) inIdem[k] = v
  }
  const idemEntries = Object.entries(inIdem)
  if (idemEntries.length > 100) {
    idemEntries.sort((a, b) => (a[1]?.at || 0) - (b[1]?.at || 0))
    for (const [k] of idemEntries.slice(0, idemEntries.length - 100)) delete inIdem[k]
  }
  out.idempotency = inIdem
  return ensureIds(out)
}

// 같은 통화의 서버(웹훅) 기록과 웹 스냅샷을 합친다.
function mergeCallRecord(cur, inc) {
  const curStamp = String(cur.updatedAt || cur.receivedAt || '')
  const incStamp = String(inc.updatedAt || inc.receivedAt || '')
  const merged = { ...cur, ...inc }
  if (curStamp > incStamp) {
    // 서버 웹훅이 이후에 갱신함 → 통화 내용은 서버 값 유지, 웹이 이후에 바꾼 확인 플래그만 반영
    Object.assign(merged, cur)
    const incFlags = String(inc.flagsAt || '')
    if (incFlags && incFlags > String(cur.flagsAt || curStamp)) {
      merged.follow = inc.follow
      merged.review = inc.review
      merged.flagsAt = inc.flagsAt
    }
  } else if (cur.flagsAt && String(cur.flagsAt) > String(inc.flagsAt || incStamp)) {
    merged.follow = cur.follow
    merged.review = cur.review
    merged.flagsAt = cur.flagsAt
  }
  return merged
}
