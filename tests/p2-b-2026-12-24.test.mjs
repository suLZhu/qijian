// P2 全修子任务 B（P2-4/5/6）行为测。
// P2-4 策略真行为在 RendererRecoveryPolicyTest.java（JUnit），
// 此处只验 MainActivity 接线；P2-5/6 用真 IDB/真流/真挂死注入。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import {
  applyLocalAttachments, rollbackLocalAttachments, localAttachmentsFingerprint,
  __attachmentFingerprintStatsForTests,
} from '../src/localBackend.mjs'
import { localCollectStamp } from '../src/backupService.mjs'
import {
  createValueHashCache, fingerprintHashStats, hashTextSync,
  __resetFingerprintHashStatsForTests, FINGERPRINT_CACHE_MAX_CHARS,
} from '../src/fingerprintHash.mjs'
import {
  createChatStreamEndTracker, runWithPipelineTimeout,
} from '../src/chatSendState.mjs'
import { synthesizeConfiguredSpeech } from '../src/speechProtocol.mjs'

const mem = (seed = {}) => {
  const m = new Map(Object.entries(seed))
  return { get length() { return m.size }, key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}
const java = name => readFileSync(new URL(
  '../android/app/src/main/java/com/sulzhu/aihome/' + name + '.java', import.meta.url), 'utf8')
const app = () => readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

// ── P2-4 接线 ────────────────────────────────────────────────────
test('P2-4 didCrash 区分系统回收：回收不计数、连环回收有界、手动重开清连击', () => {
  const activity = java('MainActivity')
  assert.match(activity, /recordRendererDeath\(detail == null \|\| detail\.didCrash\(\)\)/,
    '必须把 didCrash 传进计数决策，系统回收不计数')
  assert.match(activity, /shouldCountDeath\(didCrash\)/)
  assert.match(activity, /reclaimStreakNext\(/)
  assert.match(activity, /shouldAutoRecreate\(rendererDeaths\(\),\s*rendererReclaimStreak\(\),/)
  assert.match(activity, /RENDERER_RECLAIM_STREAK_KEY/, 'P1-1 连击落 SharedPreferences 跨 recreate')
  assert.match(activity, /RENDERER_LAST_RECOVERY_KEY/, 'P1-1 上次重建时刻落盘')
  assert.match(activity, /persistReclaimState\(RendererRecoveryPolicy\.reclaimStreakNext\(/, '回收即落盘连击')
  assert.doesNotMatch(activity, /private long\[\] rendererReclaimStreak =/, '连击不得再是实例字段')
  assert.match(activity, /scheduleHealthyReclaimClear\(\)/, '健康运行清零')
  assert.match(activity, /persistReclaimState\(new long\[0\]/, '手动重开清回收连击并落盘')
  const policy = java('RendererRecoveryPolicy')
  assert.match(policy, /shouldCountDeath\(boolean didCrash\) \{\s*return didCrash;/)
  assert.match(policy, /MAX_AUTO_RECLAIM_RECREATES = 5/)
  assert.match(policy, /if \(!foreground\) return new long\[0\];/,
    '后台回收连击清零，永不弹恢复对话框')
})

// ── P2-5 附件元数据指纹 ──────────────────────────────────────────
test('P2-5 附件指纹只读元数据：复扫不读 data 行，值与旧算法一致', async () => {
  const prior = globalThis.localStorage
  globalThis.localStorage = mem()
  try {
    const id = '32345678-1234-1234-1234-123456789012'
    const data = 'b'.repeat(512 * 1024)
    await applyLocalAttachments([{ id, mime: 'image/png', data }])
    const first = await localAttachmentsFingerprint()
    const before = __attachmentFingerprintStatsForTests()
    assert.equal(await localAttachmentsFingerprint(), first)
    const after = __attachmentFingerprintStatsForTests()
    assert.equal(after.rowsRead, before.rowsRead, '元数据齐全时复扫不得读附件 data 行')
    assert.ok(after.metaHits > before.metaHits, '复扫应命中元数据小表')
    // 同 id 同长改一字经正常写路径更新元数据，指纹必须变。
    await applyLocalAttachments([{ id, mime: 'image/png', data: data.slice(0, 9000) + 'c' + data.slice(9001) }])
    assert.notEqual(await localAttachmentsFingerprint(), first, '同长改一字仍检出')
  } finally { globalThis.localStorage = prior }
})

test('P2-5 缺元数据回填与孤儿元数据清理，值不变', async () => {
  const prior = globalThis.localStorage
  globalThis.localStorage = mem()
  try {
    const id = '42345678-1234-1234-1234-123456789012'
    await applyLocalAttachments([{ id, mime: 'image/png', data: 'd'.repeat(100000) }])
    const first = await localAttachmentsFingerprint()
    // 模拟存量/外部写入：直接删元数据行，指纹应只读该行回填。
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('ai-home-local-attachments')
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('attachmentMeta', 'readwrite')
        tx.objectStore('attachmentMeta').delete(id)
        tx.objectStore('attachmentMeta').put(
          { id: 'orphan-meta', mime: 'x', length: 1, poly: 1, multiplier: 33 }, 'orphan-meta')
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => reject(tx.error)
      }
      req.onerror = () => reject(req.error)
    })
    const before = __attachmentFingerprintStatsForTests()
    assert.equal(await localAttachmentsFingerprint(), first, '回填后指纹值与回填前一致')
    const mid = __attachmentFingerprintStatsForTests()
    assert.ok(mid.rowsRead > before.rowsRead, '缺元数据时应读行回填')
    assert.ok(mid.backfilled > before.backfilled, '回填应落元数据小表')
    // 回填后复扫不再读行；孤儿元数据已被清，不影响指纹。
    assert.equal(await localAttachmentsFingerprint(), first)
    assert.equal(__attachmentFingerprintStatsForTests().rowsRead, mid.rowsRead)
  } finally { globalThis.localStorage = prior }
})

test('P2-5 回滚删元数据逼回填，指纹回到回滚前', async () => {
  const prior = globalThis.localStorage
  globalThis.localStorage = mem()
  try {
    const id = '52345678-1234-1234-1234-123456789012'
    await applyLocalAttachments([{ id, mime: 'image/png', data: 'e'.repeat(50000) }])
    const first = await localAttachmentsFingerprint()
    const previous = await applyLocalAttachments([{ id, mime: 'image/png', data: 'f'.repeat(50000) }])
    assert.notEqual(await localAttachmentsFingerprint(), first)
    await rollbackLocalAttachments(previous)
    const before = __attachmentFingerprintStatsForTests()
    assert.equal(await localAttachmentsFingerprint(), first, '回滚后指纹应回到原值')
    assert.ok(__attachmentFingerprintStatsForTests().rowsRead > before.rowsRead,
      '回滚删元数据后首次指纹读行回填，不用陈旧元数据')
  } finally { globalThis.localStorage = prior }
})

test('P2-5 指纹缓存常驻上限 16MB 且淘汰最旧', async () => {
  assert.equal(FINGERPRINT_CACHE_MAX_CHARS, 16 * 1024 * 1024)
  const cache = createValueHashCache({ minChars: 4, maxChars: 1000 })
  await cache.hash('a', 'a'.repeat(600))
  await cache.hash('b', 'b'.repeat(600))
  assert.ok(cache.chars <= 1000, '缓存总量不得越上限，实际 ' + cache.chars)
  __resetFingerprintHashStatsForTests()
  await cache.hash('b', 'b'.repeat(600))
  assert.equal(fingerprintHashStats().cacheHits, 1, '最近使用的保留')
  await cache.hash('a', 'a'.repeat(600))
  assert.equal(fingerprintHashStats().cacheMisses, 1, '最旧的已被淘汰')
})

test('P2-5 localCollectStamp 异步分片：大值 yield、值稳定、改一字检出', async () => {
  const big = 'x'.repeat(1024 * 1024)
  const storage = mem({ 'ai-home.conversations': big })
  __resetFingerprintHashStatsForTests()
  const first = await localCollectStamp(storage)
  assert.ok(first)
  assert.ok(fingerprintHashStats().yields > 0, '回退戳大值必须分片 yield，不同步扫完')
  // 与旧同步口径同值：单键 parts 拼接后 fnv。
  const part = 'ai-home.conversations:' + big.length + ':' + hashTextSync(big).toString(36)
  assert.equal(first, hashTextSync(part).toString(36) + ':1', '戳值与同步版逐字一致')
  assert.equal(await localCollectStamp(storage), first)
  storage.setItem('ai-home.conversations', big.slice(0, 5000) + 'y' + big.slice(5001))
  assert.notEqual(await localCollectStamp(storage), first)
})

// ── P2-6a 总截止 + 字符上限 ──────────────────────────────────────
test('P2-6a finish 后真增量不断顺延也吊不过总截止', () => {
  let now = 1000
  const tracker = createChatStreamEndTracker({ graceMs: 3000, maxTailMs: 10000, now: () => now })
  tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'stop' }] })
  // 网关每 2s 发一帧真增量：旧口径宽限不断顺延、无限吊住。
  for (let i = 0; i < 10; i++) {
    now += 2000
    tracker.noteChunk({ choices: [{ delta: { content: '尾' } }] })
    if (now < 11000) assert.equal(tracker.expired(), false, '总截止前不误截 t=' + now)
  }
  assert.equal(tracker.expired(), true, 'finish+maxTailMs 总截止必须收尾')
  assert.equal(tracker.idleBudgetMs(90000), 0)
})

test('P2-6a 增量字符上限：正文/工具参数都计数，超限 capped 明示', () => {
  const tracker = createChatStreamEndTracker({ maxDeltaChars: 100, now: () => 1000 })
  assert.equal(tracker.noteChunk({ choices: [{ delta: { content: 'x'.repeat(60) } }] }), false)
  assert.equal(tracker.noteChunk({
    choices: [{ delta: { tool_calls: [{ id: 'c1', function: { name: 'web_search', arguments: 'y'.repeat(50) } }] } }],
  }), true, '超上限应立即结束本轮流')
  assert.equal(tracker.capped, true)
  assert.ok(tracker.deltaChars > 100)
  const source = readFileSync(new URL('../src/chatStream.mjs', import.meta.url), 'utf8')
  assert.match(source, /streamEnd\.capped/, '共用解析器必须把 capped 明示为未完成，不冒充完整回复')
  assert.match(source, /buffer\.length>STREAM_MAX_DELTA_CHARS/, '单行无换行无限涨同样封顶')
})

// ── P2-6b usage 后工具尾巴 ───────────────────────────────────────
test('P2-6b finish+usage 后工具尾巴不截，无尾巴短宽限收尾', () => {
  let now = 1000
  const tracker = createChatStreamEndTracker({
    graceMs: 3000, toolTailGraceMs: 1000, maxTailMs: 30000, now: () => now,
  })
  tracker.noteChunk({ choices: [{ delta: { tool_calls: [{ id: 'c1', function: { name: 'web_search', arguments: '{"q":' } }] } }] })
  tracker.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now = 1100
  assert.equal(tracker.noteChunk({ choices: [], usage: { total_tokens: 9 } }), false,
    '工具回合 usage 到达不立即结束，留尾巴宽限')
  now = 1800
  tracker.noteChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"天气"}' } }] } }] })
  now = 2500
  assert.equal(tracker.expired(), false, '工具尾巴已吃到，宽限顺延不截参数')
  now = 4800
  assert.equal(tracker.expired(), true, '尾巴停了照样到期收尾')

  // 无尾巴：usage 后 1s 收尾，不等满 finish 宽限。
  let now2 = 1000
  const t2 = createChatStreamEndTracker({ graceMs: 3000, toolTailGraceMs: 1000, now: () => now2 })
  t2.noteChunk({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  now2 = 1100
  assert.equal(t2.noteChunk({ choices: [], usage: { total_tokens: 1 } }), false)
  now2 = 2099
  assert.equal(t2.expired(), false)
  now2 = 2100
  assert.equal(t2.expired(), true, '无工具尾巴时短宽限到期收尾')
  // 无工具参与：usage 仍立即结束（旧行为不变）。
  const t3 = createChatStreamEndTracker({ now: () => 1000 })
  t3.noteChunk({ choices: [{ delta: {}, finish_reason: 'stop' }] })
  assert.equal(t3.noteChunk({ choices: [], usage: { total_tokens: 1 } }), true)
})

// ── P2-6c 管线超时 ───────────────────────────────────────────────
test('P2-6c 管线挂死无视 abort 也按时超时复位，迟到结果丢弃', async () => {
  // 确定性假调度器：不靠墙钟量级断言，手动触发超时回调。
  let pipelineSignal
  let fireTimeout
  let cleared = false
  const pending = runWithPipelineTimeout(signal => {
    pipelineSignal = signal
    return new Promise(() => {}) // 挂死且无视 abort
  }, {
    timeoutMs: 60000, label: '工具调用',
    setTimeoutImpl: fn => { fireTimeout = fn; return 1 },
    clearTimeoutImpl: () => { cleared = true },
  })
  let settled = false
  pending.then(() => { settled = true }, () => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false, '超时回调未触发前不得提前复位')
  assert.equal(pipelineSignal.aborted, false)
  fireTimeout()
  await assert.rejects(pending,
    error => error.code === 'pipeline-timeout' && /工具调用超时/.test(error.message))
  assert.equal(pipelineSignal.aborted, true, '超时必须 abort 传给管线的 signal')
  assert.equal(cleared, true, '收尾必须清掉超时定时器')
})

test('P2-6c 管线正常完成与调用方主动停止语义不变', async () => {
  assert.equal(await runWithPipelineTimeout(async () => 'ok', { timeoutMs: 1000 }), 'ok')
  const controller = new AbortController()
  const pending = runWithPipelineTimeout(
    signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    { timeoutMs: 5000, signal: controller.signal, label: '语音合成' },
  )
  controller.abort(new Error('用户停止'))
  await assert.rejects(pending, /用户停止/, '用户停止原样透传，不冒充超时')
})

test('P2-6c 语音合成接口挂死按时超时，不吊住 busy', async () => {
  const vendor = { id: 'v1', name: 'V', endpoint: 'https://example.invalid/v1', keys: [{ value: 'k', enabled: true }] }
  const config = { provider:'compatible', source:'vendor', vendor:'v1', model: 'tts-1', voice: 'alloy', path: 'audio/speech' }
  let fetchSignal
  await assert.rejects(
    synthesizeConfiguredSpeech({ vendors:[vendor], settings:config, text: '你好', timeoutMs: 60,
      fetchImpl: (url, init) => { fetchSignal = init?.signal; return new Promise(() => {}) } }),
    /语音合成超时/,
  )
  assert.equal(fetchSignal?.aborted, true, '超时必须 abort 语音请求 signal')
})

test('P2-6c/d App 接线：工具超时与 send 永不抛', () => {
  const source = app()
  assert.match(source, /runWithPipelineTimeout\(async pipelineSignal=>\{\s*const toolResponse=await apiFetch\('\/api\/mcp\//,
    'MCP 工具执行必须有总超时')
  assert.match(source, /label:'联网搜索'/)
  assert.match(source, /label:'网页读取'/)
  assert.match(source, /label:'工作区操作'/)
  const sendWrapper = source.slice(source.indexOf('async function send('), source.indexOf('async function sendTurn('))
  assert.doesNotMatch(sendWrapper, /throw error/, 'send 永不抛，try 前抛错收成 fail 不成 unhandled rejection')
  assert.match(sendWrapper, /send_preflight_failed/)
  assert.match(sendWrapper, /return 'fail'/)
})
