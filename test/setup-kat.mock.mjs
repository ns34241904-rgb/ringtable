// scripts/setup-kat.mjs 가 KAT API(모의 서버)에 웹훅·도구를 올바르게 등록하는지 검증
import http from 'node:http'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const calls = []
const tools = []
const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const raw = chunks.length ? Buffer.concat(chunks).toString('utf8') : ''
  const body = raw ? JSON.parse(raw) : null
  calls.push({ method: req.method, url: req.url, body })
  const send = result => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ code: '0', message: 'Success', result }))
  }
  if (req.url === '/group' && req.method === 'GET') return send([{ id: 789, title: '070-5275-5951', phoneNumber: '07052755951', channelId: 100, status: 'ACTIVE' }])
  if (req.url === '/group/789/agent' && req.method === 'GET') return send([{ id: 523, name: '예약 문의 접수', direction: 'INBOUND' }])
  if (req.url === '/group/789/webhook' && req.method === 'PUT') return send({ id: 1, ...body })
  if (req.url === '/group/789/webhook/secret' && req.method === 'GET') return send({ secret: 'whsec_mock_secret' })
  if (req.url === '/group/789/agent/523/tool' && req.method === 'GET') return send(tools)
  if (req.url === '/group/789/agent/523/tool' && req.method === 'POST') {
    const t = { id: 100 + tools.length, ...body }
    tools.push(t)
    return send(t)
  }
  if (req.url.startsWith('/group/789/agent/523/tool/') && req.method === 'PATCH') {
    const id = Number(req.url.split('/').pop())
    const i = tools.findIndex(t => t.id === id)
    if (i >= 0) tools[i] = { ...tools[i], ...body }
    return send(tools[i])
  }
  res.writeHead(404); res.end(JSON.stringify({ status: 404, code: 'NF', message: 'not found' }))
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const port = server.address().port

const child = spawn(process.execPath, ['scripts/setup-kat.mjs'], {
  cwd: ROOT,
  env: { ...process.env, KAT_API_BASE: `http://127.0.0.1:${port}`, KATCLOUD_API_KEY: 'zpa.test', PUBLIC_BASE_URL: 'https://ringtable-app.onrender.com', KAT_TOOL_TOKEN: 'tool-secret-xyz' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let out = ''
child.stdout.on('data', d => { out += d })
child.stderr.on('data', d => { out += d })
const code = await new Promise(r => child.on('exit', r))
server.close()

let passed = 0, failed = 0
const check = (name, cond) => { if (cond) { passed++; console.log('  ✓ ' + name) } else { failed++; console.log('  ✗ ' + name) } }
check('스크립트 정상 종료', code === 0)
check('그룹·에이전트 조회', calls.some(c => c.method === 'GET' && c.url === '/group') && calls.some(c => c.method === 'GET' && c.url === '/group/789/agent'))
const hooks = calls.filter(c => c.method === 'PUT' && c.url === '/group/789/webhook').map(c => c.body.eventType)
check('웹훅 CALL_COMPLETED·RECORDING_COMPLETED 등록', hooks.includes('CALL_COMPLETED') && hooks.includes('RECORDING_COMPLETED'))
check('웹훅 주소가 공개 주소 + /api/kat/webhook', calls.find(c => c.method === 'PUT' && c.body.eventType === 'CALL_COMPLETED').body.url === 'https://ringtable-app.onrender.com/api/kat/webhook')
check('도구 3개 등록', tools.length === 3 && ['check_availability', 'create_reservation', 'cancel_or_modify'].every(n => tools.some(t => t.name === n)))
const create = tools.find(t => t.name === 'create_reservation')
const cancel = tools.find(t => t.name === 'cancel_or_modify')
check('쓰기 도구 write=true + BEARER 인증', create.write === true && cancel.write === true && create.authType === 'BEARER' && create.authSecret === 'tool-secret-xyz')
check('check_availability URL·POST·write=false', tools.find(t => t.name === 'check_availability').url.endsWith('/api/kat/check-availability') && tools.find(t => t.name === 'check_availability').httpMethod === 'POST' && tools.find(t => t.name === 'check_availability').write === false)
check('웹훅 비밀값 안내 출력', out.includes('whsec_mock_secret'))

console.log(`\n결과: ${passed} 통과, ${failed} 실패`)
if (failed) { console.log(out); process.exit(1) }
