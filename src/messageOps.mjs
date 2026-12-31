// 消息操作辅助（纯函数，便于单测）：
// - resolveRegenerateContext：定位「重新生成」的目标 AI 回复与触发它的用户消息
// - alignMessageIds：给缺 id 的历史消息补 id，并把视图侧 id 与持久化侧对齐
//   （编辑 / 删除 / 重新生成都按 id 定位；同一份消息在 messages 视图与
//    conversations 持久化里必须拿到同一个 id，修改才能同时写进两边）。

// 重新生成入口挂在每条普通助手回复上，不只会话最末一条：
// 后面已有新用户消息、正在生成下一轮、或工作流尾巴时，旧回复
// 菜单里也该有入口（生成中由 UI 禁用）。工作流/主动消息是独立
// 记录（taskRunId），自己不可重跑；用户消息和无触发原话的助手
// 消息也不出入口。重生原位替换并保留分支版本，后续消息不动。
function regenerateContextAt(list, idx) {
  if (!Array.isArray(list) || idx < 0 || idx >= list.length) return null
  const target = list[idx]
  if (!target?.id || target.role !== 'assistant' || target.taskRunId) return null
  let i = idx - 1
  while (i >= 0 && list[i] && list[i].role !== 'user') i--
  if (i < 0 || !list[i] || typeof list[i].content !== 'string') return null
  // 连续发送整批：回复接住的是紧挨着的一串用户气泡，重生要把
  // 整批文字与附件（早期音频/文件/图片）都带回本轮，不能只取
  // 末条。batchStartIndex 是整批起点，历史截到批前不重复。
  let batchStart = i
  while (batchStart > 0 && list[batchStart - 1]?.role === 'user'
    && typeof list[batchStart - 1].content === 'string') batchStart--
  return {
    userIndex: i, assistantIndex: idx, userMessage: list[i], original: target,
    batchStartIndex: batchStart, batchMessages: list.slice(batchStart, i + 1),
  }
}

// 本轮原话锚点（审计高风险1）：只能引用真实落盘的用户气泡 id。
// 记忆文本与某条气泡原文有实质重合时锚到那条（真证据）；认不出
// 具体哪条时锚到整批末条——它定位的是这一轮原话在会话里的位置，
// 相邻气泡同属本轮。没有真实气泡返回 ''，调用方如实无锚点，
// 绝不另造未落盘的合成 id 冒充来源。
export function pickTurnAnchorId(rows, memoryText = '') {
  const real = (Array.isArray(rows) ? rows : []).filter(row => row && row.id)
  if (!real.length) return ''
  if (real.length === 1) return real[0].id
  const needle = String(memoryText || '').replace(/\s+/g, '')
  if (needle.length >= 4) {
    let best = null
    for (const row of real) {
      const text = String(row.text ?? row.content ?? '').replace(/\s+/g, '')
      if (text.length < 4) continue
      // 原文整段被记忆引用，或记忆整段出自原文：最长者为真证据。
      const score = needle.includes(text) ? text.length
        : text.includes(needle) ? needle.length : 0
      if (score && (!best || score > best.score)) best = { id: row.id, score }
    }
    if (best) return best.id
  }
  return real[real.length - 1].id
}

export function regeneratableMessageIds(list) {
  if (!Array.isArray(list)) return []
  const ids = []
  for (let i = 0; i < list.length; i++) {
    const ctx = regenerateContextAt(list, i)
    if (ctx) ids.push(ctx.original.id)
  }
  return ids
}

export function resolveRegenerateContext(list, assistantId) {
  if (!Array.isArray(list) || !assistantId) return null
  const idx = list.findIndex(m => m?.id === assistantId)
  return idx >= 0 ? regenerateContextAt(list, idx) : null
}


// 给缺 id 的消息补稳定 id；无缺失时返回原数组引用（effect 依赖它才能收敛、不循环）。
function patchIds(list) {
  const arr = Array.isArray(list) ? list : []
  // 先只读扫描：没有缺 id 时直接返回原数组，不为全部历史分配新数组。
  let missing = false
  for (const m of arr) if (m && !m.id) { missing = true; break }
  if (!missing) return { list: arr, changed: false }
  let changed = false
  const out = arr.map(m => {
    if (m && !m.id) {
      changed = true
      return { ...m, id: crypto.randomUUID() }
    }
    return m
  })
  return changed ? { list: out, changed: true } : { list: arr, changed: false }
}

function sameContent(a, b) {
  return a.length === b.length && a.every((m, i) => m && b[i] && m.role === b[i].role && m.content === b[i].content)
}

// viewList = 当前视图（messages 状态）里这条会话的消息；convList = conversations 持久化侧。
// 返回 { view, conv, changed }：
// - 持久化侧是 id 的权威：内容逐条一致时，视图直接采用持久化侧的 id；
// - 内容不一致（两份数据漂移）时各自独立补齐，绝不覆盖任何一侧的内容；
// - 两边都无缺失且已对齐时返回原引用，changed=false。
export function alignMessageIds(viewList, convList) {
  const conv = patchIds(convList)
  let view = Array.isArray(viewList) ? viewList : null
  let viewChanged = false
  if (view) {
    if (view === conv.list) {
      // 视图与持久化是同一份数组（点进会话时就是这样），无需逐条比对。
    } else if (sameContent(view, conv.list)) {
      let diff = false
      for (let i = 0; i < view.length; i++) {
        if (!view[i] || view[i].id !== conv.list[i].id) { diff = true; break }
      }
      if (diff) {
        view = view.map((m, i) => ({ ...m, id: conv.list[i].id }))
        viewChanged = true
      }
    } else {
      const patched = patchIds(view)
      view = patched.list
      viewChanged = patched.changed
    }
  }
  return { view, conv: conv.list, changed: conv.changed || viewChanged }
}
