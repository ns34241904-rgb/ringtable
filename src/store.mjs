// 저장소 추상화 — DATABASE_URL 이 있으면 PostgreSQL(네이버클라우드 Cloud DB for PostgreSQL 호환),
// 없으면 로컬 JSON 파일(data/ringtable.json)에 저장한다.
import fs from 'node:fs/promises'
import path from 'node:path'

export class JsonStore {
  constructor(dataDir) {
    this.kind = 'json'
    this.dataDir = dataDir
    this.file = path.join(dataDir, 'ringtable.json')
    this.record = { revision: 0, updatedAt: null, state: null, processedEvents: [] }
    this.chain = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true })
    await fs.mkdir(path.join(this.dataDir, 'recordings'), { recursive: true })
    try {
      const raw = await fs.readFile(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        this.record = {
          revision: Number(parsed.revision || 0),
          updatedAt: parsed.updatedAt || null,
          state: parsed.state || null,
          processedEvents: Array.isArray(parsed.processedEvents) ? parsed.processedEvents : [],
        }
      }
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('[store] 기존 JSON 파일을 읽지 못해 새로 시작합니다:', err.message)
    }
  }

  async loadAll() {
    if (!this.record.state) return null
    return { revision: this.record.revision, updatedAt: this.record.updatedAt, state: this.record.state }
  }

  async saveAll(state, revision) {
    const prev = this.chain
    let release
    this.chain = new Promise(r => { release = r })
    await prev
    try {
      this.record.state = state
      this.record.revision = revision
      this.record.updatedAt = new Date().toISOString()
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`
      await fs.writeFile(tmp, JSON.stringify(this.record), 'utf8')
      await fs.rename(tmp, this.file)
    } finally {
      release()
    }
  }

  async hasEvent(eventId) {
    if (!eventId) return false
    return this.record.processedEvents.some(e => e.eventId === eventId)
  }

  async addEvent(eventId, eventType, payload) {
    if (!eventId) return
    this.record.processedEvents.push({ eventId, eventType: eventType || null, receivedAt: new Date().toISOString() })
    // 오래된 이벤트 기록은 1,000건만 유지
    if (this.record.processedEvents.length > 1000) {
      this.record.processedEvents = this.record.processedEvents.slice(-1000)
    }
    try {
      const tmp = `${this.file}.ev.${process.pid}.${Date.now()}.tmp`
      await fs.writeFile(tmp, JSON.stringify(this.record), 'utf8')
      await fs.rename(tmp, this.file)
    } catch (err) {
      console.warn('[store] 이벤트 기록 저장 실패:', err.message)
    }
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
  }

  async loadAll() {
    const r = await this.pool.query('SELECT data, revision, updated_at FROM ringtable_state WHERE id = 1')
    if (!r.rows.length) return null
    const row = r.rows[0]
    return { revision: Number(row.revision), updatedAt: row.updated_at?.toISOString?.() || null, state: row.data }
  }

  async saveAll(state, revision) {
    await this.pool.query(
      `INSERT INTO ringtable_state (id, data, revision, updated_at)
       VALUES (1, $1::jsonb, $2, now())
       ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, revision = EXCLUDED.revision, updated_at = now()`,
      [JSON.stringify(state), revision],
    )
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
