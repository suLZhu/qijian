import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { memoryDebugKey, normalizeMemoryDebugRecord, readMemoryDebugRecords } from '../src/memoryDebug.mjs'

test('调试记录归一化：层级/检索词/命中/选中/过滤/token/耗时', () => {
  const record = normalizeMemoryDebugRecord({
    at: '2026-12-19T00:30:00+08:00', query: '工资多少', terms: ['工资'],
    layers: [{ name: '系统', text: 'sys', tokens: 100 }, { name: '记忆召回', text: 'mem', estimatedTokens: 40 }],
    hits: [{ id: 'a', title: '工资', channel: 'facts', score: 3 }],
    selected: ['a'],
    filtered: [{ id: 'b', title: '玩笑', reason: '玩笑不进事实召回' }],
    elapsedMs: 123,
  })
  assert.equal(record.layerTokens, 140)
  assert.deepEqual(record.terms, ['工资'])
  assert.equal(record.selected[0].id, 'a')
  assert.equal(record.filtered[0].reason, '玩笑不进事实召回')
  assert.equal(record.durationMs, 123)
})

test('无记录诚实空态：缺失/损坏都返回空数组', () => {
  assert.deepEqual(readMemoryDebugRecords({ getItem: () => null }, 'yan'), [])
  assert.deepEqual(readMemoryDebugRecords({ getItem: () => '{broken' }, 'yan'), [])
  const storage = { getItem: key => key === memoryDebugKey('yan') ? JSON.stringify([{ at: 't', query: 'q' }]) : null }
  assert.equal(readMemoryDebugRecords(storage, 'yan').length, 1)
  assert.deepEqual(readMemoryDebugRecords(storage, 'other'), [])
})

test('调试/事件入口在记忆维护，无内联 svg', async () => {
  const panel = await readFile(new URL('../src/MemoryPanel.tsx', import.meta.url), 'utf8')
  assert.ok(panel.includes('MemoryEventsPanel'))
  assert.ok(panel.includes('MemoryDebugPanel'))
  assert.ok(panel.includes('事件进展'))
  assert.ok(panel.includes('记忆调试'))
  const insight = await readFile(new URL('../src/MemoryInsightPanels.tsx', import.meta.url), 'utf8')
  assert.ok(!insight.includes('<svg'))
  assert.ok(insight.includes('暂无逐轮调试记录'))
  assert.ok(insight.includes('发送原文层级'))
  assert.ok(insight.includes('被过滤'))
})
