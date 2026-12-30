// 인증 유틸 — Node 내장 crypto.scrypt 비밀번호 해시 + 세션 토큰.
// 외부 npm 패키지 없이 동작한다.
import crypto from 'node:crypto'

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 }
const SCRYPT_PREFIX = 'scrypt'

// 비밀번호 → 'scrypt$<salt base64url>$<hash base64url>'
export function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p })
  return `${SCRYPT_PREFIX}$${salt.toString('base64url')}$${hash.toString('base64url')}`
}

// 저장된 해시와 평문 비교(timingSafeEqual). 형식이 깨졌으면 false.
export function verifyPassword(password, stored) {
  try {
    const parts = String(stored || '').split('$')
    if (parts.length !== 3 || parts[0] !== SCRYPT_PREFIX) return false
    const salt = Buffer.from(parts[1], 'base64url')
    const expected = Buffer.from(parts[2], 'base64url')
    if (!salt.length || !expected.length) return false
    const actual = crypto.scryptSync(String(password), salt, expected.length, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p })
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex')
}

export function newSessionToken() {
  return crypto.randomBytes(32).toString('base64url')
}

export function newId(prefix, bytes = 6) {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`
}

// 안전한 임시 비밀번호(헷갈리는 0/O, 1/l/I 제외)
export function generateTempPassword(length = 12) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const bytes = crypto.randomBytes(length)
  let out = ''
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length]
  return out
}

// 비밀번호 규칙(관리자 생성·초기화·변경 모두 동일). 문제가 없으면 null.
export function passwordProblem(password) {
  const pw = typeof password === 'string' ? password : ''
  if (pw.length < 8) return '비밀번호는 8자 이상이어야 합니다.'
  if (pw.length > 200) return '비밀번호가 너무 깁니다(200자 이하).'
  if (pw !== pw.trim()) return '비밀번호 앞뒤에는 공백을 넣을 수 없습니다.'
  if (/^(.)\1+$/.test(pw)) return '같은 문자만 반복하는 비밀번호는 사용할 수 없습니다.'
  return null
}

// 사용자 아이디 정규화 — 대소문자 구분 없이 소문자로 저장/비교
export function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase()
}
