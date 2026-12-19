import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkpointTaskDetails, hasChatTaskLine, routineTaskDetails, trialTaskDetails } from '../src/taskChatLine.mjs'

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
  assert.match(app, /deliverToChat:true,taskDetails:routineTaskDetails\(routines\),contextNote:'工作流'/)
  // 试运行同样进对话带细线条
  assert.match(app, /deliverToChat:true,taskDetails:trialTaskDetails\(row\),contextNote:'工作流'/)
  // 自定闹钟：检查点详情随脉冲消息落进对话
  assert.match(app, /checkpointTaskDetails\(dueCheckpoint\)/)
  const layout = readFileSync(new URL('../src/ChatMessageList.tsx', import.meta.url), 'utf8')
  assert.match(layout, /hasChatTaskLine\(m\)/)
  assert.match(layout, /ChatTaskLine label=\{m\.contextNote === '定时任务' \? '定时任务记录' : '任务详情'\} kiteKey=\{m\.contextNote === '工作流'/)
})

test('普通任务保留细线条，工作流风筝不改变 disclosure 行为且装饰不挡点击', () => {
  const css = readFileSync(new URL('../src/ChatTaskLine.css', import.meta.url), 'utf8')
  assert.match(css, /\.qj-chat-workflow \{[^}]*width:75%; margin-inline:auto; align-self:center;/)
  assert.match(css, /> summary::before \{ content:""; flex:1; border-top:1px solid/)
  assert.match(css, /\.qj-kite-thread,\.qj-kite-tail[^}]*pointer-events:none/)
  for (const skin of ['data-scrapbook', 'data-radio', 'night-white', 'pig-claw']) assert.ok(css.includes(skin))
  const tsx = readFileSync(new URL('../src/ChatTaskLine.tsx', import.meta.url), 'utf8')
  assert.match(tsx, /<details className=/)
  assert.match(tsx, /<summary className="qj-no-chevron" data-no-chevron="" aria-label=\{label\} title=\{label\}/)
  assert.match(tsx, /<svg[^>]+aria-hidden="true" focusable="false"/)
})
