// 备份存储块独立复扫（2026-12-27）P1 回归：不信任实现者自报，
// 对抗性假数据逐条复现后修复。
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectSecretValues, redactSecretValues, sha256HexBytes } from '../src/backupSlim.mjs'
import { collectPoolReferencedHashes, inspectPoolReferences, readCurrentRosterLocal, resolveSlimRestore, syncMediaPool, syncSlimPayloadMedia } from '../src/backupPool.mjs'
import { buildBundle, parseBundle, decodeBundle, runBackupPlan, splitFullPayload } from '../src/backupPlan.mjs'
import { backupFutureVersion, parseBackup } from '../src/backups.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'

class Storage {
  constructor(seed = {}) { this.map = new Map(Object.entries(seed)) }
  get length() { return this.map.size }
  key(i) { return [...this.map.keys()][i] ?? null }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}
function fakePool(initial = new Map()) {
  const files = initial
  return {
    files,
    list: () => [...files.entries()].map(([name, bytes]) => ({ name, size: bytes.length, modifiedAt: 1 })),
    ensureNomedia: () => ({ ok: true }),
    save: (name, bytes) => { if (files.has(name)) return { ok: true, exists: true, name }; files.set(name, Uint8Array.from(bytes)); return { ok: true, name } },
    read: name => files.has(name) ? { ok: true, bytes: files.get(name) } : { ok: false, error: 'missing' },
    remove: name => files.delete(name),
  }
}

test('P1 密钥采集认真实形状：vendors[].keys[].value/local.keys/分助手令牌/Bearer 裸令牌', () => {
  const S = 'sk-FAKE-RESACN-1234567890'
  const storage = new Storage({
    'ai-home.vendors': JSON.stringify([{ id: 'v1', name: 'Vendor', keys: [{ id: 'k1', value: S + '-VENDOR' }] }]),
    'ai-home.local.keys': JSON.stringify({ 'assistant-a1': S + '-LOCAL' }),
    'ai-home.local.mcp': JSON.stringify([{ id: 'm1', token: S + '-MCP', headers: { Authorization: 'Bearer ' + S + '-HDR' }, assistantTokens: { 'assistant-a1': S + '-AT' } }]),
    'ai-home.subscriptions': JSON.stringify([{ refreshToken: S + '-REF' }]),
    'ai-home.douyin.auth': JSON.stringify({ clientSecret: S + '-DY', accessToken: S + '-DA' }),
    'ai-home.speech.elevenlabs-key': S + '-EL',
    'ai-home.relayLedger.v1': JSON.stringify({ sites: { a: { value: S + '-RV' } } }),
  })
  const secrets = collectSecretValues(storage)
  const chat = ['-VENDOR', '-LOCAL', '-MCP', '-HDR', '-AT', '-REF', '-DY', '-DA', '-EL', '-RV']
    .map(suffix => '引用了 ' + S + suffix).join('；')
  const redacted = redactSecretValues(chat, secrets)
  assert.ok(!redacted.text.includes(S), '聊天里引用的密钥必须全剥：' + redacted.text)
  assert.equal(redacted.count, 10)
})

test('P1 瘦包实际导出：聊天/相册说明里引用的供应商 Key 不进文件', async () => {
  const S = 'sk-FAKE-EXPORT-1234567890'
  const storage = new Storage({
    'ai-home.vendors': JSON.stringify([{ id: 'v1', keys: [{ id: 'k1', value: S }] }]),
    'ai-home.conversations': JSON.stringify({ 'assistant-a1': [{ id: 'c1', messages: [{ id: 'm1', text: '我的 key 是 ' + S }] }] }),
    'ai-home.memoryCore.assistant-a1': JSON.stringify({ records: [{ id: 'r1', text: '记得 ' + S }] }),
  })
  const albumBytes = new TextEncoder().encode('album-picture')
  const digest = await sha256HexBytes(albumBytes)
  const payload = await buildBackupPayload('full', ['assistant-a1'], {
    storage, localMode: true,
    collectIndexed: async () => ({ indexed: { attachments: [] }, descriptors: [] }),
    collectAlbum: async () => ({ rows: [{ id: 'x', note: '说明里有 ' + S, digest, mime: 'image/png', bytes: albumBytes.length }], assets: [{ id: 'x', pool: digest }] }),
    readAlbumBytes: async () => albumBytes,
    collectMemorySnapshot: async () => ({ emotions: [], dreams: {}, tombstones: [] }),
  })
  const pool = fakePool()
  await syncSlimPayloadMedia(payload, pool, { storage })
  const content = await buildBundle({ mode: 'weekly', categories: splitFullPayload(payload), slim: true })
  // 束是 gzip+base64，解开逐类验明文
  const payloads = await decodeBundle(parseBundle(content))
  assert.ok(!JSON.stringify(payloads).includes(S))
})

test('P1 池文件截断同名不算齐全：同步修复重写、对账报缺', async () => {
  const bytes = new TextEncoder().encode('full-image-bytes-here')
  const hash = await sha256HexBytes(bytes)
  const pool = fakePool(new Map([[hash + '.png', bytes.slice(0, 5)]]))
  const check = await inspectPoolReferences({ mediaIndex: [{ hash, size: bytes.length }] }, pool, { includeIndex: true })
  assert.equal(check.missing, 1)
  const result = await syncMediaPool(
    [{ kind: 'album', hash, mime: 'image/png', size: bytes.length, loadBytes: async () => bytes }], pool, {})
  assert.equal(result.added, 1)
  assert.deepEqual([...pool.files.get(hash + '.png')], [...bytes])
})

test('P1 池写入被系统改名不冒充入池', async () => {
  const bytes = new TextEncoder().encode('img')
  const pool = fakePool()
  pool.save = name => ({ ok: true, name: name.replace('.png', ' (1).png') })
  await assert.rejects(
    syncMediaPool([{ kind: 'embedded', mime: 'image/png', bytes }], pool, {}), /改名/)
})

test('P1 恢复只读被引用的图：mediaIndex 里别人的图缺失不误报', async () => {
  const payload = { app: 'qijian', version: 1, kind: 'full', data: {
    slim: 1,
    local: { 'ai-home.conversations': '{"a":[]}' },
    roster: { assistants: [], userAvatars: {} },
    mediaIndex: [{ hash: 'a'.repeat(64), mime: 'image/png', size: 3 }],
    albums: { rows: [], assets: [] }, indexed: { attachments: [] },
  } }
  const resolved = await resolveSlimRestore(payload, fakePool(), {})
  assert.equal(resolved.missing.length, 0)
  assert.equal(resolved.wanted, 0)
})

test('P1 孤儿清理引用扫齐：保险/分项瘦包引用都在内，读不了中止', async () => {
  const hashA = 'a'.repeat(64), hashB = 'b'.repeat(64)
  const slimPayload = hash => JSON.stringify({ app: 'qijian', kind: 'full', version: 1,
    data: { slim: 1, local: {}, mediaIndex: [{ hash, mime: 'image/png', size: 1 }] } })
  const files = [
    { name: '栖间-整体-2026-12-27-120000-恢复前保险-x.json' },
    { name: '栖间-记忆-2026-12-27-120000.json' },
    { name: '别的.json' },
  ]
  const contents = new Map([[files[0].name, slimPayload(hashA)], [files[1].name, slimPayload(hashB)]])
  const deps = {
    read: name => contents.has(name) ? { ok: true, content: contents.get(name) } : { ok: false },
    parseBundle, decodeBundle, parseBackup, futureVersion: backupFutureVersion,
  }
  const referenced = await collectPoolReferencedHashes(files, deps)
  assert.deepEqual([...referenced].sort(), [hashA, hashB])
  await assert.rejects(
    collectPoolReferencedHashes(files, { ...deps, read: () => ({ ok: false }) }), /中止清理/)
  const future = JSON.stringify({ app: 'qijian', format: 'qijian-backup-bundle', version: 2, categories: {} })
  await assert.rejects(
    collectPoolReferencedHashes([{ name: '栖间-自动备份-每周-x.json' }],
      { ...deps, read: () => ({ ok: true, content: future }) }), /未来版本/)
})

test('P1 名册当前值读重键：characters spill 后不拿空副本合并', async () => {
  const storage = new Storage({ 'ai-home.assistants': '[{"id":"assistant-a1","name":"小晏"}]' })
  const current = await readCurrentRosterLocal(storage, {
    warmup: async () => {},
    readHeavy: key => key === 'ai-home.characters'
      ? '{"assistant-a1":{"avatar":"a","persona":"人物卡正文"}}' : null,
  })
  assert.ok(current['ai-home.characters'].includes('人物卡正文'))
  assert.ok(current['ai-home.assistants'].includes('小晏'))
})

test('P1 未来版本过期束不被轮换删掉', async () => {
  const now = Date.parse('2026-12-27T12:00:00')
  const futureName = '栖间-自动备份-每周-2026-11-01-120000.json'
  const saved = new Map([[futureName,
    JSON.stringify({ app: 'qijian', format: 'qijian-backup-bundle', version: 2, categories: {} })]])
  const build = async () => ({ app: 'qijian', version: 1, kind: 'full', data: {
    slim: 1, local: { 'ai-home.conversations': '{}', 'ai-home.memoryCore.a': '{"records":[]}' },
    roster: { assistants: [] }, albums: { rows: [], assets: [] }, dreaming: {},
    emotionStates: {}, indexed: { attachments: [] } }, __mediaDescriptors: [] })
  const result = await runBackupPlan({ people: [], storage: new Storage(), now,
    available: () => true,
    list: () => [...saved.entries()].map(([name, content]) => ({
      name, size: content.length, modifiedAt: name === futureName ? now - 56 * 864e5 : now })),
    save: (name, content) => { saved.set(name, content); return { ok: true } },
    read: name => saved.has(name) ? { ok: true, content: saved.get(name) } : { ok: false },
    remove: name => saved.delete(name), build, forceMode: 'weekly', pool: fakePool() })
  assert.ok(saved.has(futureName), '未来版本备份不能被旧版轮换删掉')
  assert.ok(!result.pruned.includes(futureName))
})

test('P1 按助手瘦包不同步别人的图：mediaIndex 只含被引用的', async () => {
  const mine = new TextEncoder().encode('my-image')
  const theirs = new TextEncoder().encode('their-image')
  const myHash = await sha256HexBytes(mine)
  const theirHash = await sha256HexBytes(theirs)
  const payload = { app: 'qijian', version: 1, kind: 'memory', data: {
    slim: 1, local: { 'ai-home.memoryCore.assistant-a1': '{"records":[]}' },
    roster: { assistants: [{ id: 'assistant-a1', name: '小晏', avatar: 'qijian-pool://' + myHash }], userAvatars: {} },
    albums: { rows: [], assets: [] }, indexed: { attachments: [] } },
    __mediaDescriptors: [
      { kind: 'embedded', hash: myHash, mime: 'image/png', size: mine.length, bytes: mine },
      { kind: 'embedded', hash: theirHash, mime: 'image/png', size: theirs.length, bytes: theirs },
    ] }
  const pool = fakePool()
  const result = await syncSlimPayloadMedia(payload, pool, {})
  assert.deepEqual(result.index.map(row => row.hash), [myHash])
  assert.equal(pool.files.size, 1)
})

test('图片池双附件同哈希，自动/手动实际恢复两条，且同大小损坏必发现', async () => {
  const pool = fakePool()
  const bytes = new TextEncoder().encode('same-image-data')
  const hash = await sha256HexBytes(bytes)
  const storage = new Storage()
  const make = () => ({
    app:'qijian',version:1,kind:'full',data:{
      slim:1,local:{'ai-home.conversations':'{}','ai-home.memoryCore.a1':'{"records":[]}'},
      indexed:{attachments:[{id:'a',name:'a.png'},{id:'b',name:'b.png'}]},
      roster:{assistants:[{id:'a1',avatar:'qijian-pool://'+hash}],userAvatars:{}},
      albums:{rows:[],assets:[]},
    },
    __mediaDescriptors:[
      {kind:'embedded',hash,mime:'image/png',bytes},
      ...['a','b'].map(id=>({id,kind:'attachment',mime:'image/png',stamp:'strong-'+id,size:bytes.length,loadBytes:async()=>bytes}))
    ],
  })
  const payload = make()
  await syncSlimPayloadMedia(payload,pool,{storage})
  assert.equal(pool.files.size,1)
  assert.deepEqual(payload.data.indexed.attachments.map(row=>row.pool),[hash,hash])
  const restored = await resolveSlimRestore(payload,pool)
  assert.equal(restored.payload.data.indexed.attachments.length,2)
  assert.equal(restored.missing.length,0)
  const saved = new Map()
  const deps = {storage,people:['a1'],pool,available:()=>true,build:async()=>make(),
    list:()=>[...saved].map(([name,content])=>({name,size:content.length,modifiedAt:Date.parse('2026-12-27T12:00:00Z')})),
    save:(name,content)=>{saved.set(name,content);return {ok:true,name}},
    read:name=>({ok:saved.has(name),content:saved.get(name)}),remove:name=>saved.delete(name),
    fingerprint:async()=> 'same-fingerprint',
  }
  const { verifyCompleteBackupFile, mergeCategoryPayloads } = await import('../src/backupPlan.mjs')
  const weekly = await runBackupPlan({...deps,now:Date.parse('2026-12-27T12:00:00Z'),forceMode:'weekly'})
  const name = weekly.saved[0]
  const original = mergeCategoryPayloads(await decodeBundle(parseBundle(saved.get(name))))
  assert.equal((await resolveSlimRestore(original,pool)).payload.data.indexed.attachments.length,2)
  const [imageName] = pool.files.keys()
  pool.files.set(imageName, new Uint8Array(bytes.length).fill(8))
  assert.equal((await inspectPoolReferences(original.data,pool)).missing,1)
  assert.notEqual(await verifyCompleteBackupFile(name,deps.read,pool),'verified')
  const corrected = await runBackupPlan({...deps,now:Date.parse('2026-12-28T12:00:00Z'),forceMode:'daily'})
  assert.equal(corrected.mode,'weekly')
  assert.deepEqual(pool.files.get(imageName),bytes)
  assert.equal(await verifyCompleteBackupFile(corrected.saved[0],deps.read,pool),'verified')
  pool.files.clear()
  assert.notEqual(await verifyCompleteBackupFile(name,deps.read,pool),'verified')
  const rebuilt = await runBackupPlan({...deps,now:Date.parse('2026-12-29T12:00:00Z'),forceMode:'daily'})
  assert.equal(rebuilt.mode,'weekly')
  assert.equal(pool.files.size,1)
  assert.equal((await resolveSlimRestore(original,pool)).payload.data.indexed.attachments.length,2)
})

test('名册头像缺失必须报告，旧本机头像不被覆盖；缺附件绑定禁止新包', async () => {
  const hash = 'd'.repeat(64), pool = fakePool()
  const payload = {kind:'full',data:{slim:1,local:{},roster:{assistants:[{id:'a1',avatar:'qijian-pool://'+hash}],userAvatars:{}}}}
  const result = await resolveSlimRestore(payload,pool,{currentLocal:{'ai-home.characters':'{"a1":{"avatar":"old-avatar","name":"小晏"}}'}})
  assert.equal(result.missingHashes.length,1)
  assert.match(result.missing.join(' '),/头像/)
  assert.equal(JSON.parse(result.payload.data.local['ai-home.characters']).a1.avatar,'old-avatar')
  await assert.rejects(syncSlimPayloadMedia({kind:'chat',data:{slim:1,local:{},indexed:{attachments:[{id:'no-binding'}]}}},pool),/引用不完整/)
})

test('完整备份刷新已知索引，分项不误删，备份与清理共用互斥',async()=>{
  const { beginBackupOperation, readPoolKnownIndex, writePoolKnownIndex } = await import('../src/backupPool.mjs')
  const storage = new Storage(), pool = fakePool()
  writePoolKnownIndex(storage,{deleted:{hash:'f'.repeat(64),stamp:'old'}})
  await syncSlimPayloadMedia({kind:'chat',data:{slim:1,local:{},indexed:{attachments:[]}}},pool,{storage})
  assert.ok(readPoolKnownIndex(storage).deleted)
  await syncSlimPayloadMedia({kind:'full',data:{slim:1,local:{},indexed:{attachments:[]}}},pool,{storage})
  assert.deepEqual(readPoolKnownIndex(storage),{})
  const release = beginBackupOperation(storage)
  assert.ok(release)
  assert.equal(beginBackupOperation(storage),null)
  assert.equal((await runBackupPlan({storage})).skipped,'busy')
  release()
  const next = beginBackupOperation(storage); assert.ok(next); next()
})

test('保险清理保留各范围最后一份已验证集合，不按日期让损坏新份挤走好份',async()=>{
  const { verifiedInsurancePrune } = await import('../src/backupPlan.mjs')
  const { attachBackupManifest } = await import('../src/backupManifest.mjs')
  const p = await attachBackupManifest({ app:'qijian',version:1,kind:'full',data:{slim:1,local:{'ai-home.conversations':'{}','ai-home.memoryCore.a1':'{"records":[]}'},indexed:{attachments:[]}} })
  const raw = JSON.stringify(p)
  const files = [1,2,3,4,5].map(i=>({name:'栖间-整体-恢复前保险-'+i+'.json',modifiedAt:i}))
  const read = name => ({ok:true,content:name.endsWith('-1.json')||name.endsWith('-2.json') ? raw : 'not-json'})
  const prune = await verifiedInsurancePrune(files,read,fakePool())
  assert.deepEqual(prune,[files[0].name])
  const onlyGood = name=>({ok:true,content:name.endsWith('-1.json')?raw:'not-json'})
  assert.deepEqual(await verifiedInsurancePrune(files,onlyGood,fakePool()),[])
})
