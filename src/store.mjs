// 저장소 추상화 — DATABASE_URL 이 있으면 PostgreSQL(네이버클라우드 Cloud DB for PostgreSQL 호환),
// 없으면 로컬 JSON 파일(data/ringtable.json)에 저장한다.
//
// 다중 매장(multi-store) 저장 구조 (schema 2):
//   stores:  { [storeId]: { id, name, phone, createdAt, revision, updatedAt, state } }
//   users:   [ { id, username, passwordHash, role: 'admin'|'store', storeId, createdAt } ]
//   sessions:[ { tokenHash, userId, createdAt, expiresAt } ]  ← 무작위 토큰의 SHA-256 해시만 저장
//   processedEvents: [ { eventId, eventType, receivedAt } ]
// 기존 단일 매장 JSON({ revision, updatedAt, state, processedEvents })은
// init() 에서 자동으로 기본 매장(default)으로 마이그레이션한다.
import fs from 'node:fs/promises'
import path from 'node:path'

export const DEFAULT_STORE_ID = 'default'
export const DEFAULT_STORE_NAME = '소담식당'

function normalizeUser(u) {
  return {
    id: String(u.id),
    username: String(u.username || '').trim().toLowerCase(),
    passwordHash: String(u.passwordHash || ''),
    role: u.role === 'admin' ? 'admin' : 'store',
    storeId: u.role === 'admin' ? null : (u.storeId ? String(u.storeId) : null),
    createdAt: u.createdAt || new Date().toISOString(),
  }
}

function storeMeta(s) {
  return {
    id: s.id,
    name: s.name || '',
    phone: s.phone || '',
    createdAt: s.createdAt || null,
    revision: Number(s.revision || 0),
    updatedAt: s.updatedAt || null,
  }
}

export class JsonStore {
  constructor(dataDir) {
    this.kind = 'json'
    this.dataDir = dataDir
    this.file = path.join(dataDir, 'ringtable.json')
    this.data = { schema: 2, stores: {}, users: [], sessions: {}, processedEvents: [] }
    this.chain = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true })
    await fs.mkdir(path.join(this.dataDir, 'recordings'), { recursive: true })
    let parsed = null
    try {
      parsed = JSON.parse(await fs.readFile(this.file, 'utf8'))
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('[store] 기존 JSON 파일을 읽지 못해 새로 시작합니다:', err.message)
    }
    if (!parsed || typeof parsed !== 'object') return
    if (parsed.stores && typeof parsed.stores === 'object' && !Array.isArray(parsed.stores)) {
      // schema 2 (다중 매장)
      const stores = {}
      for (const [id, s] of Object.entries(parsed.stores)) {
        if (!s || typeof s !== 'object') continue
        stores[id] = {
          id: s.id || id,
          name: s.name || '',
          phone: s.phone || '',
          createdAt: s.createdAt || null,
          revision: Number(s.revision || 0),
          updatedAt: s.updatedAt || null,
          state: s.state || null,
        }
      }
      this.data = {
        schema: 2,
        stores,
        users: Array.isArray(parsed.users) ? parsed.users.filter(u => u && u.id).map(normalizeUser) : [],
        sessions: parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions) ? parsed.sessions : {},
        processedEvents: Array.isArray(parsed.processedEvents) ? parsed.processedEvents : [],
      }
      return
    }
    if (parsed.state || parsed.revision !== undefined) {
      // schema 1 (단일 매장) → 기본 매장(default)으로 마이그레이션
      const name = (parsed.state && typeof parsed.state.shop === 'string' && parsed.state.shop.trim()) || DEFAULT_STORE_NAME
      this.data = {
        schema: 2,
        stores: {
          [DEFAULT_STORE_ID]: {
            id: DEFAULT_STORE_ID,
            name,
            phone: '',
            createdAt: parsed.updatedAt || new Date().toISOString(),
            revision: Number(parsed.revision || 0),
            updatedAt: parsed.updatedAt || null,
            state: parsed.state || null,
          },
        },
        users: [],
        sessions: {},
        processedEvents: Array.isArray(parsed.processedEvents) ? parsed.processedEvents : [],
      }
      await this.#flush()
      console.log('[store] 기존 단일 매장 데이터를 다중 매장 형식(기본 매장 default)으로 마이그레이션했습니다.')
    }
  }

  async #exclusive(fn) {
    const prev = this.chain
    let release
    this.chain = new Promise(r => { release = r })
    await prev
    try {
      return await fn()
    } finally {
      release()
    }
  }

  async #flush() {
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
    await fs.writeFile(tmp, JSON.stringify(this.data), 'utf8')
    await fs.rename(tmp, this.file)
  }

  // ---- 매장 ----
  async listStores() {
    return Object.values(this.data.stores).map(storeMeta)
  }

  async getStoreMeta(storeId) {
    const s = this.data.stores[storeId]
    return s ? storeMeta(s) : null
  }

  async createStore({ id, name, phone = '' }) {
    return this.#exclusive(async () => {
      if (this.data.stores[id]) return null
      const rec = { id, name: String(name || ''), phone: String(phone || ''), createdAt: new Date().toISOString(), revision: 0, updatedAt: null, state: null }
      this.data.stores[id] = rec
      await this.#flush()
      return storeMeta(rec)
    })
  }

  async loadStore(storeId) {
    const s = this.data.stores[storeId]
    if (!s || !s.state) return null
    return { revision: Number(s.revision || 0), updatedAt: s.updatedAt || null, state: s.state }
  }

  // expectedRevision을 넘기면 현재 저장된 revision과 같을 때만 저장한다(낙관적 잠금).
  async saveStore(storeId, state, revision, expectedRevision) {
    return this.#exclusive(async () => {
      const s = this.data.stores[storeId]
      if (!s) return false
      if (expectedRevision !== undefined && expectedRevision !== null && Number(s.revision || 0) !== Number(expectedRevision)) {
        return false
      }
      s.state = state
      s.revision = Number(revision)
      s.updatedAt = new Date().toISOString()
      await this.#flush()
      return true
    })
  }

  // ---- 사용자 ----
  async listUsers() {
    return this.data.users.map(u => ({ ...u }))
  }

  async findUserByUsername(username) {
    const name = String(username || '').trim().toLowerCase()
    if (!name) return null
    const u = this.data.users.find(x => x.username === name)
    return u ? { ...u } : null
  }

  async findUserById(id) {
    const u = this.data.users.find(x => x.id === id)
    return u ? { ...u } : null
  }

  async createUser({ id, username, passwordHash, role = 'store', storeId = null, createdAt }) {
    return this.#exclusive(async () => {
      const name = String(username || '').trim().toLowerCase()
      if (!name || this.data.users.some(u => u.username === name)) return null
      const u = normalizeUser({ id, username: name, passwordHash, role, storeId, createdAt: createdAt || new Date().toISOString() })
      this.data.users.push(u)
      await this.#flush()
      return { ...u }
    })
  }

  async updateUserPassword(userId, passwordHash) {
    return this.#exclusive(async () => {
      const u = this.data.users.find(x => x.id === userId)
      if (!u) return false
      u.passwordHash = passwordHash
      await this.#flush()
      return true
    })
  }

  // ---- 세션 ----
  async createSession({ tokenHash, userId, expiresAt }) {
    return this.#exclusive(async () => {
      const now = Date.now()
      // 만료된 세션 정리
      for (const [k, s] of Object.entries(this.data.sessions)) {
        if (!s || Date.parse(s.expiresAt) <= now) delete this.data.sessions[k]
      }
      this.data.sessions[tokenHash] = { tokenHash, userId, createdAt: new Date().toISOString(), expiresAt }
      await this.#flush()
      return true
    })
  }

  async getSession(tokenHash) {
    const s = this.data.sessions[tokenHash]
    return s ? { ...s } : null
  }

  async deleteSession(tokenHash) {
    return this.#exclusive(async () => {
      if (!this.data.sessions[tokenHash]) return false
      delete this.data.sessions[tokenHash]
      await this.#flush()
      return true
    })
  }

  async deleteSessionsForUser(userId, exceptTokenHash = null) {
    return this.#exclusive(async () => {
      let changed = false
      for (const [k, s] of Object.entries(this.data.sessions)) {
        if (s && s.userId === userId && k !== exceptTokenHash) { delete this.data.sessions[k]; changed = true }
      }
      if (changed) await this.#flush()
      return changed
    })
  }

  // ---- 웹훅 이벤트 중복 방지(전역) ----
  async hasEvent(eventId) {
    if (!eventId) return false
    return this.data.processedEvents.some(e => e.eventId === eventId)
  }

  async addEvent(eventId, eventType, payload) {
    if (!eventId) return
    await this.#exclusive(async () => {
      this.data.processedEvents.push({ eventId, eventType: eventType || null, receivedAt: new Date().toISOString() })
      if (this.data.processedEvents.length > 1000) {
        this.data.processedEvents = this.data.processedEvents.slice(-1000)
      }
      try {
        await this.#flush()
      } catch (err) {
        console.warn('[store] 이벤트 기록 저장 실패:', err.message)
      }
    })
  }

  async close() {}
}

export class PgStore {
  constructor(connectionString) {
    this.kind = 'postgres'
    this.connectionString = connectionString
    this.pool = null
  }

  async init() {
    const { default: pg } = await import('pg')
    const sslMode = String(process.env.DATABASE_SSL ?? process.env.PGSSLMODE ?? '').toLowerCase()
    const ssl = sslMode === 'false' || sslMode === 'disable'
      ? false
      : { rejectUnauthorized: false }
    this.pool = new pg.Pool({ connectionString: this.connectionString, ssl, max: 5 })
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ringtable_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        data JSONB NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ringtable_kat_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT,
        payload JSONB,
        received_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ringtable_stores (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        data JSONB,
        revision INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ
      )
    `)
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ringtable_users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'store',
        store_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS ringtable_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        expires_at TIMESTAMPTZ NOT NULL
      )
    `)
    // 기존 단일 매장 데이터(ringtable_state id=1) → 기본 매장(default)으로 마이그레이션
    const cnt = await this.pool.query('SELECT count(*)::int AS n FROM ringtable_stores')
    if (Number(cnt.rows[0]?.n || 0) === 0) {
      const old = await this.pool.query('SELECT data, revision, updated_at FROM ringtable_state WHERE id = 1')
      if (old.rows.length) {
        const row = old.rows[0]
        const name = (row.data && typeof row.data.shop === 'string' && row.data.shop.trim()) || DEFAULT_STORE_NAME
        await this.pool.query(
          `INSERT INTO ringtable_stores (id, name, phone, data, revision, created_at, updated_at)
           VALUES ($1, $2, '', $3::jsonb, $4, COALESCE($5, now()), $5)
           ON CONFLICT (id) DO NOTHING`,
          [DEFAULT_STORE_ID, name, JSON.stringify(row.data || null), Number(row.revision || 0), row.updated_at || null],
        )
        if (row.data) console.log('[store] 기존 단일 매장 데이터를 다중 매장 형식(기본 매장 default)으로 마이그레이션했습니다.')
      }
    }
  }

  async listStores() {
    const r = await this.pool.query('SELECT id, name, phone, created_at, revision, updated_at FROM ringtable_stores ORDER BY created_at ASC, id ASC')
    return r.rows.map(row => ({
      id: row.id, name: row.name || '', phone: row.phone || '',
      createdAt: row.created_at?.toISOString?.() || null,
      revision: Number(row.revision || 0),
      updatedAt: row.updated_at?.toISOString?.() || null,
    }))
  }

  async getStoreMeta(storeId) {
    const r = await this.pool.query('SELECT id, name, phone, created_at, revision, updated_at FROM ringtable_stores WHERE id = $1', [storeId])
    if (!r.rows.length) return null
    const row = r.rows[0]
    return {
      id: row.id, name: row.name || '', phone: row.phone || '',
      createdAt: row.created_at?.toISOString?.() || null,
      revision: Number(row.revision || 0),
      updatedAt: row.updated_at?.toISOString?.() || null,
    }
  }

  async createStore({ id, name, phone = '' }) {
    const r = await this.pool.query(
      `INSERT INTO ringtable_stores (id, name, phone, data, revision, created_at, updated_at)
       VALUES ($1, $2, $3, NULL, 0, now(), NULL)
       ON CONFLICT (id) DO NOTHING
       RETURNING id, name, phone, created_at, revision, updated_at`,
      [id, String(name || ''), String(phone || '')],
    )
    if (!r.rows.length) return null
    const row = r.rows[0]
    return {
      id: row.id, name: row.name || '', phone: row.phone || '',
      createdAt: row.created_at?.toISOString?.() || null, revision: 0, updatedAt: null,
    }
  }

  async loadStore(storeId) {
    const r = await this.pool.query('SELECT data, revision, updated_at FROM ringtable_stores WHERE id = $1', [storeId])
    if (!r.rows.length) return null
    const row = r.rows[0]
    if (!row.data) return null
    return { revision: Number(row.revision || 0), updatedAt: row.updated_at?.toISOString?.() || null, state: row.data }
  }

  // expectedRevision을 넘기면 조건부(CAS) UPDATE로 저장해, 다른 인스턴스가 먼저 저장한 경우 false를 돌려준다.
  async saveStore(storeId, state, revision, expectedRevision) {
    if (expectedRevision !== undefined && expectedRevision !== null) {
      const r = await this.pool.query(
        `UPDATE ringtable_stores SET data = $1::jsonb, revision = $2, updated_at = now()
         WHERE id = $3 AND revision = $4 AND data IS NOT NULL`,
        [JSON.stringify(state), revision, storeId, expectedRevision],
      )
      if (r.rowCount > 0) return true
      // 최초 상태 저장(revision 0 기대, 아직 data 없음)만 조건부 UPDATE 허용
      if (Number(expectedRevision) === 0) {
        const r2 = await this.pool.query(
          `UPDATE ringtable_stores SET data = $1::jsonb, revision = $2, updated_at = now()
           WHERE id = $3 AND revision = 0 AND data IS NULL`,
          [JSON.stringify(state), revision, storeId],
        )
        return r2.rowCount > 0
      }
      return false
    }
    const r = await this.pool.query(
      `UPDATE ringtable_stores SET data = $1::jsonb, revision = $2, updated_at = now() WHERE id = $3`,
      [JSON.stringify(state), revision, storeId],
    )
    return r.rowCount > 0
  }

  // ---- 사용자 ----
  async listUsers() {
    const r = await this.pool.query('SELECT id, username, password_hash, role, store_id, created_at FROM ringtable_users ORDER BY created_at ASC, id ASC')
    return r.rows.map(row => normalizeUser({
      id: row.id, username: row.username, passwordHash: row.password_hash, role: row.role,
      storeId: row.store_id, createdAt: row.created_at?.toISOString?.() || null,
    }))
  }

  async findUserByUsername(username) {
    const name = String(username || '').trim().toLowerCase()
    if (!name) return null
    const r = await this.pool.query('SELECT id, username, password_hash, role, store_id, created_at FROM ringtable_users WHERE username = $1', [name])
    if (!r.rows.length) return null
    const row = r.rows[0]
    return normalizeUser({
      id: row.id, username: row.username, passwordHash: row.password_hash, role: row.role,
      storeId: row.store_id, createdAt: row.created_at?.toISOString?.() || null,
    })
  }

  async findUserById(id) {
    const r = await this.pool.query('SELECT id, username, password_hash, role, store_id, created_at FROM ringtable_users WHERE id = $1', [id])
    if (!r.rows.length) return null
    const row = r.rows[0]
    return normalizeUser({
      id: row.id, username: row.username, passwordHash: row.password_hash, role: row.role,
      storeId: row.store_id, createdAt: row.created_at?.toISOString?.() || null,
    })
  }

  async createUser({ id, username, passwordHash, role = 'store', storeId = null, createdAt }) {
    const name = String(username || '').trim().toLowerCase()
    if (!name) return null
    try {
      await this.pool.query(
        `INSERT INTO ringtable_users (id, username, password_hash, role, store_id, created_at)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()))`,
        [id, name, passwordHash, role === 'admin' ? 'admin' : 'store', role === 'admin' ? null : storeId, createdAt || null],
      )
    } catch (err) {
      if (err.code === '23505') return null // unique_violation
      throw err
    }
    return { id, username: name, passwordHash, role: role === 'admin' ? 'admin' : 'store', storeId: role === 'admin' ? null : storeId, createdAt: createdAt || new Date().toISOString() }
  }

  async updateUserPassword(userId, passwordHash) {
    const r = await this.pool.query('UPDATE ringtable_users SET password_hash = $1 WHERE id = $2', [passwordHash, userId])
    return r.rowCount > 0
  }

  // ---- 세션 ----
  async createSession({ tokenHash, userId, expiresAt }) {
    await this.pool.query('DELETE FROM ringtable_sessions WHERE expires_at <= now()')
    await this.pool.query(
      `INSERT INTO ringtable_sessions (token_hash, user_id, created_at, expires_at)
       VALUES ($1, $2, now(), $3) ON CONFLICT (token_hash) DO UPDATE SET user_id = EXCLUDED.user_id, expires_at = EXCLUDED.expires_at`,
      [tokenHash, userId, expiresAt],
    )
    return true
  }

  async getSession(tokenHash) {
    const r = await this.pool.query('SELECT token_hash, user_id, created_at, expires_at FROM ringtable_sessions WHERE token_hash = $1', [tokenHash])
    if (!r.rows.length) return null
    const row = r.rows[0]
    return { tokenHash: row.token_hash, userId: row.user_id, createdAt: row.created_at?.toISOString?.() || null, expiresAt: row.expires_at?.toISOString?.() || null }
  }

  async deleteSession(tokenHash) {
    const r = await this.pool.query('DELETE FROM ringtable_sessions WHERE token_hash = $1', [tokenHash])
    return r.rowCount > 0
  }

  async deleteSessionsForUser(userId, exceptTokenHash = null) {
    const r = await this.pool.query(
      'DELETE FROM ringtable_sessions WHERE user_id = $1 AND ($2::text IS NULL OR token_hash <> $2)',
      [userId, exceptTokenHash],
    )
    return r.rowCount > 0
  }

  async hasEvent(eventId) {
    if (!eventId) return false
    const r = await this.pool.query('SELECT 1 FROM ringtable_kat_events WHERE event_id = $1', [eventId])
    return r.rowCount > 0
  }

  async addEvent(eventId, eventType, payload) {
    if (!eventId) return
    await this.pool.query(
      `INSERT INTO ringtable_kat_events (event_id, event_type, payload)
       VALUES ($1, $2, $3::jsonb) ON CONFLICT (event_id) DO NOTHING`,
      [eventId, eventType || null, JSON.stringify(payload ?? null)],
    )
  }

  async close() {
    await this.pool?.end()
  }
}

export function createStore(env = process.env) {
  if (env.DATABASE_URL) return new PgStore(env.DATABASE_URL)
  const dataDir = path.resolve(env.DATA_DIR || path.join(process.cwd(), 'data'))
  return new JsonStore(dataDir)
}
