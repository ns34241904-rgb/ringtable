import { defaultState } from './defaults.mjs'
import { normalizeState, mergeStates, ApiError } from './ringtable.mjs'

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

  // 클라이언트의 전체 상태 저장(PUT /api/state).
  // - baseRevision이 있으면 낙관적 잠금(낙관적 동시성 제어): 현재 revision과 다르면 아무것도 쓰지 않고
  //   conflict:true 와 함께 최신 상태를 돌려준다(서버가 409로 응답). 클라이언트는 최신 상태와 3-way 병합 후 재시도한다.
  // - baseRevision이 현재 revision과 같으면 클라이언트가 최신 상태를 기준으로 편집한 것이므로 그대로 반영한다
  //   (웹 UI에서 KAT 예약을 수정·취소·삭제한 경우도 의도대로 반영).
  // - baseRevision이 생략된 레거시 호출은 검증 기준이 없으므로 서버에만 있는 예약/통화를 보존하며 안전 병합한다.
  // - 첫 브라우저 저장(서버 기본 시드 마이그레이션)만 예외적으로 baseRevision 0을 허용한다.
  async replaceState(incoming, baseRevision, opts = {}) {
    await this.load()
    return this.lock(async () => {
      const c = this.cache
      const cur = c.state
      const currentRev = c.revision
      const hasBase = baseRevision !== undefined && baseRevision !== null && baseRevision !== ''
      const base = hasBase ? Number(baseRevision) : null
      if (hasBase && (!Number.isInteger(base) || base < 0)) {
        throw new ApiError(400, 'baseRevision은 0 이상의 정수여야 합니다.')
      }

      const firstClientWrite = !cur.meta?.initializedByClient
      const seedPristine = firstClientWrite && !cur.meta?.serverTouchedAt
      const migration = hasBase && base === 0 && seedPristine && currentRev === 1

      if (hasBase && base !== currentRev && !migration) {
        return { conflict: true, state: c.state, revision: c.revision, updatedAt: c.updatedAt }
      }

      let merged
      if (hasBase) {
        // 마이그레이션(base 0, 손대지 않은 시드)이거나 base === currentRev인 최신 기준 저장 → 그대로 반영
        merged = incoming
      } else if (seedPristine) {
        merged = incoming
      } else {
        // 하위 호환: 기준 없는 레거시 저장은 서버 데이터(KAT 예약/통화 등)를 잃지 않게 병합
        merged = mergeStates(cur, incoming, opts)
      }
      merged.meta = {
        ...(merged.meta || {}),
        initializedByClient: true,
      }
      const nextState = normalizeState(merged)
      const nextRev = currentRev + 1
      const saved = await this.store.saveAll(nextState, nextRev, currentRev)
      if (saved === false) {
        // 다른 인스턴스/프로세스가 먼저 저장함 — 최신 저장소 상태를 읽어 충돌로 돌려준다.
        const rec = await this.store.loadAll()
        if (rec && rec.state) {
          const freshState = normalizeState(rec.state) || defaultState()
          this.cache = { state: freshState, revision: Number(rec.revision || 0), updatedAt: rec.updatedAt || new Date().toISOString() }
        }
        return { conflict: true, state: this.cache.state, revision: this.cache.revision, updatedAt: this.cache.updatedAt }
      }
      c.state = nextState
      c.revision = nextRev
      c.updatedAt = new Date().toISOString()
      return { state: c.state, revision: c.revision, updatedAt: c.updatedAt }
    })
  }
}
