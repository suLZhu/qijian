import test from 'node:test';import assert from 'node:assert/strict'
import {gzipText,gunzipText,bytesToBase64,base64ToBytes,dailyIncrementPlan,retentionPrunePlan,backupTableRows} from '../src/backupPlan.mjs'
test('大聊天JSON gzip压缩率与往返',async()=>{
  const chat=JSON.stringify(Array.from({length:5000},(_,i)=>({id:i,role:i%2?'assistant':'user',content:'今天天气不错，我们聊聊栖间的备份和记忆。'.repeat(3)})))
  const gz=await gzipText(chat);const back=await gunzipText(base64ToBytes(bytesToBase64(gz)))
  console.log('原始',chat.length,'压缩后',gz.length,'压缩率',(100*(1-gz.length/chat.length)).toFixed(1)+'%')
  assert.equal(back,chat);assert.ok(gz.length/chat.length<0.2)
})
test('每日增量没变化不存',()=>{
  const plan=dailyIncrementPlan({chat:'a',memory:'b',settings:'c',world:'d'},{chat:'a',memory:'x',settings:'c',world:'d'})
  assert.deepEqual(plan.filter(p=>p.changed).map(p=>p.id),['memory'])
})
test('保留清理不碰手动',()=>{
  const now=Date.now();const files=[
   {name:'栖间-自动快照-recent-old.json',modifiedAt:now-10*864e5,size:100},
   {name:'栖间-手动备份.json',modifiedAt:now-90*864e5,size:100},
   {name:'栖间-自动快照-weekly-old.json',modifiedAt:now-40*864e5,size:100},
   {name:'栖间-恢复前保险.json',modifiedAt:now-90*864e5,size:100}]
  assert.deepEqual(retentionPrunePlan(files,{now}).sort(),['栖间-自动快照-recent-old.json','栖间-自动快照-weekly-old.json'])
})
test('表格日期行分类格',()=>{
  const rows=backupTableRows([{date:'2026-12-16',category:'chat',size:100},{date:'2026-12-16',category:'memory',size:50},{date:'2026-12-15',category:'chat',size:80}])
  assert.equal(rows[0].total,150);assert.equal(rows.length,2)
})

import {
  splitFullPayload, mergeCategoryPayloads, buildBundle, parseBundle, decodeBundle,
  decodeBundleCategory, runBackupPlan, dueBackupMode, bundleIndexEntry, categoryOfLocalKey,
  readBackupPlanState,
} from '../src/backupPlan.mjs'
import { makeBackupEnvelope } from '../src/backups.mjs'
import { verifyBackupManifest } from '../src/backupManifest.mjs'

function fullFixture() {
  const payload = makeBackupEnvelope('full', {
    'ai-home.conversations': '{"assistant-a":[{"id":"c1"}]}',
    'ai-home.messages': '{"c1":[{"role":"user","content":"你好"}]}',
    'ai-home.local.memoryRecords': '[{"id":"m1"}]',
    'ai-home.vendors': '[{"id":"v1"}]',
    'ai-home.themePrefs': '{"pack":"huajian"}',
    'ai-home.assistants': '[{"id":"assistant-a"}]',
    'ai-home.worldEntries': '[{"id":"w1"}]',
    'ai-home.local.mcp': '[{"id":"s1"}]',
    'ai-home.skills.assistant-a': '[]',
  }, {
    keys: { 'assistant-a': 'sk-x' },
    memory: { 'assistant-a': [{ id: 'm1' }] },
    mcp: { version: 1, services: [], bindings: [] },
    attachments: [{ id: 'a1' }],
    records: { version: 1, tables: { scheduled_tasks: [] } },
  })
  payload.data.storageMode = 'local'
  payload.data.indexed = { attachments: [{ id: 'a1' }], customAssets: { bg: 'x' } }
  payload.data.dreaming = { nights: [] }
  payload.data.memoryTombstones = [{ id: 'gone' }]
  payload.data.futureSegment = { keep: true }
  return payload
}

test('分类切分无遗漏、拼回往返无损', () => {
  const full = fullFixture()
  const split = splitFullPayload(full)
  assert.deepEqual(Object.keys(split.chat.data.local).sort(), ['ai-home.conversations', 'ai-home.messages'])
  assert.ok(split.memory.data.local['ai-home.local.memoryRecords'])
  assert.ok(split.settings.data.local['ai-home.themePrefs'])
  assert.ok(split.settings.data.local['ai-home.assistants'])
  assert.ok(split.world.data.local['ai-home.worldEntries'])
  assert.ok(split.world.data.local['ai-home.skills.assistant-a'])
  assert.deepEqual(Object.keys(split.chat.data.server), ['attachments'])
  assert.deepEqual(Object.keys(split.memory.data.server), ['memory'])
  assert.deepEqual(Object.keys(split.world.data.server), ['mcp'])
  assert.deepEqual(Object.keys(split.settings.data.server).sort(), ['keys', 'records'])
  assert.deepEqual(Object.keys(split.chat.data.indexed), ['attachments'])
  assert.deepEqual(Object.keys(split.settings.data.indexed), ['customAssets'])
  assert.equal(categoryOfLocalKey('ai-home.themePackActive'), 'settings')
  const merged = mergeCategoryPayloads(Object.values(split))
  assert.deepEqual(merged.data, full.data)
})

test('束文件往返：gzip 分类、哈希校验、清单可验', async () => {
  const split = splitFullPayload(fullFixture())
  const text = await buildBundle({ mode: 'weekly', date: new Date(2026, 11, 16, 9), categories: split })
  const bundle = parseBundle(text)
  assert.equal(bundle.mode, 'weekly')
  assert.equal(bundle.date, '2026-12-16')
  const chat = await decodeBundleCategory(bundle, 'chat')
  assert.equal(chat.data.local['ai-home.conversations'], '{"assistant-a":[{"id":"c1"}]}')
  assert.equal((await verifyBackupManifest(chat)).verified, true)
  const merged = mergeCategoryPayloads(await decodeBundle(bundle))
  assert.deepEqual(merged.data, fullFixture().data)
  const entry = bundleIndexEntry('栖间-自动备份-每周-2026-12-16-090000.json', bundle)
  assert.ok(entry.categories.chat > 0 && entry.categories.settings > 0)
  const tampered = JSON.parse(text)
  tampered.categories.chat.hash = '0'.repeat(64)
  await assert.rejects(() => decodeBundleCategory(tampered, 'chat'), /校验失败/)
  assert.equal(parseBundle('{"app":"qijian","kind":"full"}'), null)
})

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed))
  return {
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
    getItem: key => map.has(key) ? map.get(key) : null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
  }
}

test('自动备份运行：每周全量、每日无变化跳过、变化只存该类、手动不改基线', async () => {
  const storage = memoryStorage()
  const store = new Map()
  let payload = fullFixture()
  const deps = {
    people: ['assistant-a'], storage,
    available: () => true,
    list: () => [...store.entries()].map(([name, content]) => ({ name, size: content.length, modifiedAt: Date.parse('2026-12-16T09:00:00') })),
    save: (name, content) => { store.set(name, content); return { ok: true, name } },
    read: name => ({ ok: true, content: store.get(name) }),
    remove: name => store.delete(name),
    build: async () => JSON.parse(JSON.stringify(payload)),
  }
  const day1 = Date.parse('2026-12-16T09:00:00')
  assert.equal(dueBackupMode(readBackupPlanState(storage), day1, []), 'weekly')
  const weekly = await runBackupPlan({ ...deps, now: day1 })
  assert.equal(weekly.mode, 'weekly')
  assert.deepEqual(weekly.categories.sort(), ['chat', 'memory', 'settings', 'world'])
  const sameDay = await runBackupPlan({ ...deps, now: day1 + 3600e3 })
  assert.equal(sameDay.skipped, 'not-due')
  const day2 = Date.parse('2026-12-17T09:00:00')
  const unchanged = await runBackupPlan({ ...deps, now: day2 })
  assert.equal(unchanged.skipped, 'unchanged')
  payload = fullFixture()
  payload.data.local['ai-home.local.memoryRecords'] = '[{"id":"m2"}]'
  const day3 = Date.parse('2026-12-18T09:00:00')
  const daily = await runBackupPlan({ ...deps, now: day3 })
  assert.equal(daily.mode, 'daily')
  assert.deepEqual(daily.categories, ['memory'])
  const hashesBefore = readBackupPlanState(storage).hashes
  payload = fullFixture()
  payload.data.local['ai-home.conversations'] = '{"assistant-a":[{"id":"c9"}]}'
  const manual = await runBackupPlan({ ...deps, now: day3 + 3600e3, forceMode: 'manual' })
  assert.equal(manual.mode, 'manual')
  assert.deepEqual(readBackupPlanState(storage).hashes, hashesBefore)
})

test('保留清理：上限只删最旧自动备份，手动/保险不动，旧 monthly 留 31 天', () => {
  const now = Date.parse('2026-12-16T09:00:00')
  const files = [
    { name: '栖间-自动备份-每日-2026-12-01-090000.json', modifiedAt: now - 15 * 864e5, size: 10 },
    { name: '栖间-自动备份-每周-2026-11-01-090000.json', modifiedAt: now - 45 * 864e5, size: 10 },
    { name: '栖间-自动快照-monthly-2026-11-20-090000.json', modifiedAt: now - 26 * 864e5, size: 10 },
    { name: '栖间-手动备份-手动-2026-01-01-090000.json', modifiedAt: now - 300 * 864e5, size: 10 },
    { name: '栖间-整体-2026-01-01-090000-恢复前保险-x.json', modifiedAt: now - 300 * 864e5, size: 10 },
  ]
  assert.deepEqual(retentionPrunePlan(files, { now }).sort(), [
    '栖间-自动备份-每周-2026-11-01-090000.json',
    '栖间-自动备份-每日-2026-12-01-090000.json',
  ].sort())
  const big = [
    { name: '栖间-自动备份-每周-old.json', modifiedAt: now - 864e5, size: 400 },
    { name: '栖间-自动备份-每日-new.json', modifiedAt: now, size: 400 },
    { name: '栖间-手动备份-手动-x.json', modifiedAt: now - 864e5, size: 400 },
  ]
  // 总量 1200 > 上限 500：删自动两份后剩手动 400，不碰手动。
  assert.deepEqual(retentionPrunePlan(big, { now, maxTotalBytes: 500 }).sort(), [
    '栖间-自动备份-每日-new.json', '栖间-自动备份-每周-old.json',
  ].sort())
})

test('大聊天夹具（ varied 文本）压缩率实测', async () => {
  const words = ['栖间', '备份', '记忆', '窗外', '下雨', '晚安', '模型', '主题', '世界书', '聊天', '明天', '记得', '喜欢', '安静', '灯光', '故事']
  let seed = 42
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const messages = Array.from({ length: 8000 }, (_, i) => ({
    id: 'm' + i, role: i % 2 ? 'assistant' : 'user',
    content: Array.from({ length: 24 }, () => words[Math.floor(rand() * words.length)]).join('') + '。',
    at: 1765000000000 + i * 60000,
  }))
  const chat = JSON.stringify(messages)
  const gz = await gzipText(chat)
  console.log('varied 大聊天原始', chat.length, 'gzip 后', gz.length, '压缩率', (100 * (1 - gz.length / chat.length)).toFixed(1) + '%')
  assert.equal(await gunzipText(gz), chat)
  assert.ok(gz.length / chat.length < 0.55)
})
