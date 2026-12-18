#!/usr/bin/env node
// KAT Cloud 콘솔에 이 서버의 웹훅·HTTP 도구를 자동 등록한다.
// 필요한 환경변수:
//   KATCLOUD_API_KEY=zpa....            (KAT Cloud 콘솔 → API 키)
//   PUBLIC_BASE_URL=https://xxx.onrender.com  (이 서버의 공개 주소, 끝에 / 없이)
//   KAT_TOOL_TOKEN=...                  (선택: 도구 호출 인증 Bearer 토큰, 서버의 같은 환경변수와 일치)
//   KAT_AGENT_ID=523                    (선택: 에이전트 ID. 없으면 이름 '예약 문의 접수' 또는 첫 INBOUND 에이전트)
//   KAT_GROUP_ID=...                    (선택: 그룹/프로젝트 ID. 없으면 GET /group 의 첫 그룹)
// 사용법: PUBLIC_BASE_URL=https://... KATCLOUD_API_KEY=... node scripts/setup-kat.mjs
//         node scripts/setup-kat.mjs --dry-run  (호출 없이 등록 내용만 출력)
const API = (process.env.KAT_API_BASE || 'https://api.katcloud.kr').replace(/\/+$/, '')
const KEY = process.env.KATCLOUD_API_KEY || ''
const BASE = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '')
const TOOL_TOKEN = process.env.KAT_TOOL_TOKEN || ''
const DRY = process.argv.includes('--dry-run')

if (!BASE) {
  console.error('PUBLIC_BASE_URL 이 필요합니다. 예: PUBLIC_BASE_URL=https://ringtable-app.onrender.com')
  process.exit(1)
}
if (!DRY && !KEY) {
  console.error('KATCLOUD_API_KEY 가 필요합니다. (KAT Cloud 콘솔 → API 키)')
  process.exit(1)
}

async function kat(method, path, body) {
  if (DRY) {
    console.log(`[dry-run] ${method} ${API}${path}`)
    if (body) console.log(JSON.stringify(body, null, 2))
    return null
  }
  const res = await fetch(API + path, {
    method,
    headers: { 'x-api-key': KEY, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch { data = { raw: text } }
  if (!res.ok) {
    throw new Error(`${method} ${path} → ${res.status} ${data.code || ''} ${data.message || text}`)
  }
  return data.result !== undefined ? data.result : data
}

const webhookUrl = `${BASE}/api/kat/webhook`

const checkSchema = {
  type: 'object',
  properties: {
    date: { type: 'string', description: '방문 날짜 YYYY-MM-DD (예: 2026-12-19). 손님이 "내일"이라고 하면 상담원이 실제 날짜로 바꿔 넣는다.' },
    time: { type: 'string', description: '방문 시간 24시간제 HH:MM, 30분 단위 (예: 18:00, 18:30). 영업 11:00~21:00, 마지막 예약 20:30.' },
    num: { type: 'integer', description: '방문 인원 수 (1~500). 5명 이상은 한 테이블에 앉을 수 없어 직원 확인이 필요하다.' },
  },
  required: ['date', 'time', 'num'],
}

const createSchema = {
  type: 'object',
  properties: {
    name: { type: 'string', description: '예약자 성함 (예: 홍길동)' },
    phone: { type: 'string', description: '예약자 휴대폰 번호 (예: 010-1234-5678). 손님이 불러준 번호를 한 자리씩 확인한 뒤 넣는다.' },
    date: { type: 'string', description: '방문 날짜 YYYY-MM-DD' },
    time: { type: 'string', description: '방문 시간 HH:MM (30분 단위, 11:00~20:30)' },
    num: { type: 'integer', description: '방문 인원 수' },
    note: { type: 'string', description: '손님의 특별 요청(창가 자리, 유아 의자, 단체 등). 있으면 직원 확인 대기로 접수된다. 없으면 빈 값.' },
  },
  required: ['name', 'phone', 'date', 'time', 'num'],
}

const cancelModifySchema = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['lookup', 'modify', 'cancel'], description: 'lookup=기존 예약 조회, modify=예약 변경, cancel=예약 취소' },
    name: { type: 'string', description: '예약자 성함' },
    phone: { type: 'string', description: '예약자 휴대폰 번호' },
    date: { type: 'string', description: '기존 예약 날짜 YYYY-MM-DD. 알면 넣어 대상을 좁힌다.' },
    time: { type: 'string', description: '기존 예약 시간 HH:MM. 알면 넣어 대상을 좁힌다.' },
    reservationId: { type: 'string', description: '조회(lookup) 결과에서 받은 예약번호. 조회 후 변경·취소할 때 넣는다.' },
    newDate: { type: 'string', description: '변경할 새 날짜 YYYY-MM-DD (modify일 때)' },
    newTime: { type: 'string', description: '변경할 새 시간 HH:MM, 30분 단위 (modify일 때)' },
    newNum: { type: 'integer', description: '변경할 새 인원 수 (modify일 때)' },
    newNote: { type: 'string', description: '변경할 요청사항 (modify일 때)' },
  },
  required: ['action', 'name', 'phone'],
}

const auth = TOOL_TOKEN ? { authType: 'BEARER', authSecret: TOOL_TOKEN } : { authType: 'NONE' }

const tools = [
  {
    name: 'check_availability',
    description: '소담식당의 날짜·시간·인원으로 빈 테이블(1번·2번 창가 2인석 합석 포함, 3번·4번 4인 단독)이 있는지 조회한다. 새 예약을 접수하거나 시간·인원을 바꾸기 전에 반드시 호출한다. 결과의 available·tables·joinGroups·assignable·alternatives·message를 근거로 손님께 안내한다.',
    url: `${BASE}/api/kat/check-availability`,
    httpMethod: 'POST',
    inputSchema: checkSchema,
    timeoutMs: 6000,
    write: false,
    ...auth,
  },
  {
    name: 'create_reservation',
    description: '손님이 확인해 준 날짜·시간·인원·성함·연락처로 소담식당 예약을 접수한다. 자동으로 빈 테이블을 배정하고, 5명 이상 단체·요청사항이 있는 경우에는 직원 확인 대기로 등록한다. 반드시 손님께 예약 내용을 되읽고 "네" 확인을 받은 뒤에 호출한다.',
    url: `${BASE}/api/kat/create-reservation`,
    httpMethod: 'POST',
    inputSchema: createSchema,
    timeoutMs: 6000,
    write: true,
    ...auth,
  },
  {
    name: 'cancel_or_modify',
    description: '기존 예약을 조회(lookup)·변경(modify)·취소(cancel)한다. 먼저 action=lookup 으로 예약자 성함·연락처로 찾고, 여러 건이면 날짜·시간으로 좁힌다. 변경·취소는 손님 확인을 받은 뒤 호출한다(이 도구는 쓰기 도구라 확인 후에만 불린다).',
    url: `${BASE}/api/kat/cancel-or-modify`,
    httpMethod: 'POST',
    inputSchema: cancelModifySchema,
    timeoutMs: 6000,
    write: true,
    ...auth,
  },
]

try {
  console.log(`KAT Cloud 연동 설정을 시작합니다. (${DRY ? 'dry-run' : API})`)
  console.log(`서버 공개 주소: ${BASE}`)

  if (DRY) {
    console.log('\n[웹훅 등록] PUT /group/{groupId}/webhook')
    for (const eventType of ['CALL_COMPLETED', 'RECORDING_COMPLETED']) {
      console.log(JSON.stringify({ eventType, url: webhookUrl }))
    }
    console.log('\n[도구 등록] POST /group/{groupId}/agent/{agentId}/tool')
    for (const t of tools) { console.log(`- ${t.name} → ${t.url} (write=${t.write})`); console.log(JSON.stringify(t, null, 2)) }
    process.exit(0)
  }

  let groupId = process.env.KAT_GROUP_ID ? Number(process.env.KAT_GROUP_ID) : null
  if (!groupId) {
    const groups = await kat('GET', '/group')
    const list = Array.isArray(groups) ? groups : groups?.data || []
    if (!list.length) throw new Error('KAT 그룹을 찾지 못했습니다.')
    groupId = list[0].id
    console.log(`그룹: ${groupId} (${list[0].title || ''} · ${list[0].phoneNumber || ''})`)
  }

  let agentId = process.env.KAT_AGENT_ID ? Number(process.env.KAT_AGENT_ID) : null
  if (!agentId) {
    const agentsRaw = await kat('GET', `/group/${groupId}/agent`)
    const agents = Array.isArray(agentsRaw) ? agentsRaw : agentsRaw?.data || agentsRaw?.agents || []
    const pick = agents.find(a => String(a.name || '').includes('예약 문의')) || agents.find(a => String(a.direction || '').toUpperCase() === 'INBOUND') || agents[0]
    if (!pick) throw new Error('에이전트를 찾지 못했습니다. KAT_AGENT_ID 를 지정해 주세요.')
    agentId = Number(pick.id)
    console.log(`에이전트: ${agentId} (${pick.name || ''})`)
  }

  // 1) 프로젝트 웹훅 등록 (CALL_COMPLETED, RECORDING_COMPLETED)
  const events = ['CALL_COMPLETED', 'RECORDING_COMPLETED']
  for (const eventType of events) {
    try {
      await kat('PUT', `/group/${groupId}/webhook`, { eventType, url: webhookUrl })
      console.log(`✓ 웹훅 등록: ${eventType} → ${webhookUrl}`)
    } catch (err) {
      console.warn(`! 웹훅 ${eventType} 등록 실패: ${err.message}`)
    }
  }

  // 2) 서명 비밀값 안내
  try {
    const secret = await kat('GET', `/group/${groupId}/webhook/secret`)
    const value = typeof secret === 'string' ? secret : secret?.secret || secret?.value || secret?.webhookSecret || secret?.signingSecret || secret?.secretKey
    if (value) {
      console.log('\n[중요] 웹훅 서명 비밀값을 서버 환경변수 KAT_WEBHOOK_SECRET 에 넣어 주세요:')
      console.log(`KAT_WEBHOOK_SECRET=${value}`)
    }
  } catch (err) {
    console.warn(`! 웹훅 비밀값 조회 실패(콘솔 웹훅 화면에서 확인): ${err.message}`)
  }

  // 3) HTTP 도구 등록/갱신
  const existingRaw = await kat('GET', `/group/${groupId}/agent/${agentId}/tool`)
  const existing = Array.isArray(existingRaw) ? existingRaw : existingRaw?.data || []
  for (const tool of tools) {
    const found = existing.find(t => t.name === tool.name)
    if (found) {
      await kat('PATCH', `/group/${groupId}/agent/${agentId}/tool/${found.id}`, tool)
      console.log(`✓ 도구 갱신: ${tool.name} (toolId ${found.id})`)
    } else {
      const created = await kat('POST', `/group/${groupId}/agent/${agentId}/tool`, tool)
      console.log(`✓ 도구 등록: ${tool.name} (toolId ${created?.id ?? '?'})`)
    }
  }

  console.log('\n완료! KAT 콘솔에서 에이전트가 게시(Publish) 상태인지 확인하고,')
  console.log('에이전트 지시문에 도구 사용 안내(KAT_AGENT_PROMPT.md)를 반영해 주세요.')
  if (TOOL_TOKEN) console.log('도구 인증: Bearer 토큰이 설정되었습니다. 서버의 KAT_TOOL_TOKEN 도 같은 값이어야 합니다.')
} catch (err) {
  console.error('실패:', err.message)
  process.exit(1)
}
