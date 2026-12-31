// 合并队列 App.tsx 接线守卫：辅助函数已在各 .mjs 落地并有单测，
// 这里只钉 App 侧真接上了（校验前移/记账后移/分账/账本触发），
// 防以后改回去变成「函数在、接线不在」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

test('1 工作流/own-time/试运行校验前移：生成不上屏，validate 后投递 cleaned', () => {
  assert.ok(!app.includes('deliverToChat:true'), '三处生成回合都不再 deliverToChat 先上屏')
  assert.match(app, /deliverValidatedBackgroundText\(rawAnswer/)
  assert.equal((app.match(/await deliverValidatedTaskReply\(/g) || []).length, 3, '工作流/own-time/试运行三处都走校验投递')
  // 投递形态保留：细线条 + 同 runId 工具轨迹
  assert.match(app, /toolRunId:runId,toolTraceAlways:true,taskRunId:runId,taskDetails,contextNote/)
  // 失败撤回/不投递，退避走原 catch（finishLifeWorkflow failed / failRoutines）
  assert.match(app, /if\(!checked\.ok\)\{withdrawTaskReply\(target,conversationId,runId\);discardStagedAttachments\(attachments\)\}/, '校验不过撤回残留并清理暂存附件')
  assert.match(app, /finishLifeWorkflow\(target,wf\.id,\{summary:[^}]*failed:true,toolCalls,claimToken\}\)/)
  assert.match(app, /failRoutines\(target,routines\.map/)
})

test('2 记忆只 core：私聊/群聊浮现、身份卡退役、夜梦排程、启动迁移接线', () => {
  assert.match(app, /surfaceRecords\(coreState/)
  assert.doesNotMatch(app, /identityCorrection\.circle/)
  assert.doesNotMatch(app, /applyIdentityCorrection\(/)
  assert.match(app, /readDreamSchedule\(target\)/)
  assert.match(app, /migrateLegacyMemoryOnce\(assistants/)
  assert.doesNotMatch(app, /memoryRunGuard|createDeferredInjectionAccounting|shouldInjectOriginalLedger|injectionCooldownMap|circleCooldownMap/)
})
