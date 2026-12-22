// 合并队列复扫残留 R4/R5/R6 回归（2026-12-22）：
// R4 账本/泛问分段代表按长度打分，短实质句输长闲聊首轮漏；
// R5 中期证据分词非重叠二字切分，常见问法判 ambient 被 2 小时挡；
// R6 时间锁组合问法锁错范围（今天想起上周/三月工资/今天和昨天）。
// 另含 R1 连带：App 镜像防抖待写在水合时取消，空读值不盖合并结果。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  createHistoryIndex, historyPreflight, buildRecentOriginalLedger,
  segmentedSample, parseRecallTimeRange, parseNaturalTimeRange,
} from '../src/historyIndex.mjs'
import { buildMidTermSelection, writeMidTermState } from '../src/midTermMemory.mjs'

const now = new Date(2026, 11, 22, 10, 0).getTime() // 本地 2026-12-22 上午
const iso = ms => new Date(ms).toISOString()
const dayMs = (y, m, d, h = 0) => new Date(y, m - 1, d, h).getTime()
const memStorage = () => {
  const data = new Map()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }
}

const LONG_CHAT = [
  '哈哈这个我懂的呀，有时候就是这样，越想越觉得好笑，你先别急，慢慢来就好啦，今天天气也不错，适合出去走走散散心，回来再说别的也不迟的嘛',
  '嗯嗯我听着呢，你慢慢说不着急的，反正今天也没什么别的事情，就陪你聊聊天好了，刚才说的那个也挺有意思的，我都记在心里啦，你放心就好',
  '是呀是呀，我也觉得这样挺好的，你开心我就开心了，等会儿要是饿了记得吃点东西，别光顾着聊天忘了吃饭，身体还是最重要的，知道吗你',
]

test('R4 短实质句首轮进账本/泛问样本，不输同段长闲聊', () => {
  // 昨天 60 条真实量级：护照短句在上午第 4 条，其余长闲聊+应付话。
  const messages = []
  for (let i = 0; i < 60; i++) {
    let content, role
    if (i === 3) { content = '护照在抽屉里'; role = 'user' }
    else if (i % 2 === 0) { content = LONG_CHAT[i % 3] + '这一轮是第' + i + '轮哦'; role = 'assistant' }
    else { content = ['嗯嗯好的', '哈哈', '对呀对呀', '行吧', '没事的'][i % 5]; role = 'user' }
    messages.push({ id: 'y' + i, role, content, at: iso(dayMs(2026, 12, 21, 7) + i * 12 * 60000) })
  }
  const idx = createHistoryIndex()
  idx.sync([{ id: 'c1', title: '私聊', messages }])
  const led = buildRecentOriginalLedger(idx, { now, budget: 2400, query: '耳机找到了吗' })
  assert.ok(led.context.includes('护照在抽屉里'), '账本首轮含护照短句，实际 ' + led.hits.map(h => h.id))
  const pre = historyPreflight(idx, '昨天我们聊了什么', [], { now })
  assert.ok(pre.context.includes('护照在抽屉里'), '泛问昨天样本含护照短句，实际 ' + pre.hits.map(h => h.id))
  assert.ok(pre.diagnostic.chars <= 2400, '泛问样本不超预算')
})

test('R4 分段取样：短事实与同段长篇都留位，应付话不占座', () => {
  const rows = []
  for (let i = 0; i < 24; i++) {
    let row
    if (i === 2) row = { id: 'fact', role: 'user', content: '护照在抽屉里' }
    else if (i === 3) row = { id: 'vent', role: 'user', content: '今天上班被领导说了半天，心里堵得慌，本来项目就赶，还临时加了个需求，我越想越委屈，晚上回来连饭都不想吃，就想躺着刷会儿手机，什么都不想管了' }
    else if (i % 2) row = { id: 'a' + i, role: 'assistant', content: LONG_CHAT[i % 3] + '第' + i + '轮' }
    else row = { id: 'u' + i, role: 'user', content: '嗯嗯' }
    rows.push({ ...row, sessionId: 's', at: iso(dayMs(2026, 12, 20, 8) + i * 30 * 60000) })
  }
  const sample = segmentedSample(rows, 6)
  assert.ok(sample.some(r => r.id === 'fact'), '短事实进样本，实际 ' + sample.map(r => r.id))
  assert.ok(sample.every(r => r.content !== '嗯嗯'), '应付话不占代表座')
})

test('R5 中期证据滑窗分词：错位问法不再判 ambient 硬挡', () => {
  const storage = memStorage()
  writeMidTermState('a', { days: {
    '2026-12-21': { date: '2026-12-21', detail: '他说耳机丢在沙发缝里了，找了半天没找到。', highlights: ['耳机丢在沙发缝里'], events: [] },
    '2026-12-22': { date: '2026-12-22', detail: '今天聊了天气。', highlights: [], events: [] },
    '2026-12-17': { date: '2026-12-17', detail: '', highlights: [], events: [{ text: '蓝牙耳机落在出租车上', sourceRefs: [] }] },
  } }, storage)
  const cooled = { 'midterm:a:2026-12-21': now - 10 * 60000, 'midterm:a:2026-12-17': now - 10 * 60000 }
  for (const q of ['问一下耳机找到了吗', '我想问耳机', '耳机找到了吗', '那副耳机呢']) {
    const sel = buildMidTermSelection('a', { now, storage, query: q, cooldownMap: cooled })
    assert.ok(sel.context.includes('沙发缝'), q + ' 昨天 detail 应注入，实际 ids ' + sel.ids)
    assert.ok(sel.context.includes('出租车'), q + ' 七天索引应注入')
  }
  // 无话题 ambient 仍吃满窗口，不因滑窗误放行。
  const ambient = buildMidTermSelection('a', { now, storage, query: '随便聊聊天气吧', cooldownMap: cooled })
  assert.ok(!ambient.context.includes('沙发缝'), '无证据 ambient 仍被挡')
  // 紧邻连问（<5 分钟）证据问句仍吃短冷却（既定设计，不重复塞）。
  const tight = buildMidTermSelection('a', { now, storage, query: '问一下耳机找到了吗',
    cooldownMap: { 'midterm:a:2026-12-21': now - 60000 } })
  assert.ok(!tight.context.includes('沙发缝'), '紧邻连问仍挡')
})

test('R6 时间锁组合问法按提及判定取并集', () => {
  const range = q => parseRecallTimeRange(q, now)
  // 今天只是想起的时点，锁上周不锁今天。
  assert.deepEqual(range('我今天想起上周的耳机，找到了吗'),
    { from: dayMs(2026, 12, 14), to: dayMs(2026, 12, 21) })
  assert.deepEqual(range('今天想起昨天的耳机'),
    { from: dayMs(2026, 12, 21), to: dayMs(2026, 12, 22) })
  // 月份是事件期：三月工资不锁今年三月，问那时聊过什么才锁。
  assert.equal(range('三月工资发了吗'), null)
  assert.equal(range('今年三月工资发了吗'), null)
  assert.equal(range('去年三月工资发了吗'), null)
  assert.equal(range('明年三月工资'), null)
  assert.deepEqual(range('三月我们聊了什么'),
    { from: dayMs(2026, 3, 1), to: dayMs(2026, 4, 1) })
  assert.deepEqual(range('去年三月我们聊了什么'),
    { from: dayMs(2025, 3, 1), to: dayMs(2025, 4, 1) })
  // 多提及并集，不只锁一个把另一天挡掉。
  assert.deepEqual(range('今天和昨天都聊了耳机'),
    { from: dayMs(2026, 12, 21), to: dayMs(2026, 12, 23) })
  assert.deepEqual(range('昨天和今天都聊了什么'),
    { from: dayMs(2026, 12, 21), to: dayMs(2026, 12, 23) })
  assert.deepEqual(range('前天和昨天都说了什么'),
    { from: dayMs(2026, 12, 20), to: dayMs(2026, 12, 22) })
  assert.deepEqual(range('三月和四月我们聊了什么'),
    { from: dayMs(2026, 3, 1), to: dayMs(2026, 5, 1) })
  // P1-12 既有口径不回退。
  assert.equal(range('我今天很难过，耳机找到了吗'), null)
  assert.equal(range('本月工资发了吗'), null)
  assert.equal(range('这周的安排是什么'), null)
  assert.equal(range('早上好，耳机找到了吗'), null)
  assert.deepEqual(range('昨天耳机找到了吗'),
    { from: dayMs(2026, 12, 21), to: dayMs(2026, 12, 22) })
  assert.deepEqual(range('今天我们聊了什么'),
    { from: dayMs(2026, 12, 22), to: dayMs(2026, 12, 23) })
  assert.deepEqual(range('早上我说的地址在哪'),
    { from: dayMs(2026, 12, 22, 5), to: dayMs(2026, 12, 22, 12) })
  assert.ok(range('最近聊了什么'), '泛问最近锁')
  // 上周早上是上周的早上，不串成今天早上。
  assert.deepEqual(range('上周早上我说的地址'),
    { from: dayMs(2026, 12, 14), to: dayMs(2026, 12, 21) })
})

test('R6 工具参数解析：去年/明年月份年份不再算错', () => {
  assert.deepEqual(parseNaturalTimeRange('去年三月', now),
    { from: dayMs(2025, 3, 1), to: dayMs(2025, 4, 1) })
  assert.deepEqual(parseNaturalTimeRange('明年三月', now),
    { from: dayMs(2027, 3, 1), to: dayMs(2027, 4, 1) })
  assert.deepEqual(parseNaturalTimeRange('2025年3月', now),
    { from: dayMs(2025, 3, 1), to: dayMs(2025, 4, 1) })
  assert.ok(parseNaturalTimeRange('今天', now), '工具参数解析不变')
})

test('R1 连带 App 镜像防抖：水合取消待写，空读值不盖合并结果', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /const hadPending = mirrorPendingRef\.current\.delete\(key\)/)
  assert.match(app, /if \(!hadPending\) mirrorSkipNextRef\.current\.add\(key\)/)
  // 待写表只声明一次（提前到水合处之前）。
  assert.equal(app.match(/const mirrorPendingRef = useRef/g)?.length, 1)
})
