// 设置主题块工人A P1 四条（2026-12-30）：假数据真代码。
// 1 震动死开关真接通（渠道变体口径） 2 思考耗时/自动翻译判定
// 3 世界书优先级真排序+预算保高 4 瘦包带设置小件、合并恢复不变松、
//   主题包计数/PIN 明示、假令牌真导出零命中。
import test from 'node:test'
import assert from 'node:assert/strict'
import { notificationChannelVariant } from '../src/notificationDispatch.mjs'
import { readNotificationPrefs, saveNotificationPrefs, NOTIFICATION_PREFS_KEY } from '../src/notificationPreferences.mjs'
import { createReasoningTimer, reasoningDurationLabel, needsChineseTranslation } from '../src/messagePresentation.mjs'
import { partitionWorldEntries, triggeredWorldBySlot, insertDepthWorldMessages, takeWorldEntriesWithinBudget, worldEntryPriority } from '../src/contextAssembly.mjs'
import { guardRequestBudget, takeWithinBudget } from '../src/contextBudget.mjs'
import {
  slimCategoryOfKey, mergeSettingsSmallValue, countImportedThemePacks,
  settingsRestoreNotices, SETTINGS_SMALL_DEFAULTS,
} from '../src/backupSlim.mjs'
import { DEFAULT_CHAT_DISPLAY } from '../src/chatDisplayPrefs.mjs'
import { DEFAULT_NOTIFICATION_PREFS } from '../src/notificationPreferences.mjs'
import { collectBackupLocal } from '../src/backups.mjs'
import { buildBackupPayload } from '../src/backupService.mjs'
import { splitFullPayload, mergeCategoryPayloads } from '../src/backupPlan.mjs'
import { executeBackupRestore } from '../src/backupRestore.mjs'
import { clearRestoreCommittedForTests } from '../src/restoreWriteGate.mjs'

class Storage {
  constructor(seed = {}) { this.map = new Map(Object.entries(seed)) }
  get length() { return this.map.size }
  key(i) { return [...this.map.keys()][i] ?? null }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
  clear() { this.map.clear() }
}

// ── 1 震动 ──────────────────────────────────────────────────────
test('震动/声音开关组合走不同渠道变体，关震动真不震、关声音不杀震动', () => {
  assert.equal(notificationChannelVariant({ sound: true, vibration: true }), '')
  assert.equal(notificationChannelVariant({ sound: true, vibration: false }), '.novib')
  assert.equal(notificationChannelVariant({ sound: false, vibration: true }), '.nosound')
  assert.equal(notificationChannelVariant({ sound: false, vibration: false }), '.quiet')
  assert.equal(notificationChannelVariant({}), '')
})

test('通知偏好存量值迁移不丢，保存记显式标记', () => {
  const storage = new Storage({ [NOTIFICATION_PREFS_KEY]: JSON.stringify({ vibration: false, sound: false }) })
  const prefs = readNotificationPrefs(storage)
  assert.equal(prefs.vibration, false)
  assert.equal(prefs.sound, false)
  assert.equal(prefs.enabled, true)
  saveNotificationPrefs({ vibration: true }, storage)
  const raw = JSON.parse(storage.getItem(NOTIFICATION_PREFS_KEY))
  assert.equal(raw.vibration, true)
  assert.equal(raw.sound, false, '没改的字段保留存量')
  assert.ok(raw._explicit.vibration > 0)
  assert.equal(readNotificationPrefs(storage)._explicit, undefined, '读侧不带标记')
})

// ── 2 思考耗时 / 自动翻译 ───────────────────────────────────────
test('思考计时：reasoning 段累加、正文到达停段、工具轮再起一段', () => {
  let now = 1000
  const timer = createReasoningTimer(() => now)
  timer.observe({ contentDelta: true })
  assert.equal(timer.finish(), 0, '无 reasoning 不冒充耗时')
  now = 2000; timer.observe({ reasoningDelta: true })
  now = 5000; timer.observe({ reasoningDelta: true })
  now = 6500; timer.observe({ contentDelta: true })
  assert.equal(timer.totalMs, 4500)
  now = 10000; timer.observe({ reasoningDelta: true })
  now = 11500
  assert.equal(timer.finish(), 6000)
})

test('耗时标签：真思考时长标思考，存量整轮耗时如实标耗时，关开关不显示', () => {
  assert.equal(reasoningDurationLabel({ reasoningMs: 12300, elapsedMs: 20000 }, true), '思考 12.3s')
  assert.equal(reasoningDurationLabel({ elapsedMs: 840 }, true), '耗时 840 ms')
  assert.equal(reasoningDurationLabel({ reasoningMs: 5000 }, false), '')
  assert.equal(reasoningDurationLabel({}, true), '')
  assert.equal(reasoningDurationLabel(null, true), '')
  assert.equal(reasoningDurationLabel({ reasoningMs: 'x', elapsedMs: -1 }, true), '')
})

test('自动翻译只对英文为主的思考触发判定', () => {
  assert.equal(needsChineseTranslation('The user is asking about the weather today and I should check.'), true)
  assert.equal(needsChineseTranslation('用户在问今天的天气，我应该先想想怎么回答比较好。'), false)
  assert.equal(needsChineseTranslation(''), false)
})

// ── 3 世界书优先级 ──────────────────────────────────────────────
const entry = (id, priority, extra = {}) => ({ id, title: id, content: 'x'.repeat(1500), always: true, priority, ...extra })

test('世界书注入前按优先级降序，存量字符串/脏值归一', () => {
  const { stable, triggered } = partitionWorldEntries([
    entry('low', -5), entry('high', '10'), entry('mid', 0), entry('dirty', 'abc'),
    entry('kw-low', 1, { always: false }), entry('kw-high', 99, { always: false }),
  ])
  assert.deepEqual(stable.map(e => e.id), ['high', 'dirty', 'mid', 'low'].sort((a, b) =>
    ({ high: 10, dirty: 0, mid: 0, low: -5 })[b] - ({ high: 10, dirty: 0, mid: 0, low: -5 })[a] || a.localeCompare(b)))
  assert.deepEqual(triggered.map(e => e.id), ['kw-high', 'kw-low'])
  assert.equal(worldEntryPriority({ priority: 999 }), 100)
  assert.equal(worldEntryPriority({}), 0)
})

test('预算截断先保高优先级：常驻/触发槽从排好序的表头装', () => {
  const { stable } = partitionWorldEntries([entry('low', -5), entry('high', 10), entry('mid', 0)])
  const kept = takeWithinBudget(stable.map(e => e.title + e.content), 3200, 2000)
  assert.deepEqual(kept.map(s => s.startsWith('high') ? 'high' : s.startsWith('mid') ? 'mid' : 'low'), ['high', 'mid'])
})

test('深度条目总预算按优先级装、总守卫先截低优先级深度条目', () => {
  const depth = [
    { id: 'd-low', title: '低', content: 'L'.repeat(1800), target: 'system', position: 'depth', depth: 1, priority: -50 },
    { id: 'd-high', title: '高', content: 'H'.repeat(1800), target: 'system', position: 'depth', depth: 1, priority: 99 },
    { id: 'd-mid', title: '中', content: 'M'.repeat(1800), target: 'system', position: 'depth', depth: 1, priority: 0 },
  ]
  const { triggered } = partitionWorldEntries(depth.map(e => ({ ...e, always: false })))
  const slots = triggeredWorldBySlot(triggered)
  const format = e => '【' + e.title + '】' + e.content
  const chosen = takeWorldEntriesWithinBudget(slots.depth, format, 3800, 2000)
  assert.deepEqual(chosen.map(e => e.id), ['d-high', 'd-mid'], '装不下时低优先级整条让位')

  const messages = [
    { role: 'system', content: 's'.repeat(400) },
    { role: 'user', content: 'u'.repeat(400) },
    { role: 'system', content: '弱背景'.repeat(300), priority: 5 },
    { role: 'user', content: '现在' },
  ]
  insertDepthWorldMessages(messages, slots.depth, format, { hasSystem: true })
  const guarded = guardRequestBudget(messages, 4500)
  const high = guarded.messages.find(m => String(m.content).startsWith('【高】'))
  const low = guarded.messages.find(m => String(m.content).startsWith('【低】'))
  assert.ok(high.content.length > 1500, '高优先级深度条目基本完整保留，实际 ' + high.content.length)
  assert.ok(low.content.length < high.content.length, '低优先级先被截')
  assert.ok(guarded.messages.every(m => !('priority' in m)), '预算标记不进供应商请求')
})

// ── 4 瘦包设置小件 ──────────────────────────────────────────────
test('设置小件默认值表与源头对账', () => {
  assert.deepEqual(SETTINGS_SMALL_DEFAULTS['ai-home.chatDisplay'], { ...DEFAULT_CHAT_DISPLAY })
  assert.deepEqual(SETTINGS_SMALL_DEFAULTS['qijian.notification.preferences.v1'], { ...DEFAULT_NOTIFICATION_PREFS })
})

test('设置小件进瘦包白名单（聊天类，每日/每周都带）', () => {
  for (const key of ['ai-home.chatDisplay', 'ai-home.chatInjectionByAssistant', 'qijian.notification.preferences.v1'])
    assert.equal(slimCategoryOfKey(key), 'chat', key)
  const storage = new Storage({
    'ai-home.chatDisplay': JSON.stringify({ toolsEnabled: false }),
    'qijian.notification.preferences.v1': JSON.stringify({ vibration: false }),
    'ai-home.themePacks': JSON.stringify([{ id: 'p1' }]),
    'ai-home.vendors': '[]',
  })
  const chat = collectBackupLocal(storage, 'chat')
  assert.ok(chat['ai-home.chatDisplay'], '分项聊天带工具开关')
  assert.ok(chat['qijian.notification.preferences.v1'], '分项聊天带通知开关（qijian.* 例外）')
  assert.equal(chat['ai-home.themePacks'], undefined, '主题包本体不进包')
})

test('合并恢复：本机显式设过优先，关掉的不冲回开', () => {
  const key = 'ai-home.chatDisplay'
  // 本机显式关工具（标记在），旧包开着 → 保持关
  const local = JSON.stringify({ toolsEnabled: false, fontSize: 14, _explicit: { toolsEnabled: 100, fontSize: 100 } })
  const incoming = JSON.stringify({ toolsEnabled: true, fontSize: 12, weatherCity: '广州' })
  const merged = JSON.parse(mergeSettingsSmallValue(key, local, incoming))
  assert.equal(merged.toolsEnabled, false)
  assert.equal(merged.fontSize, 14)
  assert.equal(merged.weatherCity, '广州', '本机没设过的城市用包里的')
  assert.ok(merged._explicit.toolsEnabled > 0, '显式标记恢复后不丢')
  // 存量无标记：非默认值推断为设过
  const legacyLocal = JSON.stringify({ toolsEnabled: false })
  assert.equal(JSON.parse(mergeSettingsSmallValue(key, legacyLocal, incoming)).toolsEnabled, false)
  // 换机首次：本机全默认，包里关着的恢复成关（不变松）
  const fresh = JSON.stringify({ ...DEFAULT_CHAT_DISPLAY })
  const fromOldPhone = JSON.stringify({ toolsEnabled: false, locationEnabled: true, locationLabel: '家里' })
  const restored = JSON.parse(mergeSettingsSmallValue(key, fresh, fromOldPhone))
  assert.equal(restored.toolsEnabled, false)
  assert.equal(restored.locationEnabled, true)
  assert.equal(restored.locationLabel, '家里')
  // 本机没有该键：整份用包里的
  assert.equal(JSON.parse(mergeSettingsSmallValue(key, null, incoming)).weatherCity, '广州')
  // 包形状坏：抛错，恢复写盘前中止
  assert.throws(() => mergeSettingsSmallValue(key, local, '{bad'), /设置小件/)
  // 本机原文坏：保旧不盖
  assert.equal(mergeSettingsSmallValue(key, '{bad', incoming), '{bad')
})

test('合并恢复：通知开关与按助手注入（定位/城市）', () => {
  const notif = JSON.parse(mergeSettingsSmallValue('qijian.notification.preferences.v1',
    JSON.stringify({ ...DEFAULT_NOTIFICATION_PREFS }),
    JSON.stringify({ enabled: false, vibration: false, sound: true, proactive: true, autoClear: true })))
  assert.equal(notif.enabled, false, '通知关掉换机不冲回开')
  assert.equal(notif.vibration, false)

  const injection = JSON.parse(mergeSettingsSmallValue('ai-home.chatInjectionByAssistant',
    JSON.stringify({ a1: { locationEnabled: false, weatherCity: '深圳', _explicit: { locationEnabled: 5 } } }),
    JSON.stringify({
      a1: { locationEnabled: true, locationLabel: '家里', weatherCity: '广州' },
      a2: { locationEnabled: true, locationLabel: '公司', weatherCity: '北京' },
    })))
  assert.equal(injection.a1.locationEnabled, false, '本机显式关定位优先')
  assert.equal(injection.a1.weatherCity, '深圳', '本机设过的城市优先')
  assert.equal(injection.a1.locationLabel, '家里', '没设过的字段补包里的')
  assert.equal(injection.a2.weatherCity, '北京', '包里独有助手带进来')
})

test('主题包计数只读 + 恢复明示（没跟过来几个/PIN 需重设）', () => {
  const storage = new Storage({ 'ai-home.themePacks': JSON.stringify([{ id: 'a' }, { id: 'b' }, { id: 'c' }]) })
  assert.equal(countImportedThemePacks(storage), 3)
  assert.equal(countImportedThemePacks(new Storage()), 0)
  assert.equal(countImportedThemePacks(new Storage({ 'ai-home.themePacks': '{bad' })), 0)
  const notices = settingsRestoreNotices({ themePackCount: 3, appLockPinSet: true },
    { localThemePackCount: 1, localHasPin: false })
  assert.equal(notices.length, 2)
  assert.match(notices[0], /没跟过来 2 个/)
  assert.match(notices[1], /PIN/)
  assert.deepEqual(settingsRestoreNotices({ themePackCount: 2, appLockPinSet: true },
    { localThemePackCount: 2, localHasPin: true }), [], '都在就不打扰')
  assert.deepEqual(settingsRestoreNotices(undefined, {}), [], '旧包无 meta 不猜')
})

const SECRET = 'sk-fake-settings-p1-token-0123456789'
function seedPhone() {
  return new Storage({
    'ai-home.local.state': JSON.stringify({
      assistants: [{ id: 'a1', name: '小晏' }],
      conversations: { a1: [{ id: 'c1', title: '日常', messages: [{ id: 'm1', role: 'user', content: '你好' }] }] },
      messages: { a1: [{ id: 'm1', role: 'user', content: '你好' }] },
    }),
    'ai-home.conversations': JSON.stringify({ a1: [{ id: 'c1', title: '日常', messages: [{ id: 'm1', role: 'user', content: '你好' }] }] }),
    'ai-home.memoryCore.a1': JSON.stringify({ records: [{ id: 'r1', text: '记得' }] }),
    'ai-home.chatDisplay': JSON.stringify({ toolsEnabled: false, fontSize: 15, _explicit: { toolsEnabled: 1 } }),
    'ai-home.chatInjectionByAssistant': JSON.stringify({ a1: { locationEnabled: true, locationLabel: '家里', weatherCity: '广州' } }),
    'qijian.notification.preferences.v1': JSON.stringify({ enabled: false, vibration: false }),
    'ai-home.themePacks': JSON.stringify([{ id: 'pack-1', name: '自制包', css: 'body{}' }, { id: 'pack-2' }]),
    'ai-home.vendors': JSON.stringify([{ id: 'v1', apiKey: SECRET }]),
    'ai-home.local.keys': JSON.stringify({ a1: SECRET }),
  })
}
const exportOptions = storage => ({
  storage, localMode: true,
  collectMemorySnapshot: async () => ({ memories: [], emotions: [], dreams: [] }),
  collectIndexed: async () => ({}),
})

test('真导出：设置小件随包、主题包本体与假令牌零命中、meta 只记计数', async () => {
  const payload = await buildBackupPayload('full', ['a1'], exportOptions(seedPhone()))
  const text = JSON.stringify(payload)
  assert.ok(!text.includes(SECRET), '假令牌零命中')
  assert.ok(!text.includes('pack-1') && !text.includes('自制包'), '主题包本体不进包')
  assert.equal(JSON.parse(payload.data.local['ai-home.chatDisplay']).toolsEnabled, false)
  assert.equal(JSON.parse(payload.data.local['qijian.notification.preferences.v1']).vibration, false)
  assert.equal(payload.data.settingsMeta.themePackCount, 2)
  assert.equal(payload.data.settingsMeta.appLockPinSet, false)
  // 束拆分/拼回 meta 不丢
  const merged = mergeCategoryPayloads(Object.values(splitFullPayload(payload)))
  assert.equal(merged.data.settingsMeta.themePackCount, 2)
  assert.ok(merged.data.local['ai-home.chatDisplay'])
})

test('换机合并恢复：关掉的开关不冲回开，城市/定位跟过来', async () => {
  const payload = await buildBackupPayload('full', ['a1'], exportOptions(seedPhone()))
  const fresh = new Storage({
    'ai-home.chatDisplay': JSON.stringify({ ...DEFAULT_CHAT_DISPLAY }),
    'qijian.notification.preferences.v1': JSON.stringify({ ...DEFAULT_NOTIFICATION_PREFS }),
  })
  await executeBackupRestore({
    storage: fresh, local: payload.data.local, slim: true,
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  assert.equal(JSON.parse(fresh.getItem('ai-home.chatDisplay')).toolsEnabled, false)
  assert.equal(JSON.parse(fresh.getItem('qijian.notification.preferences.v1')).enabled, false)
  assert.equal(JSON.parse(fresh.getItem('ai-home.chatInjectionByAssistant')).a1.weatherCity, '广州')
})

test('合并恢复不冲本机显式设置；旧瘦包 replace 不删设置小件', async () => {
  const payload = await buildBackupPayload('full', ['a1'], exportOptions(seedPhone()))
  const local = new Storage({
    'ai-home.chatDisplay': JSON.stringify({ toolsEnabled: true, fontSize: 12, _explicit: { toolsEnabled: 999 } }),
    'ai-home.conversations': '{}',
  })
  await executeBackupRestore({
    storage: local, local: payload.data.local, slim: true,
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  const display = JSON.parse(local.getItem('ai-home.chatDisplay'))
  assert.equal(display.toolsEnabled, true, '本机后来显式打开的不被旧包关回去')
  assert.equal(display.fontSize, 15, '没显式设过的字号用包里的')

  // 旧瘦包（没带设置小件）replace：本机设置保住，不变默认
  const oldSlimLocal = {
    'ai-home.conversations': JSON.stringify({ a1: [{ id: 'c1', messages: [] }] }),
    'ai-home.memoryCore.a1': JSON.stringify({ records: [] }),
  }
  await executeBackupRestore({
    storage: local, local: oldSlimLocal, mode: 'replace', restoreScope: 'full', slim: true,
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  assert.equal(JSON.parse(local.getItem('ai-home.chatDisplay')).toolsEnabled, true)
})
