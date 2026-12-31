// 定时任务进聊天窗口的细线条记录（原工作流通知的形态，工作流退役后
// 由每日定时 / 自定闹钟 / 试运行继承）：回复上方一条细线，点开看
// 这次触发的是什么任务；工具过程在同一条回复的工具轨迹里展开。
const clean = (value, max = 600) => String(value || '').trim().slice(0, max)

// 每日定时（own-time）触发说明：几点、叫什么、要做什么。
export function routineTaskDetails(routines = []) {
  const rows = (Array.isArray(routines) ? routines : []).filter(Boolean)
  if (!rows.length) return '每日定时任务到点触发。'
  return rows.map(r =>
    '每日 ' + clean(r.time, 8) + ' 定时任务「' + (clean(r.name, 80) || '自由活动') + '」到点触发。' +
    (clean(r.instruction) ? '\n任务内容：' + clean(r.instruction) : '')
  ).join('\n')
}

// 自定闹钟（set_alarm 检查点）触发说明：为什么醒、目标是什么。
export function checkpointTaskDetails(checkpoint) {
  if (!checkpoint) return '自定闹钟到点触发。'
  const parts = ['自定闹钟到点触发。']
  if (clean(checkpoint.reason, 200)) parts.push('醒来理由：' + clean(checkpoint.reason, 200))
  if (clean(checkpoint.goal, 200)) parts.push('目标：' + clean(checkpoint.goal, 200))
  if (clean(checkpoint.state, 200)) parts.push('当时状态：' + clean(checkpoint.state, 200))
  return parts.join('\n')
}

// 试运行触发说明：明确标注试运行，不冒充正式到点。
export function trialTaskDetails(row) {
  const what = row?.kind === 'routine'
    ? '每日 ' + clean(row.time, 8) + ' 定时任务「' + (clean(row.name, 80) || '自由活动') + '」' +
      (clean(row.reason) ? '\n任务内容：' + clean(row.reason) : '')
    : '自定闹钟「' + (clean(row?.reason || row?.goal, 200) || '自定闹钟') + '」'
  return '试运行触发（不算正式到点）。\n' + what
}

// 这条消息上方要不要画细线：
// - 旧工作流折叠组由 workflowHandoff 单独处理，这里不重复；
// - 带 taskDetails 的任务消息（定时/闹钟/试运行）一律画，点开看触发了什么；
// - 普通自主生活脉冲消息（pulse- / 自主生活且无详情）不画，保持聊天干净；
// - 其他带 taskRunId 的任务结果（如听觉事件）沿用旧行为画。
// 是不是工作流触发（画「工作流 · 触发」线）：生活工作流的 contextNote 是
// 「自主生活」不是「工作流」，只认 contextNote 会漏掉它（清单 14 真机截图
// 正是这条：文字块「自主生活 / 工作流…触发」而无线）。认 taskRunId 前缀
// 与 taskDetails 的「工作流「名」触发」标记，存量消息同样生效。
export function isWorkflowTriggerMessage(message) {
  if (!message) return false
  if (message.contextNote === '工作流') return true
  if (String(message.taskRunId || '').startsWith('life-wf-')) return true
  return /^工作流「[^」]*」触发/.test(clean(message.taskDetails))
}

// 只从任务触发元数据首行取得名字；不解析普通回复正文/运行指令，
// 没有明确名字的存量工作流继续显示通用提示，不凭空猜任务名。
export function workflowTriggerCaption(...details) {
  for (const detail of details) {
    const name = clean(detail).match(/^工作流「([^」\r\n]{1,80})」触发/u)?.[1]?.trim()
    if (name) return '工作流 · ' + name
  }
  return '工作流 · 触发'
}

export function hasChatTaskLine(message) {
  // 追问是普通聊天消息，不画标记细线（存量 followup- 消息一并清掉线）。
  if (String(message?.id || '').startsWith('followup-') || String(message?.taskRunId || '').startsWith('followup-')) return false
  if (!message?.taskRunId || message.id?.startsWith('workflow-output:')) return false
  if (clean(message.taskDetails)) return true
  const autonomousNote = message.taskRunId.startsWith('pulse-') || message.contextNote === '自主生活'
  return !autonomousNote
}
