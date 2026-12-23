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
  assert.match(app, /if\(!checked\.ok\)withdrawTaskReply/)
  assert.match(app, /finishLifeWorkflow\(target,wf\.id,\{summary:[^}]*failed:true,claimToken\}\)/)
  assert.match(app, /failRoutines\(target,routines\.map/)
})

test('2 整理轮 stillCurrent=memoryRunGuard，夜梦/整理 generate 带超时', () => {
  assert.match(app, /stillCurrent:memoryRunGuard\(target,undefined,!manual\)/)
  assert.equal((app.match(/generate:\(messages\)=>withBackgroundTimeout\(async\(signal\)=>/g) || []).length, 2,
    '夜梦与整理两处 generate 都包 withBackgroundTimeout 并透传 signal')
})

test('3 私聊 deferred 记账：collect 各路、成功 commit sentText、失败 discard', () => {
  assert.match(app, /createDeferredInjectionAccounting\(\{storage:localStorage,person:target,/)
  for (const surface of ['midterm', 'life', 'event', 'profile', 'memory', 'history', 'ledger'])
    assert.match(app, new RegExp("accountInjection\\([^\\n]*'" + surface + "'"), surface + ' 路 collect')
  assert.match(app, /injectionAccounting\.commit\(\{success:true,sentText:injectionSentText/)
  assert.match(app, /injectionAccounting\.discard\(\)/, 'finally 失败丢弃')
  assert.ok(!app.includes('recordInjectionCooldown(localStorage'), '组装期不再直接记账')
  // DB lastRecalledAt 后移到 commit 内
  const commitAt = app.indexOf('const commitInjectionAccounting')
  const dbAt = app.indexOf("apiFetch('/api/memory/recall'", commitAt)
  assert.ok(commitAt > 0 && dbAt > commitAt && dbAt - commitAt < 1600, 'DB 记账在 commit 闭包内')
  // 重新生成剔除原轮 ids（ref 存取）
  assert.match(app, /cooldownMapExcluding\(rawCooldownMap,lastInjectionIdsRef\.current\.get/)
  assert.match(app, /lastInjectionIdsRef\.current\.set\(JSON\.stringify\(\[target,sendConversationId,assistantMessageId\]\),sentIds\)/)
})

test('4 原话账本：shouldInject 触发 + missingDates/query/cooldown/visible/detail 去重 + 调试层', () => {
  assert.match(app, /shouldInjectOriginalLedger\(\{query:text,state:organizeState,now:historyClock\}\)/)
  assert.match(app, /const originalLedger=ledgerWanted&&historyIndex\?buildRecentOriginalLedger/)
  assert.match(app, /missingDates:organizeState\?\.missingDates/)
  assert.match(app, /query:text,cooldownMap:injectionCooldownMap/)
  assert.match(app, /visibleIds:new Set\(visibleHistory/)
  assert.match(app, /detailIds:new Set\(\[\.\.\.detailHits/)
  assert.match(app, /\{name:'原话账本',text:originalLedger\.context/)
  assert.match(app, /channel:'original-ledger'/)
})

test('5 historyPreflight 带 cooldownMap（私聊+群聊兜底路）', () => {
  assert.match(app, /historyPreflight\(historyIndex,text,recallSafeHistory\.slice\(-6\),\{now:historyClock,timeZone:injection\.timeZone,excludeIds:visibleIds,cooldownMap:injectionCooldownMap\}\)/)
  assert.match(app, /historyPreflight\(index,currentUser\.text,[^\n]*cooldownMap:circleCooldownMap\}\)/)
})

test('6 群聊按发言者分账 + deferred 记账 + DB 后移', () => {
  assert.match(app, /groupTurnCooldownMap\(readInjectionCooldown\(localStorage\),target\)/)
  assert.ok(!app.includes('groupCooldownMap('), '不再用全员冷却图')
  assert.ok(!app.includes('circleMembers.flatMap(m=>scopedCooldownIds'), '不再写全员账')
  assert.match(app, /circleAccounting\?\.commit\(\{success:true,sentText:circleSentText\}\)/)
  assert.match(app, /circleAccounting\?\.discard\(\)/)
  for (const surface of ['history', 'life', 'memory', 'midterm'])
    assert.match(app, new RegExp("circleAccount\\([^\\n]*'" + surface + "'"), '群聊 ' + surface + ' 路 collect')
})
