# 링테이블 × KAT Cloud 배포·연동 안내

이 문서는 `ringtable-app`을 **① Render 무료 테스트 서버**에 먼저 올려 실제 KAT 전화와 연결하고, **② 네이버클라우드(NCP)**로 옮길 때 필요한 설정을 정리한 것입니다.

---

## 1. 구성 요약

```
손님 전화 070-5275-5951
   │
   ▼
KAT Cloud AI 에이전트 '예약 문의 접수'
   ├─ 통화 중 HTTP 도구 호출  ──►  POST {공개주소}/api/kat/check-availability
   │                               POST {공개주소}/api/kat/create-reservation
   │                               POST {공개주소}/api/kat/cancel-or-modify
   └─ 통화 종료 후 웹훅       ──►  POST {공개주소}/api/kat/webhook
                                      CALL_COMPLETED / RECORDING_COMPLETED …
   ▼
ringtable-app 서버 (Node.js 22)
   ├─ 저장소: DATABASE_URL 있으면 PostgreSQL, 없으면 data/ringtable.json
   └─ 웹 UI: 예약·통화 기록 자동 동기화 (4초 폴링, 헤더에 'KAT 연동 · 실시간 동기화' 표시)
```

- **매장 규칙(소담식당)**: 11:00~21:00 · 마지막 예약 20:30 · 30분 간격 · 이용 90분 · 60일 이내 · 직원 확인 8명 기준
- **테이블**: 1번(2인·창가), 2번(2인·창가) → 같은 합석 그룹이라 **1번+2번 = 4인 창가**로 배정 가능 / 3번(4인·단독), 4번(4인·단독)
- **자동 처리**: 빈자리 확인 → 가장 작은 좌석 우선 자동 배정 → 확정. **5명 이상(한 테이블 최대 4석)** 또는 **요청사항(note)이 있으면** `대기`(직원 승인 대기)로 저장되며, 확정되지 않았다고 안내합니다.

---

## 2. 로컬 실행

```bash
cd ringtable-app
# Node.js 22 이상 필요. JSON 저장만 쓸 때는 npm install 없이도 실행됩니다.
npm install        # PostgreSQL(pg) 사용 시 필요 (JSON 모드도 문제없이 설치됨)
npm start          # http://127.0.0.1:8787
```

- 브라우저에서 `http://127.0.0.1:8787` 열기 → 헤더에 **KAT 연동 · 실시간 동기화** 표시 확인
- 자동 테스트: `npm test` (`test/smoke.mjs` 86개 + `test/ui-sync.mjs` 37개 + `test/setup-kat.mock.mjs` 8개)
- 헬스 체크: `curl http://127.0.0.1:8787/api/health`

### 환경변수

| 변수 | 필수 | 설명 |
| --- | --- | --- |
| `PORT` | 아니오 | 기본 `8787`. Render·NCP가 주는 포트를 그대로 사용 |
| `HOST` | 아니오 | 기본 `0.0.0.0` (Render). NCP에서 nginx 뒤에 둘 때는 `127.0.0.1` 권장 |
| `DATA_DIR` | 아니오 | JSON·녹음 파일 폴더. 기본 `./data` (Render에서는 `./data`) |
| `DATABASE_URL` | 아니오 | 있으면 PostgreSQL 사용. 예: `postgres://user:pass@host:5432/ringtable` |
| `DATABASE_SSL` | 아니오 | `false`/`disable`면 SSL 끔. 기본은 SSL 사용(네이버클라우드 Cloud DB·Render Postgres 호환) |
| `KAT_WEBHOOK_SECRET` | 운영 필수 | KAT 프로젝트 웹훅 서명 비밀값(`whsec_…`). 있으면 `X-Webhook-Signature` HMAC 검증 |
| `KAT_WEBHOOK_SECRET_PREVIOUS` | 아니오 | 비밀값 재발급 중 구 값도 허용 |
| `KAT_TOOL_TOKEN` | 권장 | 있으면 `/api/kat/check-availability` 등 도구 호출에 `Authorization: Bearer <토큰>`(또는 `X-Kat-Tool-Token`) 요구. KAT 도구의 `authType=BEARER`, `authSecret`과 같은 값 |
| `KAT_RECORDINGS_DOWNLOAD` | 아니오 | `false`면 녹음 파일 내려받기 생략(메타데이터만 저장). 기본은 내려받아 `data/recordings/`에 보관 |
| `OPENAI_API_KEY` | 아니오 | 원본의 가상 통화 추가 문의 응답용(지금은 미사용) |

---

## 3. 1단계: Render 무료 서버에 배포 (지금 할 일)

`ringtable-app/` 안에 `package.json`, `render.yaml`이 준비되어 있습니다.

### 3-1. 코드 올리기
1. `ringtable-app` 폴더를 GitHub 저장소에 올립니다(비공개 권장 — `.env`, `data/ringtable.json`, `node_modules`는 `.gitignore` 처리됨).
2. [render.com](https://render.com) → **New → Blueprint** → 저장소 선택 → Render가 `render.yaml`을 읽고 `ringtable-app` 웹 서비스를 만듭니다.
   - 수동으로 만들 경우: **New → Web Service** · Runtime `Node` · Build `npm install` · Start `npm start` · Health check `/api/health` · Region `Singapore` · Plan `Free`.

### 3-2. Render 환경변수
Render 대시보드 → 서비스 → **Environment**에서 입력 (값이 바뀌면 자동 재배포):

| Key | Value |
| --- | --- |
| `NODE_VERSION` | `22.11.0` (render.yaml에 기본값 있음) |
| `DATA_DIR` | `./data` (render.yaml에 기본값 있음) |
| `KAT_WEBHOOK_SECRET` | 3-4에서 확인한 `whsec_…` 값 |
| `KAT_TOOL_TOKEN` | 길고 무작위인 토큰 (예: 직접 만든 32자 이상 문자열) |

> `DATABASE_URL`은 비워 두면 JSON 파일(`data/ringtable.json`)에 저장됩니다.

### 3-3. 무료 플랜 주의사항 (꼭 알아 두세요)
- **15분 정도 요청이 없으면 잠들고, 첫 요청에 30~60초 걸립니다.**
  - KAT 웹훅은 실패 시 5초·30초·2분·10분·30분 뒤 최대 6번 다시 보내므로 통화 기록은 늦게라도 들어옵니다.
  - 그러나 **통화 중 도구 호출은 5~8초 안에 응답해야** 하므로, 잠든 상태에서 첫 전화가 오면 그 통화의 도구 호출이 실패할 수 있습니다. **전화 테스트 전에 브라우저로 사이트를 한 번 열어 깨워 주세요.** (본격 운영 시 유료 인스턴스 또는 NCP로 이전)
- **무료 인스턴스는 재시작·재배포 시 파일 시스템이 초기화됩니다.** 테스트 중 기록이 사라지면 `DATABASE_URL`에 PostgreSQL을 붙이세요.
  - Render Postgres 무료(30일) 또는 Naver Cloud(이전 단계) / 외부 관리형 Postgres 주소를 `DATABASE_URL`에 넣으면 그대로 동작합니다(SSL 기본 켜짐, 로컬 등 비SSL은 `DATABASE_SSL=false`).
- Render 무료 HTTPS 주소는 `https://<서비스이름>.onrender.com` 형태로 자동 발급됩니다.

### 3-4. KAT 콘솔에 웹훅·도구 등록 (자동 스크립트 권장)
1. KAT Cloud 콘솔 → **API 키**에서 키를 만듭니다(`zpa.…`).
2. 내 PC(이 작업 공간)에서:

```bash
cd ringtable-app
PUBLIC_BASE_URL=https://<서비스이름>.onrender.com \
KATCLOUD_API_KEY='zpa....' \
KAT_TOOL_TOKEN='위에서 정한 도구 토큰' \
node scripts/setup-kat.mjs
```

스크립트가 하는 일:
- `GET /group` → `groupId`, `GET /group/{groupId}/agent` → '예약 문의 접수' 에이전트 ID 확인
- `PUT /group/{groupId}/webhook` 로 웹훅 등록: `CALL_COMPLETED`, `RECORDING_COMPLETED` → `https://<주소>/api/kat/webhook`
- `GET /group/{groupId}/webhook/secret` 값을 출력 → **그 값을 Render의 `KAT_WEBHOOK_SECRET`에 넣고 재배포**
- HTTP 도구 3개 등록/갱신 (`check_availability`, `create_reservation`, `cancel_or_modify`, POST JSON, `authType=BEARER`)

> 서명 검증을 위해 `KAT_WEBHOOK_SECRET`을 설정하지 않으면 서버는 경고를 남기고 서명 검증 없이 받습니다(로컬 테스트 편의용). **공개 서버에서는 반드시 설정하세요.**

### 3-5. 콘솔에서 직접 등록할 때의 URL 목록
KAT 콘솔 → 프로젝트(`070-5275-5951`) → **웹훅** / 에이전트(`예약 문의 접수`, id 523) → **도구**.

| 구분 | 메서드 | URL | 비고 |
| --- | --- | --- | --- |
| 웹훅 | POST | `https://<공개주소>/api/kat/webhook` | 이벤트 `CALL_COMPLETED`, `RECORDING_COMPLETED` 등록 |
| 도구 `check_availability` | POST | `https://<공개주소>/api/kat/check-availability` | `write=false`, 인증 BEARER |
| 도구 `create_reservation` | POST | `https://<공개주소>/api/kat/create-reservation` | `write=true` (손님 확인 후 호출) |
| 도구 `cancel_or_modify` | POST | `https://<공개주소>/api/kat/cancel-or-modify` | `write=true`, action `lookup`/`modify`/`cancel` |

도구 인자(JSON Schema)는 `scripts/setup-kat.mjs`의 `checkSchema`·`createSchema`·`cancelModifySchema`를 그대로 복사하거나, 콘솔에서 아래 표대로 입력합니다.

- `check_availability`: `date`(string, YYYY-MM-DD), `time`(string, HH:MM), `num`(integer) — 모두 필수
- `create_reservation`: `name`, `phone`, `date`, `time`, `num` 필수 + `note`(선택)
- `cancel_or_modify`: `action`(lookup/modify/cancel), `name`, `phone` 필수 + `date`, `time`, `reservationId`, `newDate`, `newTime`, `newNum`, `newNote`(선택)

### 3-6. KAT 에이전트 지시문 갱신
이전 v2 지시문에는 "예약 조회/확정 도구가 연결되어 있지 않다"고 적혀 있습니다. 이제 도구가 붙으므로 **`KAT_AGENT_PROMPT.md`의 '지시문 v3'로 바꿔 저장 → 시험 → 게시(Publish)** 해 주세요. (참고 정보·첫 인사는 v2 그대로 유지해도 됩니다.)

---

## 4. 2단계: 네이버클라우드로 이전

### 4-1. 준비물
- **Server**: Rocky Linux/Ubuntu 최신, 최소 2 vCPU·4GB 권장(테스트는 1 vCPU·2GB도 가능), 공인 IP 1개. Node.js 22 설치.
- **Cloud DB for PostgreSQL**: 버전 16 이상 권장, DB 이름 `ringtable`, 전용 사용자·비밀번호 생성. 서버 보안그룹에서 **DB 포트(5432)만 Server 서브넷에서 허용**.
- **Object Storage(선택)**: 녹음 파일 장기 보관용. 기본 구현은 서버 디스크의 `DATA_DIR/recordings`에 저장하므로, 여러 서버로 늘릴 때는 Object Storage로 옮기면 됩니다.
- **도메인 + HTTPS**: KAT 웹훅·도구 주소는 공인 `https://`여야 합니다. `api.example.kr` 같은 도메인과 인증서(Let's Encrypt 또는 NCP Certificate Manager) 준비.

### 4-2. 서버 세팅 예시 (Ubuntu)

```bash
# Node.js 22 (NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx

# 앱 배치
sudo mkdir -p /opt/ringtable /var/lib/ringtable
sudo cp -r ringtable-app/* /opt/ringtable/
cd /opt/ringtable && sudo npm install --omit=dev

# 환경변수 파일 (권한 600)
sudo tee /etc/ringtable.env >/dev/null <<'EOF'
NODE_ENV=production
HOST=127.0.0.1
PORT=8787
DATA_DIR=/var/lib/ringtable
DATABASE_URL=postgres://ringtable_user:비밀번호@<Cloud DB 사설 IP>:5432/ringtable
# DATABASE_SSL=false   # DB가 SSL을 요구하지 않을 때만
KAT_WEBHOOK_SECRET=whsec_...
KAT_TOOL_TOKEN=...
EOF
sudo chmod 600 /etc/ringtable.env
```

`/etc/systemd/system/ringtable.service`:

```ini
[Unit]
Description=RingTable app (KAT Cloud integration)
After=network.target

[Service]
WorkingDirectory=/opt/ringtable
EnvironmentFile=/etc/ringtable.env
ExecStart=/usr/bin/node server.mjs
Restart=always
RestartSec=3
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now ringtable
curl -s http://127.0.0.1:8787/api/health
```

nginx 리버스 프록시(`/etc/nginx/sites-available/ringtable`):

```nginx
server {
  listen 80;
  server_name api.example.kr;
  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 30s;
  }
  client_max_body_size 6m;   # KAT 통화 완료 웹훅 본문이 클 수 있음
}
```

```bash
sudo ln -s /etc/nginx/sites-available/ringtable /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d api.example.kr
```

그다음 로컬에서 `PUBLIC_BASE_URL=https://api.example.kr KATCLOUD_API_KEY=... node scripts/setup-kat.mjs`를 다시 실행하면 KAT의 웹훅·도구 주소가 새 도메인으로 바뀝니다. (기존 Render 주소는 그대로 두거나 나중에 삭제)

### 4-3. Cloud DB for PostgreSQL 연결 메모
- 호스트는 Cloud DB의 **Private IP(또는 Private 도메인)**, 포트 5432.
- `pg` 드라이버는 기본으로 SSL(`rejectUnauthorized:false`)로 접속합니다. Cloud DB가 SSL을 요구하면 그대로 두고, 비SSL 테스트 DB면 `DATABASE_SSL=false`.
- 서버 시작 시 테이블이 없으면 자동 생성됩니다: `ringtable_state`(전체 상태 JSONB + revision), `ringtable_kat_events`(웹훅 eventId 중복 방지·감사 로그).
- Cloud DB **자동 백업**을 켜고, 필요하면 `Application → Backup`에서 매일 스냅샷 시간을 지정하세요.

### 4-4. KAT Cloud 쪽 나머지 설정
- **통화 녹음·받아쓰기·요약**: KAT 그룹 설정 `PATCH /group/{groupId}`의 `recordingEnabled`, `transcriptionEnabled` 또는 콘솔 설정 › 개인정보·녹음에서 켜야 `CALL_COMPLETED`에 요약·받아쓰기·녹음이 실립니다. 녹음 사실은 첫 인사나 안내로 고지해야 합니다(개인정보 처리방침 포함).
- **직원 연결(넘길 번호)**: 콘솔 전화번호 화면의 '넘길 번호' 스위치를 켜고 매장 대표 번호를 등록하면, AI가 직원 연결이 필요하다고 판단할 때 실제 전화가 넘어갑니다(현재는 꺼져 있음).
- **요금**: 무료 체험(2027-01-01까지) 중에도 웹훅·도구·API 호출은 사용할 수 있습니다.

---

## 5. API 요약

| 메서드·경로 | 설명 |
| --- | --- |
| `GET /api/health` | 상태, 저장소 종류(`json`/`postgres`), revision, KAT 보안 설정 여부 |
| `GET /api/state` | UI가 쓰는 전체 상태(매장·테이블·예약·통화·주문·설정) + `revision` |
| `PUT /api/state` | 브라우저 저장. `{state, baseRevision}`(또는 `If-Match` 헤더). `baseRevision`이 서버 revision과 다르면 — 그 사이 KAT 전화 예약/통화 웹훅이나 다른 탭 저장이 들어옴 — **아무것도 덮어쓰지 않고 `409 REVISION_CONFLICT` + 최신 `state`·`revision`을 반환**한다. 브라우저는 최신 상태와 3-way 병합 후 재시도한다. `baseRevision`이 같으면 의도한 수정·취소를 그대로 반영. 첫 저장(`baseRevision: 0`, 서버 시드가 손대지 않은 경우)은 시드를 대체(로컬 마이그레이션). `baseRevision`이 생략된 레거시 호출은 서버에만 있는 KAT 예약·통화를 보존하며 안전 병합(삭제는 `deleted: {bookIds,callIds,orderIds}`로 명시) | 
| `GET /api/reservations?date=&all=1&status=` | 예약 목록(기본은 취소/노쇼/퇴점 제외) |
| `POST /api/reservations` | 예약 수동 생성 `{name, phone?, date, time, num, note?, ids?, src?}` |
| `GET /api/reservations/:id` | 예약 상세 |
| `PATCH /api/reservations/:id` | 예약 변경·상태 변경(`확정`/`대기`/`취소`/`노쇼`/`퇴점`/`이용 중`)·좌석 변경 |
| `DELETE /api/reservations/:id` | 예약 취소(레코드를 `취소` 상태로 보존) |
| `GET /api/calls?limit=` · `GET /api/calls/:id` | 통화 기록 목록·상세 |
| `PATCH /api/calls/:id` | `follow`(확인 필요)/`review` 토글 |
| `POST /api/kat/check-availability` | **KAT 도구**: 빈자리·테이블별 가능 여부·1+2 합석·대체 시간 |
| `POST /api/kat/create-reservation` | **KAT 도구**: 자동 배정 후 예약 생성(5명 이상·요청사항은 `대기`), `Idempotency-Key` 지원 |
| `POST /api/kat/cancel-or-modify` | **KAT 도구**: `action: lookup | modify | cancel` |
| `POST /api/kat/webhook` | **KAT 웹훅**: 서명 검증 → `eventId` 중복 차단 → 통화/녹음/요약 저장 → 녹음 파일 내려받기 |
| `GET /api/kat/events` | 최근 KAT 웹훅 이벤트 감사 로그(최대 50건) |

### curl 예시

```bash
BASE=http://127.0.0.1:8787

# 빈자리 조회 (오늘 18:00, 4명)
curl -s -X POST $BASE/api/kat/check-availability -H 'Content-Type: application/json' \
  -d '{"date":"2026-12-18","time":"18:00","num":4}'

# 예약 생성
curl -s -X POST $BASE/api/kat/create-reservation \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: demo-001' \
  -d '{"name":"홍길동","phone":"010-1111-2222","date":"2026-12-19","time":"18:30","num":2}'

# 통화 완료 웹훅 (로컬에서 서명 없이 테스트)
curl -s -X POST $BASE/api/kat/webhook -H 'Content-Type: application/json' -d '{
  "eventId":"evt-demo-1","eventType":"CALL_COMPLETED","timestamp":"2026-12-18T05:00:00.000Z",
  "data":{"callHistoryId":"ch-demo-1","fromNumber":"01011112222","toNumber":"07052755951",
          "isInbound":true,"status":"ANSWERED","tag":"AI","duration":72,
          "summary":"내일 18시 30분 2명 예약 접수","sttAI":[{"role":"agent","text":"예약 접수했습니다.","timestamp":1}],
          "startedAt":"2026-12-18T04:59:00.000Z","completedAt":"2026-12-18T05:00:00.000Z"}}'
```

웹훅 서명 검증 테스트(`KAT_WEBHOOK_SECRET=whsec_test`일 때):

```bash
TS=$(date +%s)
BODY='{"eventId":"evt-sig","eventType":"CALL_COMPLETED","timestamp":"2026-12-18T05:00:00.000Z","data":{}}'
SIG="v1=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac 'whsec_test' -hex | awk '{print $2}')"
curl -s -X POST $BASE/api/kat/webhook -H 'Content-Type: application/json' \
  -H "X-Webhook-Timestamp: $TS" -H "X-Webhook-Signature: $SIG" -d "$BODY"
```

---

## 6. 운영 체크리스트

- [ ] `/api/health`가 `ok:true`, `storage`가 `postgres`(운영) 또는 `json`(테스트)인지
- [ ] KAT 콘솔 → 웹훅 → `CALL_COMPLETED` **시험 보내기** → 응답 200 확인
- [ ] KAT 콘솔 → 에이전트 → 도구 → 각 도구 **시험 호출** 200 확인
- [ ] `070-5275-5951`로 실제 전화 → 예약 확정/대기 → 앱 화면에 4초 안에 반영되는지
- [ ] 통화 종료 후 **통화 기록** 탭에 요약·대화 로그·녹음(로컬 저장 시 재생 버튼) 표시 확인
- [ ] `KAT_WEBHOOK_SECRET`·`KAT_TOOL_TOKEN` 설정, HTTPS 적용
- [ ] Cloud DB 자동 백업 활성화, `data/recordings` 백업 정책 확인
- [ ] 개인정보 처리방침에 통화 녹음·받아쓰기(국외 AI 처리 포함) 고지
