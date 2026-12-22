import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import {
  idbDelete, idbGet, idbSet, idbStateWarmed, readHeavyLocal, warmupIdbState,
  writeHeavyLocal, __resetIdbStateForTests,
} from '../src/idbStateStore.mjs'
import { applyMiniPhoneOperation, ensureAppItems, MINI_PHONE_KEY, normalizeMiniPhone } from '../src/miniPhone.mjs'

// P0-3 合成实验：冷启动预热未完打开小手机不得覆盖房间；
// P0-2 无头像锁定页 PIN 入口必须可达（Java 源码断言，真机未验）。

const people = [{ id: 'yan' }, { id: 'shuo' }]
function memStorage() {
  const m = new Map()
  return {
    get length() { return m.size },
    key: i => [...m.keys()][i] ?? null,
    getItem: k => m.get(String(k)) ?? null,
    setItem: (k, v) => { m.set(String(k), String(v)) },
    removeItem: k => { m.delete(String(k)) },
  }
}
function realRoomRaw() {
  let state = normalizeMiniPhone(null, people)
  state = applyMiniPhoneOperation(state, 'yan',
    { operation: 'set_wallpaper', themeBgColor: '#223044', wallpaperText: '夜航' },
    { widgets: [{ id: 'gomoku', title: '五子棋' }] }).state
  state = applyMiniPhoneOperation(state, 'yan',
    { operation: 'add_note', title: '便签', text: '今天也要好好吃饭' },
    { widgets: [{ id: 'gomoku', title: '五子棋' }] }).state
  state.spaces.space_2.hasUnreadUpdate = true
  return JSON.stringify(state)
}

test('P0-3 冷打开小手机：空读迁移写回被冷写闸跳过，真房间不覆盖；预热后正常读写', async () => {
  const realRaw = realRoomRaw()
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await idbSet('local:' + MINI_PHONE_KEY, realRaw)
  __resetIdbStateForTests() // 模拟冷启动：缓存空、未预热，IDB 里有真房间
  globalThis.localStorage = memStorage()
  assert.equal(idbStateWarmed(), false)

  // 复刻旧事故序列：挂载即读（空）→ normalize 空房间 → appsMigrated
  // 迁移必触发写回。旧代码这一步把空房间整包盖掉真房间。
  assert.equal(readHeavyLocal(MINI_PHONE_KEY), null)
  const coldState = normalizeMiniPhone(null, people)
  let changed = false
  for (const { id } of people) {
    changed = ensureAppItems(coldState, id, [{ id: 'gomoku', title: '五子棋' }]) || changed
  }
  assert.equal(changed, true)
  const where = await writeHeavyLocal(MINI_PHONE_KEY, JSON.stringify(coldState))
  assert.equal(where, 'skipped-unwarmed')
  // 真房间原样保留，且真值已装进缓存供后续同步读。
  assert.equal(await idbGet('local:' + MINI_PHONE_KEY), realRaw)
  assert.equal(readHeavyLocal(MINI_PHONE_KEY), realRaw)

  // 预热完成后读到真房间（壁纸/便签/未读都在），迁移不再误触发覆盖。
  const status = await warmupIdbState()
  assert.equal(status.ok, true)
  assert.equal(idbStateWarmed(), true)
  const warmed = normalizeMiniPhone(readHeavyLocal(MINI_PHONE_KEY), people)
  assert.equal(warmed.spaces.space_1.wallpaper.text, '夜航')
  assert.ok(warmed.spaces.space_1.items.some(i => i.type === 'note'))
  assert.equal(warmed.spaces.space_2.hasUnreadUpdate, true)

  // 预热后正常保存照常落盘。
  warmed.activeSpaceId = 'space_1'
  assert.equal(await writeHeavyLocal(MINI_PHONE_KEY, JSON.stringify(warmed)), 'indexed')
  assert.equal(JSON.parse((await idbGet('local:' + MINI_PHONE_KEY)).text).activeSpaceId, 'space_1')
})

test('P0-3 桌面布局冷写同样受闸：小值不走 localStorage+删 IDB 路径', async () => {
  const key = 'ai-home.phoneLayout.yan'
  const realLayout = JSON.stringify([{ id: 'keep-me' }])
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await idbSet('local:' + key, realLayout)
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  assert.equal(idbStateWarmed(), false)
  // 冷读默认布局后改写的小值：旧路径会写 localStorage 并删 IDB 真布局。
  assert.equal(await writeHeavyLocal(key, '[]'), 'skipped-unwarmed')
  assert.equal(localStorage.getItem(key), null)
  assert.equal(await idbGet('local:' + key), realLayout)
  assert.equal(readHeavyLocal(key), realLayout)
  // 预热后小值恢复旧语义（localStorage 同步写）。
  await warmupIdbState()
  assert.equal(idbStateWarmed(), true)
  assert.equal(await writeHeavyLocal(key, '[]'), 'local')
  assert.equal(localStorage.getItem(key), '[]')
})

test('P0-3 冷写首次创建不误拦：IDB 里真没有时照常落盘', async () => {
  const key = 'ai-home.phoneLayout.shuo'
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  await idbDelete('local:' + key)
  __resetIdbStateForTests()
  globalThis.localStorage = memStorage()
  assert.equal(idbStateWarmed(), false)
  const value = JSON.stringify([{ id: 'first' }])
  assert.equal(await writeHeavyLocal(key, value), 'indexed')
  assert.equal((await idbGet('local:' + key)).text, value)
  assert.equal(readHeavyLocal(key), value)
  await warmupIdbState()
  assert.equal(readHeavyLocal(key), value)
})

test('P0-3 接线：PhoneDesktop 未预热只读/工具报错，main 无条件预热', () => {
  const desktop = readFileSync(new URL('../src/PhoneDesktop.tsx', import.meta.url), 'utf8')
  // readMiniPhoneState / saveMiniPhoneState / mountPhoneWidget /
  // runMiniPhoneDesktopTool 四处都有预热门。
  assert.ok((desktop.match(/idbStateWarmed\(\)/g) || []).length >= 4)
  assert.match(desktop, /小手机数据正在加载/)
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(main, /if \(isLocalMode\(\)\) void warmupIdbState/)
})

test('P0-2 锁定页：无头像占位保留长按，pinHint 点击/长按也可唤出 PIN', () => {
  const java = readFileSync(new URL(
    '../android/app/src/main/java/com/sulzhu/aihome/AppLockActivity.java', import.meta.url), 'utf8')
  // 头像永不 GONE：解码失败走占位头像且保持 VISIBLE。
  assert.doesNotMatch(java, /avatarView\.setVisibility\(android\.view\.View\.GONE\)/)
  assert.match(java, /placeholderAvatar\(name\)/)
  assert.match(java, /avatarView\.setVisibility\(android\.view\.View\.VISIBLE\)/)
  // 三条唤出路径共用 revealPin：头像长按、hint 点击、hint 长按。
  assert.match(java, /avatarView\.setOnLongClickListener\(v -> \{ revealPin\(\); return true; \}\)/)
  assert.match(java, /pinHint\.setOnClickListener\(v -> revealPin\(\)\)/)
  assert.match(java, /pinHint\.setOnLongClickListener\(v -> \{ revealPin\(\); return true; \}\)/)
  assert.match(java, /pinBox\.setVisibility\(android\.view\.View\.VISIBLE\)/)
})
