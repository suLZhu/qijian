// 存量分支版本迁移（240）：重生成/编辑一律直接覆盖原回复，不再
// 保留 ‹1/2› 分支切换。旧数据带 versions/versionIndex 时取当前版
// （顶层字段恒为当前版；顶层正文缺失时从当前版快照补回，不丢
// 正文/附件），版本字段删净。无版本原样返回同一引用，不触发
// 无谓重渲染与落盘。新写入路径不再产生 versions。

const VERSION_FIELDS = ['content', 'text', 'reasoning', 'reasoningMs', 'usage',
  'turnTokens', 'reportedTurnTokens', 'attachments', 'incomplete',
  'tagletChoices', 'at', 'historyVisionNotice', 'nonFactual', 'toolRunId',
  'quote', 'stickerId', 'imageId']

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)

export function collapseMessageVersions(message) {
  if (!object(message)) return message
  if (!('versions' in message) && !('versionIndex' in message)) return message
  const list = Array.isArray(message.versions) ? message.versions.filter(object) : []
  const rawIndex = Number.isInteger(message.versionIndex) ? message.versionIndex : list.length - 1
  const current = list.length
    ? list[Math.min(Math.max(rawIndex, 0), list.length - 1)] : null
  const out = { ...message }
  delete out.versions
  delete out.versionIndex
  if (current) {
    for (const field of VERSION_FIELDS) {
      const top = out[field]
      const empty = top === undefined || top === null || top === '' ||
        (Array.isArray(top) && !top.length)
      if (empty && current[field] !== undefined) out[field] = current[field]
    }
  }
  return out
}

// 整份会话存量迁移：只换真带版本字段的消息，其余原引用。
// 返回换掉的条数，调用方据此决定是否失效缓存/重新落盘。
// 已扫过的消息数组不重复扫：保存路径每轮都过这里，大库不能
// 每次整库遍历。新写入不产生版本字段，同数组追加普通消息安全。
const collapsedArrays = new WeakSet()

export function collapseConversationVersions(conversations) {
  if (!object(conversations)) return 0
  let collapsed = 0
  for (const list of Object.values(conversations)) {
    if (!Array.isArray(list)) continue
    for (const conversation of list) {
      const messages = conversation?.messages
      if (!Array.isArray(messages) || collapsedArrays.has(messages)) continue
      for (let i = 0; i < messages.length; i++) {
        const next = collapseMessageVersions(messages[i])
        if (next !== messages[i]) { messages[i] = next; collapsed++ }
      }
      collapsedArrays.add(messages)
    }
  }
  return collapsed
}

export function collapseRowVersions(rows) {
  if (!Array.isArray(rows) || collapsedArrays.has(rows)) return 0
  let collapsed = 0
  for (let i = 0; i < rows.length; i++) {
    const next = collapseMessageVersions(rows[i])
    if (next !== rows[i]) { rows[i] = next; collapsed++ }
  }
  collapsedArrays.add(rows)
  return collapsed
}
