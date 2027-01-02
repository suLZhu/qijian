import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkpointTaskDetails, hasChatTaskLine, isWorkflowTriggerMessage, routineTaskDetails, trialTaskDetails, workflowTriggerCaption } from '../src/taskChatLine.mjs'

test('每日定时细线条写清时间、任务名与内容', () => {
  const text = routineTaskDetails([{ time: '10:00', name: '逛论坛', instruction: '去论坛看看，发帖回帖都行' }])
  assert.match(text, /每日 10:00 定时任务「逛论坛」到点触发/)
  assert.match(text, /任务内容：去论坛看看/)
})

test('自定闹钟细线条写清醒来理由与目标', () => {
  const text = checkpointTaskDetails({ reason: '早上看天气', goal: '提醒穿衣', state: '昨晚说好' })
  assert.match(text, /自定闹钟到点触发/)
  assert.match(text, /醒来理由：早上看天气/)
  assert.match(text, /目标：提醒穿衣/)
})

test('试运行细线条标注试运行，不冒充正式到点', () => {
  assert.match(trialTaskDetails({ kind: 'routine', time: '10:00', name: '逛论坛', reason: '去看看' }), /试运行触发（不算正式到点）/)
  assert.match(trialTaskDetails({ kind: 'checkpoint', reason: '看天气' }), /自定闹钟「看天气」/)
})

test('细线条判定：定时/闹钟/试运行画，普通脉冲不画，旧工作流不重复画', () => {
  // 每日定时 own-time 回复
  assert.equal(hasChatTaskLine({ id: 'm1', taskRunId: 'own-time-a-1', contextNote: '定时任务', taskDetails: '每日 10:00…' }), true)
  // 自定闹钟经脉冲投递，带详情也要画
  assert.equal(hasChatTaskLine({ id: 'pulse-1', taskRunId: 'pulse-1', contextNote: '定时任务', taskDetails: '自定闹钟…' }), true)
  // 普通自主生活脉冲不画
  assert.equal(hasChatTaskLine({ id: 'pulse-2', taskRunId: 'pulse-2', contextNote: '自主生活' }), false)
  // 旧工作流折叠组走 workflowHandoff，不在这里重复
  assert.equal(hasChatTaskLine({ id: 'workflow-output:x', taskRunId: 'workflow:x:1', taskDetails: '指令' }), false)
  // 普通聊天不画
  assert.equal(hasChatTaskLine({ id: 'm2', role: 'assistant', content: '你好' }), false)
  assert.equal(hasChatTaskLine({ id: 'followup-a-1-reply', taskRunId: 'followup-a-1', contextNote: '自主生活', taskDetails: '追问：…' }), false, '存量追问消息不画标记细线')
})

test('接线：own-time/试运行回复真进对话并带细线条，闹钟投递带详情', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  // agent 回合默认不写对话（本地 agent 结果另行投递），定时任务显式 deliverToChat
  assert.match(app, /options\.agent && !options\.agent\.deliverToChat/)
  assert.match(app, /taskRunId:options\.agent\.id,taskDetails:options\.agent\.taskDetails/)
  // 每日定时：细线条详情 + 回复进对话 + 通知，不再靠脉冲重复投递同一句
  assert.match(app, /deliverValidatedTaskReply\(target,conversation\.id,runId,taskDetails,'工作流'/)
  // 试运行同样进对话带细线条
  assert.match(app, /trialTaskDetails\(row\)/)
  // 自定闹钟：检查点详情随脉冲消息落进对话
  assert.match(app, /checkpointTaskDetails\(dueCheckpoint\)/)
  const layout = readFileSync(new URL('../src/ChatMessageList.tsx', import.meta.url), 'utf8')
  assert.match(layout, /hasChatTaskLine\(m\)/)
  assert.match(layout, /kiteKey=\{isWorkflowTriggerMessage\(m\)/)
  assert.match(layout, /caption=\{m\.contextNote\?\.startsWith\('游戏屋 · '\)\?m\.contextNote:isWorkflowTriggerMessage\(m\) \? workflowTriggerCaption\(m.taskDetails\)/)
})

test('生活工作流触发判定：contextNote 是自主生活也认（清单 14 截图同款）', () => {
  const life = { id: 'life-wf-a-1-reply', taskRunId: 'life-wf-a-1', contextNote: '自主生活', taskDetails: '工作流「逛论坛」触发\n· 去看看' }
  assert.equal(hasChatTaskLine(life), true)
  assert.equal(isWorkflowTriggerMessage(life), true)
  // 存量消息 taskRunId 形态不同，靠 taskDetails 标记认
  assert.equal(isWorkflowTriggerMessage({ contextNote: '自主生活', taskDetails: '工作流「晨间」触发' }), true)
  assert.equal(isWorkflowTriggerMessage({ contextNote: '工作流', taskDetails: '每日 10:00…' }), true)
  assert.equal(isWorkflowTriggerMessage({ contextNote: '自主生活', taskDetails: '自定闹钟到点触发。' }), false)
  assert.equal(isWorkflowTriggerMessage({ contextNote: '定时任务', taskDetails: '自定闹钟到点触发。' }), false)
  assert.equal(isWorkflowTriggerMessage(null), false)
})

test('工作流只按明确触发元数据生成无障碍名称，历史未知名用通用提示', () => {
  assert.equal(workflowTriggerCaption('工作流「零点提醒」触发\n· 运行说明'), '工作流 · 零点提醒')
  assert.equal(workflowTriggerCaption(undefined, '工作流「去论坛」触发'), '工作流 · 去论坛')
  assert.equal(workflowTriggerCaption('运行指令：工作流「不是任务名」触发'), '工作流 · 触发')
  assert.equal(workflowTriggerCaption('旧任务指令'), '工作流 · 触发')
})
test('普通任务保留细线条，工作流风筝不改变 disclosure 行为且装饰不挡点击', () => {
  const css = readFileSync(new URL('../src/ChatTaskLine.css', import.meta.url), 'utf8')
  assert.match(css, /\.qj-chat-workflow \{[^}]*width:75%; margin-inline:auto; align-self:center;/)
  // 线是真实元素，不靠会被全局 qj-no-chevron 规则杀掉的 summary::before
  assert.match(css, /\.qj-task-line-rule \{[^}]*flex:1 1 auto;[^}]*border-top:1px solid currentColor/)
  assert.doesNotMatch(css, /> summary::before \{/)
  assert.match(css, /\.qj-chat-workflow:not\(\[open\]\) > \.qj-chat-workflow-text \{ display:none; \}/)
  assert.match(css, /\.qj-kite-thread \{[^}]*pointer-events:none/)
  assert.match(css, /\.qj-kite-tail \{[^}]*pointer-events:none/)
  assert.ok(!css.includes('night-white'))
  // 226：蜡笔/晴空/噗叽的风筝变体在各自主题包 CSS
  for (const [pack, skin] of [['night', 'night-white'], ['crayon', 'data-scrapbook'], ['radio', 'data-radio'], ['pig', 'pig-claw']])
    assert.ok(readFileSync(new URL(`../theme-packs/${pack}/theme.css`, import.meta.url), 'utf8').includes(skin), pack)
  const tsx = readFileSync(new URL('../src/ChatTaskLine.tsx', import.meta.url), 'utf8')
  assert.match(tsx, /<details className=/)
  assert.match(tsx, /<summary className="qj-no-chevron" data-no-chevron="" aria-label=\{kite&&caption\?caption\+"，"\+label:label\} title=\{kite\?undefined:caption\|\|label\}/)
  assert.match(tsx, /className="qj-task-line-rule"/)
  assert.match(tsx, /className="qj-task-line-caption">\{caption\|\|label\}/)
  // 工作流分支只显示曲线图形，题字只留普通任务分支；原生 summary 保留无障碍名称。
  assert.match(tsx, /kite\?<><span className="qj-kite-thread" aria-hidden="true"\/><img className="qj-kite-tail" src=\{kiteArt\}/)
  assert.equal(tsx.match(/className="qj-task-line-caption"/g)?.length,1)
  assert.match(css, /workflow-thread\.svg/)
  const thread = readFileSync(new URL('../src/assets/flower-notes/workflow-thread.svg', import.meta.url),'utf8')
  assert.match(thread, /C36 9 62 7 100 19/)
  assert.match(thread, /stroke-dasharray="3.5 4.5"/)
  assert.match(tsx, /workflow-kite\.svg\?no-inline/)
  assert.doesNotMatch(css, /--skin-kite-bg/)
  assert.match(css, /\.qj-chat-workflow\.qj-chat-workflow-kite > summary \{[\s\S]*?background:transparent;/)
  assert.match(css, /\.qj-kite-thread \{ flex:1 1 auto;/)
  assert.match(tsx, /kite&&<div className="qj-workflow-note-heading"/)
  assert.match(css, /\.qj-chat-workflow-kite\[open\] > \.qj-chat-workflow-text::after \{[\s\S]*?pointer-events:none;/)
  assert.match(css, /\.qj-workflow-note-sprig \{[^}]*pointer-events:none;/)
  assert.doesNotMatch(tsx, /<svg/, '禁内联 svg（Android WebView 隐形）')
})
