// 审计高风险5：公共小手机双写丢失。UI（actor=user）、双助手工具、
// 到期结算共用同一串行「读最新→变更→持久化」路径；save 带延迟
// 模拟真落盘耗时，并发提交双方都成功且都不丢。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  normalizeHomeLifeState, runHomeSettlement, runHomeTool,
} from '../src/homeLife.mjs'

const assistants = [
  { id: 'assistant-yan', name: '晏未晞' },
  { id: 'assistant-shuo', name: '言朔' },
]
const YAN = 'assistant-yan', SHUO = 'assistant-shuo', USER = 'user'
const T0 = new Date('2026-12-31T20:00:00+08:00')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function harness() {
  let raw = null
  // 落盘有真实耗时：队列外读旧状态整份覆盖必然丢一份。
  const save = async text => { await delay(15); raw = text; return 'written' }
  const load = () => raw
  const run = (actorId, name, args, now = T0) =>
    runHomeTool(name, args, { actorId, assistants, userName: '顾惟', load, save, now })
  const settle = (now = T0) => runHomeSettlement({ load, save, now })
  const state = () => normalizeHomeLifeState(raw).state
  return { run, settle, state }
}

test('审计5探针：用户 UI 贴便签与助手工具并发，两张都在', async () => {
  const h = harness()
  const [ui, tool] = await Promise.all([
    h.run(USER, 'fridge_notes', { operation: 'post', text: '用户同时贴的一张' }),
    h.run(YAN, 'fridge_notes', { operation: 'post', text: '助手贴的一张' }),
  ])
  assert.equal(ui.ok, true)
  assert.equal(tool.ok, true)
  assert.deepEqual(h.state().notes.map(n => n.text).sort(),
    ['助手贴的一张', '用户同时贴的一张'])
})

test('审计5：双助手并发贴便签/寄信/做物品互不覆盖，演员权限不变', async () => {
  const h = harness()
  await Promise.all([
    h.run(YAN, 'fridge_notes', { operation: 'post', text: '晏未晞的便签' }),
    h.run(SHUO, 'fridge_notes', { operation: 'post', text: '言朔的便签' }),
    h.run(YAN, 'post_office', { operation: 'compose', kind: 'letter', to: 'user', title: '晏未晞的信', body: '正文一' }),
    h.run(SHUO, 'post_office', { operation: 'compose', kind: 'letter', to: 'user', title: '言朔的信', body: '正文二' }),
    h.run(YAN, 'collection_cabinet', { operation: 'create', name: '晏未晞的贝壳' }),
    h.run(SHUO, 'collection_cabinet', { operation: 'create', name: '言朔的邮票' }),
  ])
  const state = h.state()
  assert.equal(state.notes.length, 2)
  assert.equal(state.letters.length, 2)
  assert.equal(state.items.length, 2)
  // 草稿隔离仍按 actor：言朔看不到晏未晞的未寄出信
  const shuoList = await h.run(SHUO, 'post_office', { operation: 'list' })
  assert.deepEqual(shuoList.letters.map(l => l.title), ['言朔的信'])
})

test('审计5：到期结算与并发贴便签/做物品同队列，结算与变更都保留', async () => {
  const h = harness()
  const draft = await h.run(YAN, 'post_office', {
    operation: 'compose', kind: 'future', to: 'user', title: '到期的信', body: '写定的话',
  })
  await h.run(YAN, 'post_office',
    { operation: 'seal', id: draft.letter.id, deliverAt: '2026-12-31T21:00:00+08:00' })
  const later = new Date('2026-12-31T22:00:00+08:00')
  const [settled] = await Promise.all([
    h.settle(later),
    h.run(USER, 'fridge_notes', { operation: 'post', text: '结算同时贴的' }, later),
    h.run(SHUO, 'collection_cabinet', { operation: 'create', name: '结算同时做的' }, later),
  ])
  assert.equal(settled.settled, true)
  const state = h.state()
  assert.equal(state.letters[0].status, 'delivered', '结算落盘')
  assert.deepEqual(state.notes.map(n => n.text), ['结算同时贴的'], '并发便签不丢')
  assert.deepEqual(state.items.map(i => i.name), ['结算同时做的'], '并发物品不丢')
  // 幂等：再结算无变化不写
  const again = await h.settle(later)
  assert.equal(again.settled, false)
})

test('审计5：UI 不再拿渲染快照直写，结算不整份写回显示副本', () => {
  const ui = readFileSync('src/HomeLife.tsx', 'utf8')
  assert.match(ui, /runHomeTool\(name,args/)
  assert.match(ui, /runHomeSettlement\(\{load:homeLoad,save:homeSave\}\)/)
  assert.doesNotMatch(ui, /JSON\.stringify\(loaded\.state\)|JSON\.stringify\(next\.state\)|JSON\.stringify\(state\)/)
  assert.doesNotMatch(ui, /applyHomeOperation/)
})
