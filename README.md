# 링테이블 × KAT Cloud 연동 앱

`ringtable-source/RingTable/`(v9)을 기반으로, **KAT Cloud AI 전화 에이전트·웹훅과 실제로 연동되는** 백엔드와 프론트엔드입니다. 원본 소스는 수정하지 않았습니다.

- **프론트엔드** `ui/`: 원본 화면 그대로 + 서버 동기화(4초 폴링·저장 시 PUT)·로컬 `localStorage` 마이그레이션·연락처/녹음/통화 상세 표시 추가
- **백엔드** `server.mjs` + `src/`: 예약 CRUD, KAT 에이전트 도구 3종, KAT 웹훅 수신(서명 검증·중복 차단·통화/녹음 저장)
- **저장소** `src/store.mjs`: `DATABASE_URL`이 있으면 PostgreSQL, 없으면 `data/ringtable.json` (Node.js 22+, 의존성은 `pg` 하나)

## 빠른 시작

```bash
npm install      # 선택(JSON 모드만 쓸 땐 없이도 됨, pg 포함)
npm start        # http://127.0.0.1:8787
npm test         # 스모크 86개 + UI 동기화 37개 + KAT 설정 모의 8개
```

- 배포·KAT 콘솔 등록·네이버클라우드 이전: [DEPLOY.md](DEPLOY.md)
- KAT 에이전트 지시문 v3(도구 연동판): [KAT_AGENT_PROMPT.md](KAT_AGENT_PROMPT.md)
- Render 무료 배포 설정: [render.yaml](render.yaml)

## 폴더 구조

```
ringtable-app/
├─ server.mjs               # HTTP 서버 진입점 (정적 UI + /api/* + /api/kat/*)
├─ package.json             # start 스크립트, pg 의존성
├─ render.yaml              # Render 무료 웹 서비스 블루프린트
├─ DEPLOY.md                # Render / 네이버클라우드 배포, KAT 콘솔 URL·환경변수
├─ KAT_AGENT_PROMPT.md      # KAT 에이전트 지시문 v3
├─ src/
│  ├─ time.mjs              # Asia/Seoul 날짜·시각 계산
│  ├─ defaults.mjs          # 소담식당 기본 상태(테이블·예약 규칙, 샘플 예약·통화 없음)
│  ├─ ringtable.mjs         # 도메인 로직(빈자리·자동배정·예약·웹훅 통화기록)
│  ├─ store.mjs             # JsonStore / PgStore
│  └─ repo.mjs              # 상태 캐시·쓰기 잠금·병합
├─ ui/                      # index.html, app.js(동기화 패치), add.css
├─ scripts/setup-kat.mjs    # KAT 웹훅·도구 자동 등록 스크립트
├─ test/smoke.mjs           # API·도구·웹훅·보안·영속성 테스트
├─ test/ui-sync.mjs         # 프론트엔드 동기화 테스트(실서버 + VM DOM 스텁)
└─ data/                    # JSON 저장·녹음파일 (런타임 생성)
```

## API 한눈에 보기

| 경로 | 용도 |
| --- | --- |
| `GET /api/health` | 헬스 체크 |
| `GET /api/state` · `PUT /api/state` | UI 전체 상태 조회·저장. `baseRevision`(또는 `If-Match`)이 현재 revision과 다르면 `409 REVISION_CONFLICT` + 최신 state 반환(클라이언트가 3-way 병합 후 재시도), 생략된 레거시 저장은 KAT 예약·통화를 보존하며 안전 병합 |
| `GET/POST /api/reservations` · `GET/PATCH/DELETE /api/reservations/:id` | 예약 CRUD |
| `GET /api/calls` · `GET/PATCH /api/calls/:id` | 통화 기록 |
| `POST /api/kat/check-availability` | KAT 도구 — 빈자리 조회(1~4번, 1+2 창가 합석) |
| `POST /api/kat/create-reservation` | KAT 도구 — 자동 배정·예약 생성(5명 이상·요청사항은 대기) |
| `POST /api/kat/cancel-or-modify` | KAT 도구 — 예약 조회·변경·취소 |
| `POST /api/kat/webhook` | KAT 웹훅 — `CALL_COMPLETED` 등 (HMAC 서명 검증) |
