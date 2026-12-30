import { defaultState } from './defaults.mjs'
import { normalizeState, mergeStates, ApiError } from './ringtable.mjs'
import { DEFAULT_STORE_ID, DEFAULT_STORE_NAME } from './store.mjs'

// 매장별 상태 캐시 + 직렬화된 쓰기 잠금. 모든 변경은 mutate() 안에서만 일어난다.
// 다중 매장: this.cache 는 Map<storeId, {state, revision, updatedAt}>
export class Repository {
  constructor(store) {
    this.store = store
    this.cache = new Map()
    this.chain = Promise.resolve()
  }

  async lock(fn) {
    const p = this.chain.then(fn, fn)
    this.chain = p.then(() => {}, () => {})
    return p
  }

  async init() {
    await this.store.init()
    const stores = await this.store.listStores()
    if (!stores.length) {
      // 최초 부트스트랩: 기본 매장(default / 소담식당)
      await this.store.createStore({ id: DEFAULT_STORE_ID, name: DEFAULT_STORE_NAME, phone: '' })
      await this.loadStore(DEFAULT_STORE_ID)
    } else if (stores.some(s => s.id === DEFAULT_STORE_ID)) {
      await this.loadStore(DEFAULT_STORE_ID)
    }
  }

  // 특정 매장 상태를 캐시에 올린다. 저장소에 상태가 없으면 기본 시드(defaultState, 매장 이름 반영)를 만들어 저장한다.
  async loadStore(storeId = DEFAULT_STORE_ID) {
    if (this.cache.has(storeId)) return this.cache.get(storeId)
    return this.lock(async () => {
      if (this.cache.has(storeId)) return this.cache.get(storeId)
      const meta = await this.store.getStoreMeta(storeId)
      if (!meta) throw new ApiError(404, '매장을 찾을 수 없습니다.')
      const rec = await this.store.loadStore(storeId)
      if (rec && rec.state) {
        const state = normalizeState(rec.state) || defaultState()
        const entry = { state, revision: Number(rec.revision || 1), updatedAt: rec.updatedAt || new Date().toISOString() }
        this.cache.set(storeId, entry)
        return entry
      }
      const state = defaultState()
      state.shop = meta.name || state.shop
      state.meta = { ...(state.meta || {}) }
      await this.store.saveStore(storeId, state, 1, 0)
      const entry = { state, revision: 1, updatedAt: new Date().toISOString() }
      this.cache.set(storeId, entry)
      return entry
    })
  }

  async read(storeId = DEFAULT_STORE_ID) {
    const c = await this.loadStore(storeId)
    return { state: c.state, revision: c.revision, updatedAt: c.updatedAt, storeId }
  }

  async mutate(fn, storeId = DEFAULT_STORE_ID) {
    await this.loadStore(storeId)
    return this.lock(async () => {
      const c = this.cache.get(storeId)
      const result = await fn(c.state, c)
      if (result && result.changed === false) return result.value
      c.state.meta = { ...(c.state.meta || {}), serverTouchedAt: new Date().toISOString() }
      c.revision += 1
      c.updatedAt = new Date().toISOString()
      await this.store.saveStore(storeId, c.state, c.revision)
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
  async replaceState(incoming, baseRevision, opts = {}, storeId = DEFAULT_STORE_ID) {
    await this.loadStore(storeId)
    return this.lock(async () => {
      const c = this.cache.get(storeId)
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
      const saved = await this.store.saveStore(storeId, nextState, nextRev, currentRev)
      if (saved === false) {
        // 다른 인스턴스/프로세스가 먼저 저장함 — 최신 저장소 상태를 읽어 충돌로 돌려준다.
        const rec = await this.store.loadStore(storeId)
        if (rec && rec.state) {
          const freshState = normalizeState(rec.state) || defaultState()
          this.cache.set(storeId, { state: freshState, revision: Number(rec.revision || 0), updatedAt: rec.updatedAt || new Date().toISOString() })
        }
        const fresh = this.cache.get(storeId)
        return { conflict: true, state: fresh.state, revision: fresh.revision, updatedAt: fresh.updatedAt }
      }
      c.state = nextState
      c.revision = nextRev
      c.updatedAt = new Date().toISOString()
      return { state: c.state, revision: c.revision, updatedAt: c.updatedAt }
    })
  }

  // ---- 매장 관리 ----
  async listStores() {
    return this.store.listStores()
  }

  async getStoreMeta(storeId) {
    return this.store.getStoreMeta(storeId)
  }

  async createStore({ id, name, phone = '' }) {
    const meta = await this.store.createStore({ id, name, phone })
    if (!meta) return null
    await this.loadStore(id) // 기본 시드 테이블 포함 초기 상태 생성
    return meta
  }

  // 요청 하나에 묶인 매장 전용 저장소 파사드
  forStore(storeId = DEFAULT_STORE_ID) {
    const repo = this
    return {
      id: storeId,
      read: () => repo.read(storeId),
      mutate: fn => repo.mutate(fn, storeId),
      replaceState: (incoming, baseRevision, opts) => repo.replaceState(incoming, baseRevision, opts, storeId),
    }
  }
}
