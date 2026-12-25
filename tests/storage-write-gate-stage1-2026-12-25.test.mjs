// 地基阶段1中央写闸模拟实验：合成数据自验，不依赖模拟器/真机。
// 覆盖：三窗口统一拒绝、损坏保护收口、bypass 理由白名单、
// 存量形态（损坏原文/默认空壳/真实新内容）、大库量级写路径、
// 全仓裸写零残留守卫（旧手动接线删除后不许回潮）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { centralSet, centralRemove, tryCentralSet, centralWriteError, centralAssertNoLeftover } from '../src/centralWriteGate.mjs'
import {
  acquireRestoreWriteGate, beginRestoreJournal, clearRestoreJournal,
  markRestoreCommittedAwaitingReload, clearRestoreCommittedForTests,
  RESTORE_JOURNAL_KEY,
} from '../src/restoreWriteGate.mjs'

function memStorage(seed = {}) {
  const map = new Map(Object.entries(seed))
  return {
    map,
    get length() { return map.size },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: k => { map.delete(k) },
  }
}

test('普通写入直通，删除直通', () => {
  const s = memStorage()
  centralSet(s, 'ai-home.themePrefs', '{"theme":"huajian"}')
  assert.equal(s.getItem('ai-home.themePrefs'), '{"theme":"huajian"}')
  centralRemove(s, 'ai-home.themePrefs')
  assert.equal(s.getItem('ai-home.themePrefs'), null)
})

test('三窗口统一拒绝：恢复中/提交待刷新/残留journal，旧值不被覆盖', () => {
  const s = memStorage({ 'ai-home.themePrefs': '{"theme":"huajian"}' })
  const release = acquireRestoreWriteGate('备份恢复')
  assert.throws(() => centralSet(s, 'ai-home.themePrefs', '{"theme":"yebai"}'),
    e => e.code === 'RESTORE_WRITE_GATE')
  assert.throws(() => centralRemove(s, 'ai-home.themePrefs'),
    e => e.code === 'RESTORE_WRITE_GATE')
  release()
  markRestoreCommittedAwaitingReload()
  assert.throws(() => centralSet(s, 'ai-home.themePrefs', '{"theme":"yebai"}'),
    e => e.code === 'RESTORE_COMMITTED_AWAITING_RELOAD')
  clearRestoreCommittedForTests()
  s.setItem(RESTORE_JOURNAL_KEY, JSON.stringify({ id: 'leftover-1', at: 1, mode: 'merge', scope: 'full' }))
  assert.throws(() => centralSet(s, 'ai-home.themePrefs', '{"theme":"yebai"}'),
    e => e.code === 'RESTORE_JOURNAL_LEFTOVER')
  assert.equal(s.getItem('ai-home.themePrefs'), '{"theme":"huajian"}')
})

test('bypass白名单：restore/journal/safety/diagnostic/rollback放行，其余拒绝', () => {
  const s = memStorage()
  const release = acquireRestoreWriteGate('备份恢复')
  for (const bypass of ['restore', 'journal', 'safety', 'diagnostic', 'rollback'])
    centralSet(s, 'k.' + bypass, 'v', { bypass })
  assert.throws(() => centralSet(s, 'k.x', 'v', { bypass: 'whatever' }), /bypass 理由不合法/)
  assert.throws(() => centralSet(s, 'k.x', 'v', { bypass: true }), /bypass 理由不合法/)
  release()
})

test('损坏保护收口：原文保留后放行；保留失败+空壳拒绝；真实内容放行并明示', () => {
  const corrupt = '{"theme":'
  const s = memStorage({ 'ai-home.themePrefs': corrupt })
  centralSet(s, 'ai-home.themePrefs', '{"theme":"yebai"}')
  assert.equal(s.getItem('ai-home.themePrefs.corrupt-backup'), corrupt)
  assert.equal(s.getItem('ai-home.themePrefs'), '{"theme":"yebai"}')

  // 配额满模拟：.corrupt-backup 写不进
  const full = memStorage({ 'ai-home.assistants': '[{"id":' })
  const rawSet = full.setItem
  full.setItem = (k, v) => { if (k.endsWith('.corrupt-backup')) throw new Error('QuotaExceededError'); rawSet(k, v) }
  // 默认空壳（默认两人）拒绝覆盖唯一原文
  assert.throws(() => centralSet(full, 'ai-home.assistants',
    JSON.stringify([{ id: 'assistant-yanweixi', name: '晏未晞' }, { id: 'assistant-yanshuo', name: '言朔' }])),
    e => e.code === 'CORRUPT_OVERWRITE_BLOCKED')
  assert.equal(full.getItem('ai-home.assistants'), '[{"id":')
  // 真实新内容不锁死，放行且 onNotice 明示原文未能保留
  let notice = ''
  centralSet(full, 'ai-home.assistants',
    JSON.stringify([{ id: 'assistant-yanweixi', name: '小晏改过名' }]),
    { onNotice: m => { notice = m } })
  assert.match(notice, /无法保留/)
})

test('tryCentralSet不假成功', () => {
  const s = memStorage()
  const release = acquireRestoreWriteGate('备份恢复')
  let seen = null
  assert.equal(tryCentralSet(s, 'k', 'v', { onError: e => { seen = e } }), false)
  assert.equal(seen.code, 'RESTORE_WRITE_GATE')
  assert.equal(s.getItem('k'), null)
  release()
})

test('大库量级：3051记忆键批量写+恢复闸中途拒绝不拼代', () => {
  const s = memStorage()
  for (let i = 0; i < 3051; i++)
    centralSet(s, 'ai-home.memory.' + i, JSON.stringify({ id: i, text: '记忆'.repeat(20) }))
  assert.equal(s.length, 3051)
  const release = acquireRestoreWriteGate('备份恢复')
  assert.throws(() => centralSet(s, 'ai-home.memory.0', '{"id":0,"text":"恢复前状态"}'),
    e => e.code === 'RESTORE_WRITE_GATE')
  release()
  assert.match(s.getItem('ai-home.memory.0'), /记忆/)
})

test('journal自身走bypass口：begin/clear在闸内可用', () => {
  const s = memStorage()
  const id = beginRestoreJournal(s, { mode: 'merge', scope: 'full' })
  assert.ok(s.getItem(RESTORE_JOURNAL_KEY))
  assert.equal(clearRestoreJournal(s, id, { completed: true }), true)
  assert.equal(s.getItem(RESTORE_JOURNAL_KEY), null)
})

// 裸写守卫：src 全仓 localStorage.setItem/removeItem/clear 只许出现
// 在中央闸本体与明确豁免文件（恢复自身/journal/安全模式/损坏抄存/
// 诊断），其余一律走中央闸。旧手动接线删完后不许回潮。
const BARE_WRITE_EXEMPT = new Set([
  'src/centralWriteGate.mjs',
  'src/restoreWriteGate.mjs',
  'src/backupRestore.mjs',
  'src/corruptBackup.mjs',
  'src/safeMode.mjs',
])
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(mjs|ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}
test('全仓裸写零残留：localStorage直写只剩中央闸与豁免口', () => {
  const offenders = []
  for (const file of walk('src')) {
    const rel = file.replace(/\\/g, '/')
    if (BARE_WRITE_EXEMPT.has(rel)) continue
    const text = readFileSync(file, 'utf8')
    text.split('\n').forEach((line, i) => {
      if (/localStorage\.(setItem|removeItem|clear)\s*\(/.test(line))
        offenders.push(rel + ':' + (i + 1) + ' ' + line.trim().slice(0, 100))
    })
  }
  assert.deepEqual(offenders, [], '裸写未收口:\n' + offenders.join('\n'))
})

test('validate/guardValue：严形状与显式删除样本走中央守卫', () => {
  const full = memStorage({ 'ai-home.themePacks': '[{"id":' })
  const rawSet = full.setItem
  full.setItem = (k, v) => { if (k.endsWith('.corrupt-backup')) throw new Error('QuotaExceededError'); rawSet(k, v) }
  // 空数组写回 + 损坏原文无法保留 -> 拦（默认空壳口径）
  assert.throws(() => centralSet(full, 'ai-home.themePacks', '[]', { validate: Array.isArray }),
    e => e.code === 'CORRUPT_OVERWRITE_BLOCKED')
  // 显式删除样本 -> 放行（主题包删包腾空间不锁死）
  centralSet(full, 'ai-home.themePacks', '[]',
    { validate: Array.isArray, guardValue: [{ id: '__explicit-delete__' }] })
  assert.equal(full.getItem('ai-home.themePacks'), '[]')
})

test('null storage 与查询口：无存储不抛，centralWriteError/Assert同口径', () => {
  assert.equal(centralSet(null, 'k', 'v'), false)
  assert.equal(centralRemove(undefined, 'k'), false)
  assert.equal(centralWriteError(null), null) // 闸未激活时无错；激活时见下
  const s = memStorage()
  assert.equal(centralWriteError(s), null)
  const release = acquireRestoreWriteGate('备份恢复')
  assert.equal(centralWriteError(s).code, 'RESTORE_WRITE_GATE')
  assert.equal(centralWriteError(null).code, 'RESTORE_WRITE_GATE')
  release()
  s.setItem(RESTORE_JOURNAL_KEY, JSON.stringify({ id: 'x', at: 1, mode: 'merge', scope: 'full' }))
  assert.throws(() => centralAssertNoLeftover(s, '相册写入'),
    e => e.code === 'RESTORE_JOURNAL_LEFTOVER')
  centralAssertNoLeftover(s, '恢复自身写入', { restoreBypass: true })
})

test('全仓手动接线零残留：三窗口/损坏守卫只在中央闸与豁免域', () => {
  const exempt = new Set([...BARE_WRITE_EXEMPT,
    'src/idbStateStore.mjs', 'src/largeChatStore.mjs', 'src/backupService.mjs'])
  const offenders = []
  for (const file of walk('src')) {
    const rel = file.replace(/\\/g, '/')
    if (exempt.has(rel)) continue
    const text = readFileSync(file, 'utf8')
    text.split('\n').forEach((line, i) => {
      if (/ordinaryRestoreWriteError|assertNoLeftoverRestoreJournal|guardCorruptOverwrite/.test(line))
        offenders.push(rel + ':' + (i + 1) + ' ' + line.trim().slice(0, 100))
      if (/\b(storage|store)\??\.(setItem|removeItem)\s*\(/.test(line))
        offenders.push(rel + ':' + (i + 1) + ' 裸storage写 ' + line.trim().slice(0, 100))
    })
  }
  assert.deepEqual(offenders, [], '手动接线/裸写未收口:\n' + offenders.join('\n'))
})
