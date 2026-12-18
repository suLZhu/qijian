import assert from 'node:assert/strict'
import test from 'node:test'
import { deriveEventThreads, eventProgressContext } from '../src/memoryEvents.mjs'

const person = 'yan'
const rows = [
  { id: 'r2', person, title: '搬家进展', content: '打包完成', lifecycle: 'active',
    event: { id: 'move', title: '搬家', status: 'open', node: { at: '2026-12-18T10:00:00+08:00', text: '打包完成一半', kind: 'progress' } } },
  { id: 'r1', person, title: '搬家开始', content: '找房', lifecycle: 'active',
    event: { id: 'move', title: '搬家', status: 'open', node: { at: '2026-12-10T10:00:00+08:00', text: '开始找新房', kind: 'start' } } },
  { id: 'r3', person, title: '搬家摘要', content: '摘要挂事件', lifecycle: 'active', eventId: 'move' },
  { id: 'r4', person, title: '体检', content: '体检完成', lifecycle: 'active',
    event: { id: 'checkup', title: '体检', status: 'done', node: { at: '2026-12-15T10:00:00+08:00', text: '体检报告出来了，一切正常', kind: 'done' } } },
  { id: 'r5', person: 'other', title: '别人的事件', content: 'x', lifecycle: 'active',
    event: { id: 'x', title: '别人的事件', status: 'open', node: { at: '2026-12-18T10:00:00+08:00', text: '不该出现', kind: 'progress' } } },
]

test('事件线程派生：节点排序、最新进展、状态、摘要挂事件', () => {
  const threads = deriveEventThreads(rows, { person })
  assert.equal(threads.length, 2)
  const move = threads.find(thread => thread.id === 'move')
  assert.equal(move.status, 'open')
  assert.deepEqual(move.nodes.map(node => node.text), ['开始找新房', '打包完成一半'])
  assert.equal(move.latest.text, '打包完成一半')
  assert.ok(move.recordIds.includes('r3'))
  assert.equal(threads.find(thread => thread.id === 'checkup').status, 'done')
  assert.equal(threads[0].id, 'move') // 进行中在前
})

test('提起事件只注入最新进展，问过程才附时间线', () => {
  const brief = eventProgressContext(rows, person, '搬家怎么样了')
  assert.ok(brief.includes('最新进展'))
  assert.ok(brief.includes('打包完成一半'))
  assert.ok(!brief.includes('开始找新房'))
  const full = eventProgressContext(rows, person, '搬家从头到尾的过程说说')
  assert.ok(full.includes('时间线'))
  assert.ok(full.includes('开始找新房'))
  assert.equal(eventProgressContext(rows, person, '今天天气如何'), '')
})

test('221 整合：中期 days.events 只读合并进事件列表，不重复', async () => {
  const { mergeMidTermEvents } = await import('../src/memoryEvents.mjs')
  const threads = deriveEventThreads(rows, { person })
  const merged = mergeMidTermEvents(threads, [
    { date: '2026-12-18', events: [{ text: '打包完成一半' }, { text: '搬家买了纸箱和胶带' }] },
    { date: '2026-12-19', events: [{ text: '搬家买了纸箱和胶带' }, { text: '下周三医院复查，提前提醒带医保卡' }] },
  ])
  const move = merged.find(thread => thread.id === 'move')
  assert.deepEqual(move.nodes.map(node => node.text), ['开始找新房', '打包完成一半', '搬家买了纸箱和胶带'],
    '与已有节点同文跳过、标题命中挂入、同文跨天只一条')
  assert.equal(move.nodes.at(-1).source, 'midterm')
  const checkup = merged.find(thread => thread.title.includes('医院复查'))
  assert.ok(checkup, '无宿主的中期事件自成一条')
  assert.equal(checkup.nodes.length, 1)
  assert.equal(merged.filter(thread => thread.title.includes('纸箱')).length, 0, '不重复建条')
})
