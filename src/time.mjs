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

export function dateTextKo(ymd) {
  const [, m, d] = ymd.split('-').map(Number)
  return `${m}월 ${d}일 (${weekdayKo(ymd)})`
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
