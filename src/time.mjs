// Asia/Seoul 기준의 날짜·시각 도우미. 서버가 어느 타임존(UTC 등)에서 돌아도 매장 시간(KST)으로 계산한다.
export const KST_OFFSET_MS = 9 * 60 * 60 * 1000
export const WEEKDAY_KO = '일월화수목금토'

export const pad2 = n => String(n).padStart(2, '0')

export function kstParts(date = new Date()) {
  const d = new Date(new Date(date).getTime() + KST_OFFSET_MS)
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    hh: d.getUTCHours(), mm: d.getUTCMinutes(), ss: d.getUTCSeconds(),
  }
}

export function kstDate(date = new Date()) {
  const p = kstParts(date)
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`
}

export function kstTime(date = new Date()) {
  const p = kstParts(date)
  return `${pad2(p.hh)}:${pad2(p.mm)}`
}

export function kstDateTime(date = new Date()) {
  return `${kstDate(date)} ${kstTime(date)}`
}

export function minutesOfDayKst(date = new Date()) {
  const p = kstParts(date)
  return p.hh * 60 + p.mm
}

export function isYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function isHm(s) {
  return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s)
}

export function ymdAdd(ymd, days) {
  const [y, m, d] = ymd.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + days))
  return dt.toISOString().slice(0, 10)
}

// 0=일 ... 6=토
export function ymdWeekday(ymd) {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

export function weekdayKo(ymd) {
  return WEEKDAY_KO[ymdWeekday(ymd)]
}

// TTS가 읽어도 헷갈리지 않는 한글 구어체 날짜 (예: 12월 25일 금요일)
export function dateTextKo(ymd) {
  const [, m, d] = ymd.split('-').map(Number)
  return `${m}월 ${d}일 ${weekdayKo(ymd)}요일`
}

// 순우리말 수 (1~99). 예: 1→한, 2→두, 20→스무, 21→스물한, 30→서른
const NATIVE_ONES = ['', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉']
const NATIVE_TENS = ['', '열', '스물', '서른', '마흔', '쉰', '예순', '일흔', '여든', '아흔']

export function nativeKo(n) {
  const v = Math.trunc(Number(n))
  if (!Number.isFinite(v) || v < 0 || v > 99) return String(n)
  if (v === 0) return '영'
  if (v === 20) return '스무'
  const t = Math.floor(v / 10)
  const o = v % 10
  return (t ? NATIVE_TENS[t] : '') + (o ? NATIVE_ONES[o] : '')
}

// 한자어 수 (가격·시간·분·큰 수). 예: 12→십이, 30→삼십, 105→백오, 500→오백
const SINO_DIGITS = ['영', '일', '이', '삼', '사', '오', '육', '칠', '팔', '구']

export function sinoKo(n) {
  let v = Math.trunc(Number(n))
  if (!Number.isFinite(v) || v < 0) return String(n)
  if (v === 0) return '영'
  let out = ''
  for (const [unit, word] of [[10000, '만'], [1000, '천'], [100, '백']]) {
    if (v >= unit) {
      const q = Math.floor(v / unit)
      out += (q === 1 ? '' : sinoKo(q)) + word
      v %= unit
    }
  }
  if (v >= 10) {
    const t = Math.floor(v / 10)
    out += (t === 1 ? '' : SINO_DIGITS[t]) + '십'
    v %= 10
  }
  if (v > 0) out += SINO_DIGITS[v]
  return out
}

// 손님 인원: 1~99는 순우리말 + '분' (예: 한 분, 세 분, 스무 분), 100 이상은 한자어 + '명'
export function peopleKo(n) {
  const v = Math.trunc(Number(n))
  if (!Number.isFinite(v) || v < 1) return `${n}명`
  if (v < 100) return `${nativeKo(v)} 분`
  return `${sinoKo(v)} 명`
}

// 24시간제 HH:MM → 한글 구어체 시각 (예: 12:00→낮 열두 시, 18:30→오후 여섯 시 반, 13:00→오후 한 시)
const HOUR_NATIVE = ['열두', '한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한']

export function timeTextKo(hm) {
  const s = String(hm || '').trim()
  const m = s.match(/^(\d{1,2}):(\d{2})$/)
  if (!m) return s
  const h = Number(m[1])
  const mm = Number(m[2])
  if (h > 23 || mm > 59) return s
  const period = h < 5 ? '새벽' : h < 12 ? '오전' : h === 12 ? '낮' : '오후'
  const h12 = h % 12 === 0 ? 12 : h % 12
  const hourText = `${HOUR_NATIVE[h12 % 12]} 시`
  if (mm === 0) return `${period} ${hourText}`
  if (mm === 30) return `${period} ${hourText} 반`
  return `${period} ${hourText} ${sinoKo(mm)} 분`
}

// 대체 시간 라벨('2026-12-19 18:30')을 말하기용 한글 시각으로 바꾼다.
export function alternativeTextKo(label) {
  const s = String(label || '').trim()
  const [d, t] = s.split(/\s+/)
  return isYmd(d) && isHm(t) ? `${dateTextKo(d)} ${timeTextKo(t)}` : s
}

export function mins(hm) {
  return Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))
}

export function clock(m) {
  m = ((m % 1440) + 1440) % 1440
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`
}

// KST 기준 epoch ms
export function stamp(date, time) {
  return Date.parse(`${date}T${time}:00+09:00`)
}

export function isoToKst(iso) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return { date: kstDate(d), time: kstTime(d), iso: d.toISOString(), ms: d.getTime() }
}
