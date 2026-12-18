import { defaultState } from './defaults.mjs'
import { normalizeState, mergeStates } from './ringtable.mjs'

// 상태 캐시 + 직렬화된 쓰기 잠금. 모든 변경은 mutate() 안에서만 일어난다.
export class Repository {
  constructor(store) {
    this.store = store
    this.cache = null
    this.chain = Promise.resolve()
  }

  async lock(fn) {
    const p = this.chain.then(fn, fn)
    this.chain = p.then(() => {}, () => {})
    return p
  }

  async init() {
    await this.store.init()
    await this.load()
  }

  async load() {
    if (this.cache) return this.cache
    return this.lock(async () => {
      if (this.cache) return this.cache
      const rec = await this.store.loadAll()
      if (rec && rec.state) {
        const state = normalizeState(rec.state) || defaultState()
        this.cache = { state, revision: Number(rec.revision || 1), updatedAt: rec.updatedAt || new Date().toISOString() }
      } else {
        const state = defaultState()
        state.meta = { ...(state.meta || {}) }
        await this.store.saveAll(state, 1)
        this.cache = { state, revision: 1, updatedAt: new Date().toISOString() }
      }
      return this.cache
    })
  }

  async read() {
    const c = await this.load()
    return { state: c.state, revision: c.revision, updatedAt: c.updatedAt }
  }

  async mutate(fn) {
    await this.load()
    return this.lock(async () => {
      const c = this.cache
      const result = await fn(c.state, c)
      if (result && result.changed === false) return result.value
      c.state.meta = { ...(c.state.meta || {}), serverTouchedAt: new Date().toISOString() }
      c.revision += 1
      c.updatedAt = new Date().toISOString()
      await this.store.saveAll(c.state, c.revision)
      return result && Object.hasOwn(result, 'value') ? result.value : result
    })
  }

  // 클라이언트의 전체 상태 저장(PUT /api/state). 첫 저장은 서버 기본 시드를 대체(마이그레이션)한다.
  async replaceState(incoming, baseRevision) {
    await this.load()
    return this.lock(async () => {
      const c = this.cache
      const cur = c.state
      const firstClientWrite = !cur.meta?.initializedByClient
      let merged
      // 서버 기본 시드가 손대지 않은 상태일 때만 첫 브라우저 저장(마이그레이션)으로 교체한다.
      // 이미 KAT 웹훅/도구가 데이터를 넣었다면 병합해서 잃지 않는다.
      if (firstClientWrite && !cur.meta?.serverTouchedAt && (baseRevision === 0 || baseRevision === undefined || baseRevision === null)) {
        merged = incoming
      } else {
        merged = mergeStates(cur, incoming)
      }
      merged.meta = {
        ...(merged.meta || {}),
        initializedByClient: true,
      }
      c.state = normalizeState(merged)
      c.revision += 1
      c.updatedAt = new Date().toISOString()
      await this.store.saveAll(c.state, c.revision)
      return { state: c.state, revision: c.revision, updatedAt: c.updatedAt }
    })
  }
}
