import test from 'node:test'
import assert from 'node:assert/strict'
import { POLICY_MODES, POLICY_LABELS, policyLabel, POLICY_HELP, toolPurpose } from '../src/toolPolicyLabels.mjs'

test('权限只有自动执行/禁止执行（假 ask 模式已删），显示中文', () => {
  assert.deepEqual(POLICY_MODES, ['auto', 'deny'])
  assert.equal(POLICY_LABELS.auto, '自动执行')
  assert.equal(POLICY_LABELS.deny, '禁止执行')
  assert.equal(policyLabel('auto'), '自动执行')
  assert.equal(policyLabel('deny'), '禁止执行')
})

test('未知 mode 不编造中文，原样回显', () => {
  assert.equal(policyLabel('custom'), 'custom')
  assert.equal(policyLabel(''), '')
})

test('顶部说明全中文，不再出现开发者术语', () => {
  assert.match(POLICY_HELP, /自动执行/)
  assert.doesNotMatch(POLICY_HELP, /执行前询问/)
  assert.match(POLICY_HELP, /禁止执行/)
  assert.ok(!/\bauto\b|\bask\b|\bdeny\b/.test(POLICY_HELP))
})

test('工具 ID 保留，中文用途只作辅助；未登记工具不编造', () => {
  assert.equal(toolPurpose('memory_search'), '搜索长期记忆')
  assert.equal(toolPurpose('memory_append'), '记忆 · 写回')
  assert.equal(toolPurpose('worldbook_list'), '世界书 · 列表')
  assert.equal(toolPurpose('worldbook_search'), '', '幻影标签已删')
  assert.equal(toolPurpose('ledger_add'), '共享记账 · 记一笔')
  assert.equal(toolPurpose('life_workflow_create'), '自主生活 · 新建工作流')
  assert.equal(toolPurpose('workflow_create'), '', '旧工作流工具已整删')
  assert.equal(toolPurpose('set_alarm'), '自主生活 · 定一次醒来')
  assert.equal(toolPurpose('plan_note'), '自主生活 · 计划便签')
  assert.equal(toolPurpose('send_group_message'), '自主生活 · 发群聊消息')
  assert.equal(toolPurpose('mcp_x_unknown'), '')
  assert.equal(toolPurpose(''), '')
  assert.equal(toolPurpose(null), '')
})
