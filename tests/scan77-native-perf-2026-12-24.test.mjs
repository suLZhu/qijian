// scan77 原生/性能片（P1-11/12 + P2）：渲染恢复有界接线、指纹
// 分片/缓存/去重的量级断言、strip 流式等值。策略本身的真行为测
// 在 RendererRecoveryPolicyTest.java（JUnit），此处只验接线。
import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { cheapBackupFingerprint, memoryTablesFingerprint } from '../src/backupService.mjs'
import {
  FINGERPRINT_SLICE_CHARS, createValueHashCache, fingerprintHashStats,
  hashTextChunked, hashTextSync, __resetFingerprintHashStatsForTests,
} from '../src/fingerprintHash.mjs'
import {
  applyLocalAttachments, localAttachmentsFingerprint,
  __attachmentFingerprintStatsForTests,
} from '../src/localBackend.mjs'
import {
  jsonValueEqualsText, stripMirroredHeavyFields, __resetIdbStateForTests,
  __jsonEqualsStatsForTests, __resetJsonEqualsStatsForTests,
} from '../src/idbStateStore.mjs'

const mem = (seed = {}) => {
  const m = new Map(Object.entries(seed))
  return { get length() { return m.size }, key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}
const java = name => readFileSync(new URL(
  '../android/app/src/main/java/com/sulzhu/aihome/' + name + '.java', import.meta.url), 'utf8')

test('P1-11 渲染死亡计数持久化+策略决策+手动重开清计数，恢复期不丢原生续装', () => {
  const activity = java('MainActivity')
  assert.match(activity, /recordRendererDeath\(detail == null \|\| detail\.didCrash\(\)\)/, 'P2-4: 系统回收不计数')
  assert.match(activity, /RendererRecoveryPolicy\.record\(rendererDeaths\(\), now\)/)
  assert.match(activity, /\.commit\(\)/, '计数须同步落盘，进程被杀不洗白')
  assert.match(activity, /shouldAutoRecreate\(rendererDeaths\(\)/)
  assert.match(activity, /clearRendererDeaths\(\); persistReclaimState\(new long\[0\],/)
  assert.match(activity, /RENDERER_RECLAIM_STREAK_KEY/, 'P1-1 连击落盘跨 recreate')
  assert.doesNotMatch(activity, /lastAutoRendererRecoveryAt|>= 5000L/,
    '旧的 5 秒间隔口径必须退役，>5s 反复崩也要有界')
  const policy = java('RendererRecoveryPolicy')
  assert.match(policy, /MAX_AUTO_RECREATES = 3/)
  assert.match(policy, /WINDOW_MS = 10L \* 60L \* 1000L/)
  const onResume = activity.slice(activity.indexOf('public void onResume()'), activity.indexOf('public void onStop()'))
  const gone = onResume.slice(onResume.indexOf('if (rendererGone)'), onResume.indexOf('scheduleRendererRecovery()'))
  assert.match(gone, /systemBridge\.onResume\(\)/)
  assert.match(gone, /oauthBridge\.restore\(\)/)
  const onNewIntent = activity.slice(activity.indexOf('protected void onNewIntent'), activity.indexOf('public void onResume()'))
  assert.match(onNewIntent, /handleOpenIntent\(intent\)/)
  assert.doesNotMatch(onNewIntent, /!rendererGone/)
})

test('P1-12 分片哈希与同步哈希同结果，精确值缓存只认逐字相等', async () => {
  const text = '栖间指纹'.repeat(100000) + '尾'
  assert.equal(await hashTextChunked(text), hashTextSync(text))
  assert.equal(await hashTextChunked(text, 7, 1024), hashTextSync(text, 7))
  const cache = createValueHashCache({ minChars: 4, maxChars: 1024 })
  const big = 'x'.repeat(500)
  assert.equal(await cache.hash('k', big), hashTextSync(big))
  __resetFingerprintHashStatsForTests()
  assert.equal(await cache.hash('k', big), hashTextSync(big))
  assert.equal(fingerprintHashStats().cacheHits, 1)
  assert.equal(fingerprintHashStats().charsHashed, 0, '命中不得再逐字扫')
  const changed = big.slice(0, 250) + 'y' + big.slice(251)
  assert.notEqual(await cache.hash('k', changed), hashTextSync(big), '同长改一字必须未命中且哈希变')
  assert.equal(fingerprintHashStats().cacheMisses, 1)
})

test('P1-12 大库指纹：首扫分片 yield，复扫吃缓存，改抽样区外一字仍检出', async () => {
  const prior = globalThis.localStorage
  const big = 'x'.repeat(8 * 1024 * 1024)
  const storage = mem({ 'ai-home.conversations': big })
  globalThis.localStorage = storage
  try {
    __resetFingerprintHashStatsForTests()
    const first = await cheapBackupFingerprint(storage)
    assert.ok(first)
    const afterFirst = fingerprintHashStats()
    assert.ok(afterFirst.yields >= Math.floor(big.length / FINGERPRINT_SLICE_CHARS) - 1,
      '8MB 值必须分片 yield，实际 yields=' + afterFirst.yields)
    assert.ok(afterFirst.charsHashed >= big.length, '首扫仍是全量哈希，不抽样')

    __resetFingerprintHashStatsForTests()
    assert.equal(await cheapBackupFingerprint(storage), first)
    const afterSecond = fingerprintHashStats()
    assert.ok(afterSecond.cacheHits >= 1, '未变化大值复扫应命中精确值缓存')
    // 确定性量级断言（rescan P2-8）：墙钟在全量并行负载下 flaky，
    // 只认逐字哈希量骤降，不认毫秒数。
    assert.ok(afterSecond.charsHashed < 100000,
      '复扫逐字哈希量应骤降，实际 ' + afterSecond.charsHashed)

    storage.setItem('ai-home.conversations', big.slice(0, 7000) + 'y' + big.slice(7001))
    assert.notEqual(await cheapBackupFingerprint(storage), first,
      '同长、原抽样区外改一字仍必须检出')
  } finally { globalThis.localStorage = prior }
})

test('P1-12 指纹在飞去重：并发调用只扫一遍', async () => {
  const prior = globalThis.localStorage
  const storage = mem({ 'ai-home.conversations': 'y'.repeat(1024 * 1024) })
  globalThis.localStorage = storage
  try {
    await cheapBackupFingerprint(storage) // 先热缓存/记忆库
    __resetFingerprintHashStatsForTests()
    const [a, b] = await Promise.all([cheapBackupFingerprint(storage), cheapBackupFingerprint(storage)])
    assert.equal(a, b)
    assert.equal(fingerprintHashStats().scans, 1, '并发指纹应去重为一次扫描')
  } finally { globalThis.localStorage = prior }
})

test('P1-12/P2-5 附件指纹与旧全量顺序哈希等价，复扫只读元数据，改一字检出', async () => {
  const prior = globalThis.localStorage
  globalThis.localStorage = mem()
  try {
    const id = '22345678-1234-1234-1234-123456789012'
    const data = 'a'.repeat(1024 * 1024)
    await applyLocalAttachments([{ id, mime: 'image/png', data }])
    const first = await localAttachmentsFingerprint()
    // 旧算法朴素复算：段哈希线性展开必须与顺序 mix 逐字一致。
    let h = 5381
    const segment = id + ':image/png:' + data.length + ':' + data + ';'
    for (let i = 0; i < segment.length; i++) h = ((h << 5) + h + segment.charCodeAt(i)) | 0
    assert.ok(first.endsWith(':' + (h >>> 0).toString(36)), '附件指纹值不得因成本改造漂移：' + first)
    const before = __attachmentFingerprintStatsForTests()
    assert.equal(await localAttachmentsFingerprint(), first)
    const after = __attachmentFingerprintStatsForTests()
    assert.ok(after.metaHits > before.metaHits, '未变化附件复扫应命中元数据小表')
    assert.equal(after.rowsRead, before.rowsRead, '复扫不得再逐条读附件 data 行')
    await applyLocalAttachments([{ id, mime: 'image/png', data: data.slice(0, 6000) + 'b' + data.slice(6001) }])
    assert.notEqual(await localAttachmentsFingerprint(), first)
  } finally { globalThis.localStorage = prior }
})

test('P1-12 记忆表 getAll 回退路径分片哈希且结果不变', async () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ id: 'm' + i, content: '记忆'.repeat(100) + i }))
  const db = {
    objectStoreNames: { contains: name => name === 'items' },
    transaction: () => {
      const tx = {}
      tx.objectStore = () => ({
        getAll: () => {
          const req = { result: rows }
          queueMicrotask(() => tx.oncomplete && tx.oncomplete())
          return req
        },
      })
      return tx
    },
  }
  __resetFingerprintHashStatsForTests()
  const fp = await memoryTablesFingerprint(db)
  assert.match(fp, /^items=2000:/)
  assert.ok(fingerprintHashStats().yields > 0, 'getAll 整表哈希必须分片 yield')
})

test('P2 strip 流式等值：语义对齐 stringify，大字段早退不造大字符串', () => {
  assert.equal(jsonValueEqualsText({ a: 1, b: undefined, c: [undefined, NaN, -0] },
    JSON.stringify({ a: 1, b: undefined, c: [undefined, NaN, -0] })), true)
  assert.equal(jsonValueEqualsText({ at: new Date(0) }, '{"at":"1970-01-01T00:00:00.000Z"}'), true)
  assert.equal(jsonValueEqualsText({ a: 1, b: 2 }, '{"b":2,"a":1}'), false, '键序不同即不等（同 stringify 口径）')
  assert.equal(jsonValueEqualsText('栖间', '"栖间"'), true)
  // 大字符串逃逸语义与 stringify 逐字对齐（rescan P2-8）：引号/
  // 反斜杠/控制符/孤代理/代理对都不整段 stringify 也须判等。
  for (const s of ['', 'a"b\\c', '\x00\x01\x08\x09\x0a\x0c\x0d\x1f\x7f', '栖间😀',
    '\ud800', '\udc00', 'x\ud800y', '\ud83d\ude00', 'a'.repeat(20000) + '\n' + 'b'.repeat(20000)])
    assert.equal(jsonValueEqualsText({ s }, JSON.stringify({ s })), true, JSON.stringify(s).slice(0, 40))
  assert.equal(jsonValueEqualsText({ s: '\ud800' }, '{"s":"\ud800"}'), false, '孤代理未逃逸形态不等')
  assert.equal(jsonValueEqualsText(undefined, 'undefined'), false)
  assert.throws(() => jsonValueEqualsText({ n: 1n }, '{"n":1}'), /BigInt/)
  const circular = {}; circular.self = circular
  assert.throws(() => jsonValueEqualsText(circular, '{"self":{}}'), /循环/)

  __resetIdbStateForTests()
  const bigField = { a: 'x'.repeat(4 * 1024 * 1024) }
  const equalText = JSON.stringify(bigField)
  const storageOf = text => mem({ 'ai-home.projects': text })
  assert.equal(stripMirroredHeavyFields({ projects: bigField }, storageOf(equalText)).projects, undefined,
    '与镜像逐字相等的大字段应省略')
  const diffAtEnd = equalText.slice(0, -3) + 'y"}'
  assert.equal(stripMirroredHeavyFields({ projects: bigField }, storageOf(diffAtEnd)).projects, bigField,
    '尾部不同必须保留字段供水合')
  const diffAtStart = '{"a":"y' + equalText.slice(7)
  // 确定性早退断言（rescan P2-8）：旧 50ms 墙钟断言全量并行下
  // flaky；改认实际比对扫描量——首字不同只扫首块量级，不扫 4MB。
  __resetJsonEqualsStatsForTests()
  assert.equal(stripMirroredHeavyFields({ projects: bigField }, storageOf(diffAtStart)).projects, bigField)
  assert.ok(__jsonEqualsStatsForTests().charsScanned < 32768,
    '首字不同应早退，实际扫描 ' + __jsonEqualsStatsForTests().charsScanned)
  __resetJsonEqualsStatsForTests()
  assert.equal(stripMirroredHeavyFields({ projects: bigField }, storageOf(equalText)).projects, undefined)
  assert.ok(__jsonEqualsStatsForTests().charsScanned >= 4 * 1024 * 1024,
    '逐字相等必须真扫完全文，不许抽样冒充等值')
})
