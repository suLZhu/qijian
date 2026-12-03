import 'fake-indexeddb/auto'
import { restoreLocalMemories } from '../src/memoryDatabase.mjs'
// Android 局域网登录链路验收：
// A) 客户端（apiBase.mjs）：token 存取、apiFetch 附加 Authorization、assetUrl 跨源拼 ?token=；
// B) 服务端（真实拉起 src/server.mjs 子进程）：三凭证通道（Cookie/Bearer/查询参数）、
//    跨域 CORS 放行与预检、注销即失效、错误 Origin 仍被 CSRF 拒绝。
// 与正式数据隔离：一次性 SQLite（AI_HOME_DB 指到临时目录），测完即删。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createDecipheriv } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apiFetch, assetUrl, clearSessionToken, getSessionToken, setSessionToken } from '../src/apiBase.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PW = 'android-login-test-pw-123456'
const SECRET = 'ab'.repeat(32)
const WEBVIEW_ORIGIN = 'https://localhost'

// node 环境没有 localStorage：装一个最小桩（本文件独立进程，不影响其他套件）。
const store = new Map()
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)) },
  removeItem: key => { store.delete(key) },
  clear: () => store.clear(),
}

// ── A) 客户端单测 ──────────────────────────────────────────────────────────

test('客户端：token 存取与清除', () => {
  clearSessionToken()
  assert.equal(getSessionToken(), '')
  setSessionToken('tok-abc')
  assert.equal(getSessionToken(), 'tok-abc')
  setSessionToken('')          // 空 token 不写入
  assert.equal(getSessionToken(), 'tok-abc')
  clearSessionToken()
  assert.equal(getSessionToken(), '')
})

test('客户端：apiFetch 有 token 时附加 Authorization，且不改写调用方 init', async () => {
  setSessionToken('tok-abc')
  const calls = []
  const stub = async (url, opts) => { calls.push({ url, opts }); return { ok: true } }

  const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' }
  const snapshot = JSON.stringify(init)
  await apiFetch('/api/login', init, stub)
  assert.equal(JSON.stringify(init), snapshot, 'init 必须原样不被改')
  assert.equal(calls[0].url, '/api/login')
  assert.equal(calls[0].opts.credentials, 'include')
  assert.equal(calls[0].opts.headers.get('Authorization'), 'Bearer tok-abc')
  assert.equal(calls[0].opts.body, '{"a":1}')

  // 调用方已自带 Authorization：原样透传、不覆盖（此时不构造 Headers）
  await apiFetch('/api/x', { headers: { authorization: 'Bearer custom' } }, stub)
  assert.equal(calls[1].opts.headers.authorization, 'Bearer custom')

  // 无 token：请求与历史版本逐字节一致（不产生 headers）
  clearSessionToken()
  await apiFetch('/api/y', { method: 'GET' }, stub)
  assert.equal(calls[2].opts.headers, undefined)
  assert.equal(calls[2].opts.credentials, 'include')
})

test('客户端：assetUrl 跨源拼 ?token=，同源与 data: 不受影响', () => {
  setSessionToken('tok abc+/')   // 含特殊字符 → 必须 URL 编码
  const base = 'http://192.168.1.5:4180'
  assert.equal(
    assetUrl('/api/attachments/1', base),
    `${base}/api/attachments/1?token=tok%20abc%2B%2F`,
    '跨源 /api/ 路径要带查询参数凭证'
  )
  assert.equal(assetUrl('/api/attachments/1', ''), '/api/attachments/1', '同源仍走 Cookie，不加 token')
  assert.equal(assetUrl('data:image/png;base64,xx', base), 'data:image/png;base64,xx', 'data: 原样')
  assert.equal(assetUrl('https://cdn.example/a.png', base), 'https://cdn.example/a.png', '外部 URL 原样')
  clearSessionToken()
})

// ── B) 服务端集成（真实进程） ──────────────────────────────────────────────

let child = null
let dbDir = ''
let BASE = ''

function freePort() {
  return new Promise((res, rej) => {
    const probe = createServer()
    probe.once('error', rej)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => res(port))
    })
  })
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), 'ai-home-lan-'))
  const port = await freePort()
  BASE = `http://127.0.0.1:${port}`
  child = spawn(process.execPath, [join(ROOT, 'src', 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      QIJIAN_SUBSCRIPTION_PROXY: '',
      AI_HOME_PASSWORD: PW,
      AI_HOME_SECRET_KEY: SECRET,
      AI_HOME_DB: join(dbDir, 'test.sqlite'),
      AI_HOME_ALLOWED_ORIGIN: WEBVIEW_ORIGIN,
      AI_HOME_PORT: String(port),
      AI_HOME_BIND: '127.0.0.1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  const deadline = Date.now() + 30000
  let ready = false
  while (Date.now() < deadline && !ready) {
    if (child.exitCode !== null) throw new Error(`服务提前退出：${stderr}`)
    try {
      const res = await fetch(`${BASE}/api/session`)
      if (res.status) ready = true
    } catch { /* 还没监听 */ }
    if (!ready) await new Promise(r => setTimeout(r, 150))
  }
  if (!ready) throw new Error(`服务启动超时：${stderr}`)
})

after(() => {
  try { if (child) child.kill() } catch { /* 已退出 */ }
  try { if (dbDir) rmSync(dbDir, { recursive: true, force: true }) } catch { /* 忽略 */ }
})

async function login(origin) {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ password: PW }),
  })
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers }
}

test('服务端：登录同时返回 Cookie 与 token（默认 SameSite=Strict 不变）', async () => {
  const { status, body, headers } = await login()
  assert.equal(status, 200)
  assert.equal(body.authenticated, true)
  assert.match(body.token, /^[0-9a-f]{64}$/, 'token 为 32 字节 hex')
  const setCookie = headers.get('set-cookie') || ''
  assert.match(setCookie, /ai_home_session=/)
  assert.match(setCookie, /SameSite=Strict/, '未配置时默认仍是 Strict（Web 历史行为）')
  assert.match(setCookie, /HttpOnly/)
})

test('服务端：Bearer 头可访问受保护接口，无凭证/坏 token 拒绝', async () => {
  const token = (await login()).body.token
  assert.equal((await fetch(`${BASE}/api/keys`, { headers: { Authorization: `Bearer ${token}` } })).status, 200)
  assert.equal((await fetch(`${BASE}/api/session`, { headers: { Authorization: `Bearer ${token}` } })).status, 200)
  assert.equal((await fetch(`${BASE}/api/keys`)).status, 401, '无凭证401')
  assert.equal((await fetch(`${BASE}/api/keys`, { headers: { Authorization: 'Bearer deadbeef' } })).status, 401, '坏 token401')
})

test('服务端：?token= 查询参数通道（EventSource / <img> 用）', async () => {
  const token = (await login()).body.token
  assert.equal((await fetch(`${BASE}/api/keys?token=${token}`)).status, 200)
  assert.equal((await fetch(`${BASE}/api/keys?token=deadbeef`)).status, 401)
})

test('服务端：Android WebView 源（https://localhost）跨域登录放行 + CORS 头', async () => {
  const { status, headers } = await login(WEBVIEW_ORIGIN)
  assert.equal(status, 200, 'Origin 命中 AI_HOME_ALLOWED_ORIGIN → 不再被 CSRF 拒绝')
  assert.equal(headers.get('access-control-allow-origin'), WEBVIEW_ORIGIN)
  assert.equal(headers.get('access-control-allow-credentials'), 'true')
})

test('服务端：预检含 Authorization 放行与私有网络许可头', async () => {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: WEBVIEW_ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization, content-type',
      'Access-Control-Request-Private-Network': 'true',
    },
  })
  assert.equal(res.status, 204)
  assert.equal(res.headers.get('access-control-allow-origin'), WEBVIEW_ORIGIN)
  assert.match((res.headers.get('access-control-allow-headers') || '').toLowerCase(), /authorization/)
  assert.equal(res.headers.get('access-control-allow-private-network'), 'true')
})

test('服务端：陌生 Origin 的写请求仍被403（CSRF 不因 CORS 放开）', async () => {
  const { status } = await login('https://evil.example')
  assert.equal(status, 403)
})

test('服务端：密码错误401（限流计数不误伤后续登录）', async () => {
  const res = await fetch(`${BASE}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'definitely-wrong-pw' }),
  })
  assert.equal(res.status, 401)
  assert.equal((await login()).status, 200)
})

test('服务端：Bearer 注销后同一 token 立即失效', async () => {
  const token = (await login()).body.token
  assert.equal((await fetch(`${BASE}/api/keys`, { headers: { Authorization: `Bearer ${token}` } })).status, 200)
  const out = await fetch(`${BASE}/api/logout`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
  assert.equal(out.status, 200)
  assert.equal((await fetch(`${BASE}/api/keys`, { headers: { Authorization: `Bearer ${token}` } })).status, 401)
})

test('服务端 MCP 改名与换令牌保留同址服务、原有请求头和绑定 ID', async t => {
  const headers = { Authorization: 'Bearer ' + (await login()).body.token, 'Content-Type': 'application/json' }
  const request = (path, method, body) => fetch(BASE + '/api/mcp' + path, {
    method, headers, body: body && JSON.stringify(body),
  })
  const config = { name: 'Garden', url: 'https://example.org/mcp', headers: { 'X-Workspace': 'garden' } }
  const ids = []
  for (const token of ['alpha', 'beta']) {
    const res = await request('', 'POST', { ...config, token })
    assert.equal(res.status, 201)
    ids.push((await res.json()).connection.id)
  }
  t.after(async () => { for (const id of ids) await request('/' + id, 'DELETE') })
  const person = 'assistant-yanweixi'
  assert.equal((await request('/bindings', 'PUT', { person, connectionIds: [ids[1]] })).status, 200)
  assert.equal((await request('/' + ids[1], 'PUT', { name: 'B Garden' })).status, 200)
  assert.equal((await request('/' + ids[1], 'PUT', { token: 'new-beta' })).status, 200)
  assert.equal((await request('/' + ids[0], 'DELETE')).status, 200)
  assert.deepEqual((await (await request('/bindings?person=' + person, 'GET')).json()).connectionIds, [ids[1]])
  const db = new DatabaseSync(join(dbDir, 'test.sqlite'), { readOnly: true })
  try {
    const row = db.prepare('SELECT name, token_enc FROM mcp_connections WHERE id=?').get(ids[1])
    assert.equal(row.name, 'B Garden')
    const [iv, tag, ciphertext] = row.token_enc.split(':').map(value => Buffer.from(value, 'hex'))
    const cipher = createDecipheriv('aes-256-gcm', Buffer.from(SECRET, 'hex'), iv)
    cipher.setAuthTag(tag)
    const saved = JSON.parse(Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString())
    assert.deepEqual(saved, { token: 'new-beta', headers: config.headers })
  } finally { db.close() }
})

test('服务端订阅续期与兼容目录缺代理时返回原因，普通目录仍能访问中转', async () => {
  const { createServer } = await import('node:http')
  const target = createServer((_req, res) => { res.end(JSON.stringify({ data: [{ id: 'same-model' }] })) })
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve))
  try {
    const endpoint = 'http://127.0.0.1:' + target.address().port
    const headers = { Authorization: 'Bearer ' + (await login()).body.token, 'Content-Type': 'application/json' }
    const post = (path, args) => fetch(BASE + path, { method: 'POST', headers, body: JSON.stringify(args) })
    for (const [path, data] of [
      ['/api/subscription/oauth/refresh', { channelId: 'gpt', refreshToken: 'test-token' }],
      ['/api/models', { accountType: 'subscription', endpoint, apiKey: 'test-token' }],
    ]) {
      const response = await post(path, data)
      assert.equal(response.status, 502)
      assert.match((await response.json()).error, /订阅.*代理/)
    }
    const direct = await post('/api/models', { endpoint, apiKey: 'test-key' })
    assert.equal(direct.status, 200)
    assert.deepEqual((await direct.json()).models, ['same-model'])
  } finally { target.close() }
})

test('恢复事务遇到无效记忆时撤回已写入的 Key 和记忆', async () => {
  const person = 'assistant-yanweixi'
  const token = (await login()).body.token
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const readKeys = async () => (await (await fetch(BASE + '/api/keys', { headers })).json()).keys
  const before = await readKeys()
  const restore = memory => fetch(BASE + '/api/backups/restore', {
    method: 'POST', headers,
    body: JSON.stringify({ keys: { [person]: 'restore-test-key' }, memory: { [person]: memory } }),
  })
  const record = { id: 'restore-rollback-test', title: '测试恢复', content: '事务测试' }
  assert.equal((await restore([record, {}])).status, 400)
  assert.deepEqual(await readKeys(), before)
  const readRecords = async () => (await (await fetch(BASE + '/api/memory/records?person=' + person, { headers })).json()).records
  assert.equal((await readRecords()).some(item => item.id === record.id), false)
  assert.equal((await restore([record])).status, 200)
  assert.equal((await readKeys())[person], 'restore-test-key')
  assert.equal((await readRecords()).some(item => item.id === record.id), true)
})

test('服务器附件备份恢复：鉴权、原 ID、字节校验和事务回滚', async () => {
  const headers = { Authorization: 'Bearer ' + (await login()).body.token, 'Content-Type': 'application/json' }
  const img='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  assert.equal((await fetch(BASE+'/api/backups/attachments')).status,401)
  const upload=await fetch(BASE+'/api/attachments',{method:'POST',headers,body:JSON.stringify({name:'测试.png',mime:'image/png',data:img})})
  assert.equal(upload.status,201)
  const {id}=await upload.json()
  const list=await (await fetch(BASE+'/api/backups/attachments',{headers})).json()
  const record={...list.attachments.find(x=>x.id===id),data:img}
  const keysBefore=(await (await fetch(BASE+'/api/keys',{headers})).json()).keys
  const bad=await fetch(BASE+'/api/backups/restore',{method:'POST',headers,body:JSON.stringify({keys:{'assistant-yanweixi':'should-rollback'},attachments:[{...record,sha256:'0'.repeat(64)}]})})
  assert.equal(bad.status,400)
  assert.deepEqual((await (await fetch(BASE+'/api/keys',{headers})).json()).keys,keysBefore)
  assert.equal((await fetch(BASE+'/api/attachments/'+id,{method:'DELETE',headers})).status,200)
  const restored=await fetch(BASE+'/api/backups/restore',{method:'POST',headers,body:JSON.stringify({attachments:[record]})})
  assert.equal(restored.status,200)
  assert.equal((await restored.json()).attachmentsRestored,1)
  assert.equal(Buffer.from(await (await fetch(BASE+'/api/attachments/'+id,{headers})).arrayBuffer()).toString('base64'),img)
})


test('服务器备份读取与恢复保留记忆向量',async()=>{
  const person='assistant-yanweixi',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const headers={Authorization:'Bearer '+(await login()).body.token,'Content-Type':'application/json'}
  const record={id,title:'向量测试',content:'测试内容',person,lifecycle:'active',embedding:[0.25,-0.5],embedModel:'embed-test'}
  const put=await fetch(BASE+'/api/backups/restore',{method:'POST',headers,body:JSON.stringify({memory:{[person]:[record]}})})
  assert.equal(put.status,200)
  const list=await (await fetch(BASE+'/api/memory/records?person='+person+'&includeEmbedding=1',{headers})).json()
  const saved=list.records.find(row=>row.id===id)
  assert.deepEqual(saved.embedding,[0.25,-0.5]);assert.equal(saved.embedModel,'embed-test')
})

test('记忆跨本机与服务器恢复保留助手、生命周期、原 ID 和向量',async t=>{
  const {prepareBackupStorage}=await import('../src/backupStorage.mjs')
  const {localHandle}=await import('../src/localBackend.mjs')
  const person='assistant-crosscheck',id='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const row={id,person,title:'测试记忆',content:'跨模式恢复',scope:'private',lifecycle:'active',createdBy:'user',embedding:[0.25,-0.5],embedModel:'test-vector',createdAt:'2026-01-01T00:00:00Z',updatedAt:'2026-01-01T00:00:00Z'}
  const local={'ai-home.local.memoryRecords':JSON.stringify([row])}
  const toServer=prepareBackupStorage({data:{storageMode:'local',server:{}}},'memory',local,false)
  const headers={Authorization:'Bearer '+(await login()).body.token,'Content-Type':'application/json'}
  const response=await fetch(BASE+'/api/backups/restore',{method:'POST',headers,body:JSON.stringify({memory:toServer.server.memory})})
  assert.equal(response.status,200)
  const read=await (await fetch(BASE+'/api/memory/records?person='+person+'&includeEmbedding=1',{headers})).json()
  const saved=read.records.find(x=>x.id===id)
  assert.deepEqual(saved.embedding,[0.25,-0.5]);assert.equal(saved.lifecycle,'active')
  const toLocal=prepareBackupStorage({data:{storageMode:'server',server:{memory:{[person]:[saved]}}}},'memory',{},true)
  t.after(await restoreLocalMemories(toLocal.local['ai-home.local.memoryRecords']))
  const restored=await (await localHandle('/api/memory/records?person='+person)).json()
  assert.equal(restored.records[0].id,id);assert.equal(restored.records[0].lifecycle,'active');assert.deepEqual(restored.records[0].embedding,[0.25,-0.5])
})

test('服务器 MCP 备份恢复保留凭据、请求头和助手绑定并保证事务回滚',async()=>{
  const headers={Authorization:'Bearer '+(await login()).body.token,'Content-Type':'application/json'}
  const request=(path,method='GET',body)=>fetch(BASE+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})})
  assert.equal((await fetch(BASE+'/api/backups/mcp')).status,401)
  const created=await request('/api/mcp','POST',{name:'备份测试',url:'https://example.org/mcp',token:'test-mcp-secret',headers:{'X-Workspace':'garden-secret'}})
  assert.equal(created.status,201);const id=(await created.json()).connection.id,person='assistant-yanweixi'
  assert.equal((await request('/api/mcp/bindings','PUT',{person,connectionIds:[id]})).status,200)
  const snapshot=await (await request('/api/backups/mcp')).json()
  assert.equal(snapshot.services.find(x=>x.id===id).credentials.headers['X-Workspace'],'garden-secret')
  assert.equal((await request('/api/mcp/'+id,'DELETE')).status,200)
  const broken=structuredClone(snapshot);broken.services.find(x=>x.id===id).credentials.headers['X-Bad']='bad\nheader'
  assert.equal((await request('/api/backups/restore','POST',{mcp:broken})).status,400)
  assert.equal((await (await request('/api/mcp')).json()).connections.some(x=>x.id===id),false)
  const restored=await request('/api/backups/restore','POST',{mcp:snapshot})
  assert.equal(restored.status,200);assert.equal((await restored.json()).mcpRestored,snapshot.services.length)
  assert.ok((await (await request('/api/mcp/bindings?person='+person)).json()).connectionIds.includes(id))
  const publicList=JSON.stringify(await (await request('/api/mcp')).json())
  assert.equal(publicList.includes('test-mcp-secret'),false);assert.equal(publicList.includes('garden-secret'),false)
  const db=new DatabaseSync(join(dbDir,'test.sqlite'),{readOnly:true})
  try {const row=db.prepare('SELECT token_enc FROM mcp_connections WHERE id=?').get(id);const [iv,tag,ciphertext]=row.token_enc.split(':').map(value=>Buffer.from(value,'hex'));const cipher=createDecipheriv('aes-256-gcm',Buffer.from(SECRET,'hex'),iv);cipher.setAuthTag(tag);const credential=JSON.parse(Buffer.concat([cipher.update(ciphertext),cipher.final()]).toString());assert.deepEqual(credential,{token:'test-mcp-secret',headers:{'X-Workspace':'garden-secret'}})} finally {db.close()}
})

test('服务器任务备份恢复且拒绝退役记录',async()=>{
  const headers={Authorization:'Bearer '+(await login()).body.token,'Content-Type':'application/json'}
  const request=(path,method='GET',body)=>fetch(BASE+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})})
  assert.equal((await fetch(BASE+'/api/backups/records')).status,401)
  const db=new DatabaseSync(join(dbDir,'test.sqlite'))
  const task='cbaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  try {
    db.prepare("INSERT INTO scheduled_tasks(id,person,title,prompt,run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?)").run(task,'assistant-yanweixi','测试任务','提醒','2030-01-01','2026-01-01','2026-01-01')
    const snapshot=await (await request('/api/backups/records')).json()
    assert.deepEqual(Object.keys(snapshot.tables),['scheduled_tasks'])
    db.prepare('DELETE FROM scheduled_tasks WHERE id=?').run(task)
    const invalid=structuredClone(snapshot)
    invalid.tables.scheduled_tasks.push({...invalid.tables.scheduled_tasks[0],id:''})
    assert.equal((await request('/api/backups/restore','POST',{records:invalid})).status,400)
    assert.equal(db.prepare('SELECT id FROM scheduled_tasks WHERE id=?').get(task),undefined)
    assert.equal((await request('/api/backups/restore','POST',{records:{...snapshot,tables:{...snapshot.tables,diary_entries:[]}}})).status,400)
    assert.equal((await request('/api/backups/restore','POST',{records:snapshot})).status,200)
    assert.equal(db.prepare('SELECT title FROM scheduled_tasks WHERE id=?').get(task).title,'测试任务')
  } finally {db.prepare('DELETE FROM scheduled_tasks WHERE id=?').run(task);db.close()}
})

test('服务器停用旧账本和日记接口，不删除已保存数据',async()=>{
  const headers={Authorization:'Bearer '+(await login()).body.token,'Content-Type':'application/json'}
  const db=new DatabaseSync(join(dbDir,'test.sqlite'))
  const id='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  try {
    db.exec('CREATE TABLE IF NOT EXISTS diary_entries (id TEXT PRIMARY KEY, owner TEXT, title TEXT, visibility TEXT, body TEXT, salt TEXT, iv TEXT, tag TEXT, created_at TEXT)')
    db.prepare('INSERT INTO diary_entries VALUES (?,?,?,?,?,?,?,?,?)').run(id,'user','旧日记','public','保留',null,null,null,'2026-01-01')
    for(const path of ['/api/diary','/api/ledger']) assert.equal((await fetch(BASE+path,{headers})).status,404)
    assert.equal(db.prepare('SELECT body FROM diary_entries WHERE id=?').get(id).body,'保留')
  } finally {db.prepare('DELETE FROM diary_entries WHERE id=?').run(id);db.close()}
})

test('服务器 Responses 供应商走直连并返回真实流式内容',async t=>{
  let received
  const upstream=createHttpServer(async(req,res)=>{
    let text='';for await(const chunk of req)text+=chunk
    received={url:req.url,authorization:req.headers.authorization,body:JSON.parse(text)}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.end('data: '+JSON.stringify({type:'response.output_text.delta',delta:'服务器测试'})+'\n\n'+'data: '+JSON.stringify({type:'response.completed',response:{usage:{input_tokens:2,output_tokens:3,total_tokens:5}}})+'\n\n')
  })
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{upstream.closeAllConnections();upstream.close(resolve)}))
  const token=(await login()).body.token
  const response=await fetch(BASE+'/api/chat',{method:'POST',signal:AbortSignal.timeout(5000),headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({endpoint:'http://127.0.0.1:'+upstream.address().port+'/v1',apiKey:'fake',providerProtocol:'responses',timeEnabled:false,body:{model:'test',messages:[{role:'user',content:'你好'}],stream:true}})})
  assert.equal(response.status,200);assert.match(await response.text(),/服务器测试/);assert.equal(received.url,'/v1/responses');assert.equal(received.authorization,'Bearer fake');assert.equal(received.body.input[0].content[0].text,'你好')
})

test('服务器 Claude 供应商目录与聊天使用原生协议直连',async t=>{
  const requests=[]
  const upstream=createHttpServer(async(req,res)=>{
    let text='';for await(const chunk of req)text+=chunk
    requests.push({url:req.url,key:req.headers['x-api-key'],version:req.headers['anthropic-version'],body:text?JSON.parse(text):null})
    if(req.url==='/v1/models'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({data:[{id:'claude-test'}]}));return}
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    res.end('event: content_block_delta\ndata: '+JSON.stringify({type:'content_block_delta',delta:{type:'text_delta',text:'Claude 可用'}})+'\n\n'+'event: message_stop\ndata: '+JSON.stringify({type:'message_stop'})+'\n\n')
  })
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{upstream.closeAllConnections();upstream.close(resolve)}))
  const token=(await login()).body.token,headers={Authorization:'Bearer '+token,'Content-Type':'application/json'},endpoint='http://127.0.0.1:'+upstream.address().port+'/v1'
  const model=await fetch(BASE+'/api/models',{method:'POST',headers,body:JSON.stringify({endpoint,apiKey:'fake',providerProtocol:'anthropic'})})
  assert.equal(model.status,200);assert.deepEqual((await model.json()).models,['claude-test'])
  const chat=await fetch(BASE+'/api/chat',{method:'POST',signal:AbortSignal.timeout(5000),headers,body:JSON.stringify({endpoint,apiKey:'fake',providerProtocol:'anthropic',timeEnabled:false,body:{model:'claude-test',messages:[{role:'user',content:'你好'}],stream:true}})})
  assert.equal(chat.status,200);assert.match(await chat.text(),/Claude 可用/)
  assert.deepEqual(requests.map(r=>r.url),['/v1/models','/v1/messages']);assert.ok(requests.every(r=>r.key==='fake'&&r.version==='2023-06-01'));assert.equal(requests[1].body.messages[0].content[0].text,'你好')
})

test('服务器 Gemini 原生目录与聊天使用直连请求',async t=>{
 const requests=[]
 const upstream=createHttpServer(async(req,res)=>{
  let text='';for await(const chunk of req)text+=chunk
  requests.push({url:req.url,key:req.headers['x-goog-api-key'],body:text?JSON.parse(text):null})
  if(req.url==='/v1beta/models'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({models:[{name:'models/gemini-test'}]}));return}
  res.writeHead(200,{'Content-Type':'text/event-stream'});res.end('data: '+JSON.stringify({candidates:[{content:{parts:[{text:'Gemini 可用'}]}}],usageMetadata:{promptTokenCount:3,candidatesTokenCount:2,totalTokenCount:5}})+'\n\n')
 })
 await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>{upstream.closeAllConnections();upstream.close(resolve)}))
 const token=(await login()).body.token,headers={Authorization:'Bearer '+token,'Content-Type':'application/json'},endpoint='http://127.0.0.1:'+upstream.address().port+'/v1beta'
 const models=await fetch(BASE+'/api/models',{method:'POST',headers,body:JSON.stringify({endpoint,modelsUrl:endpoint+'/models',apiKey:'fake',providerProtocol:'gemini'})})
 assert.equal(models.status,200);assert.deepEqual((await models.json()).models,['gemini-test'])
 const chat=await fetch(BASE+'/api/chat',{method:'POST',signal:AbortSignal.timeout(5000),headers,body:JSON.stringify({endpoint,apiKey:'fake',providerProtocol:'gemini',timeEnabled:false,body:{model:'gemini-test',messages:[{role:'user',content:'你好'}],stream:true}})})
 assert.equal(chat.status,200);assert.match(await chat.text(),/Gemini 可用/);assert.ok(requests.every(x=>x.key==='fake'));assert.match(requests[1].url,/streamGenerateContent/);assert.equal(requests[1].body.contents[0].parts[0].text,'你好')
})

test('真 HTTP：跨源记忆编辑可预检，并按助手拒绝串改', async () => {
  const preflight=await fetch(BASE+'/api/memory/records/test',{method:'OPTIONS',headers:{Origin:WEBVIEW_ORIGIN,'Access-Control-Request-Method':'PATCH','Access-Control-Request-Headers':'authorization,content-type'}})
  assert.equal(preflight.status,204)
  assert.match(preflight.headers.get('Access-Control-Allow-Methods'),/\bPATCH\b/)
  const authenticated=await fetch(BASE+'/api/login',{method:'POST',headers:{Origin:WEBVIEW_ORIGIN,'Content-Type':'application/json'},body:JSON.stringify({password:PW})})
  const {token}=await authenticated.json()
  assert.ok(token)
  const headers={Origin:WEBVIEW_ORIGIN,Authorization:'Bearer '+token,'Content-Type':'application/json'}
  const person='assistant-yanweixi'
  const created=await fetch(BASE+'/api/memory/records',{method:'POST',headers,body:JSON.stringify({person,title:'远程旧记忆标题',content:'编辑前保留',sourceConversationId:'source-7',sourceMessageIds:['message-7']})})
  assert.equal(created.status,201)
  const {record}=await created.json()
  const url=BASE+'/api/memory/records/'+record.id
  const edit=(owner,title)=>fetch(url,{method:'PATCH',headers,body:JSON.stringify({person:owner,title})})
  assert.equal((await edit('assistant-yanshuo','不可串改')).status,404)
  const saved=await edit(person,'远程新记忆标题')
  assert.equal(saved.status,200)
  assert.equal(saved.headers.get('Access-Control-Allow-Origin'),WEBVIEW_ORIGIN)
  const {record:updated}=await saved.json()
  assert.equal(updated.title,'远程新记忆标题')
  assert.equal(updated.sourceConversationId,'source-7')
  assert.equal(updated.sourceMessageIds[0],'message-7')
  assert.equal(updated.history[0].state.title,'远程旧记忆标题')
})
