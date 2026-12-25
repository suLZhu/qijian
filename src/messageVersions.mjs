// 分支版本（聊天块第三批）：编辑/重生成不开新气泡、不覆盖旧版，
// 同一 messageId 下保留全部版本，‹1/2› 切换。顶层字段恒为当前版
// （上下文/搜索/记忆/锚点只读顶层 = 只用当前版），versions 存每版
// 快照，versionIndex 指当前版。旧数据无 versions = 单版，兼容读；
// 首次开新版时把旧顶层收成第 1 版。锚点 conversationId+messageId
// 不随版本变，引用/收藏跳回原气泡不受切换影响。

const VERSION_FIELDS = ['content', 'text', 'reasoning', 'usage', 'turnTokens',
  'reportedTurnTokens', 'attachments', 'incomplete', 'tagletChoices', 'at',
  'historyVisionNotice', 'nonFactual', 'toolRunId', 'quote']

const object = x => !!x && typeof x === 'object' && !Array.isArray(x)

export function snapshotVersion(message) {
  const out = {}
  for (const field of VERSION_FIELDS)
    if (message?.[field] !== undefined) out[field] = message[field]
  return out
}

export function messageVersionList(message) {
  if (Array.isArray(message?.versions) && message.versions.length &&
      message.versions.every(object))
    return message.versions
  return [snapshotVersion(message || {})]
}

export function messageVersionIndex(message) {
  const list = messageVersionList(message)
  const index = Number.isInteger(message?.versionIndex) ? message.versionIndex : list.length - 1
  return Math.min(Math.max(index, 0), list.length - 1)
}

export function messageVersionCount(message) {
  // 与 messageVersionList 同口径：versions 形状坏（混入非对象）时
  // 按单版算，不出现「显示 1/2 却切不过去」。
  return messageVersionList(message).length
}

// 开新版：旧版原样保留在 versions 里，新版成为当前版（顶层同步）。
// patch 只给变化字段，其余版本字段从当前版继承（如编辑只改正文，
// 附件/引用不丢）；显式 undefined 表示该字段在新版不存在。
export function withNewMessageVersion(message, patch) {
  const list = messageVersionList(message)
  const current = list[messageVersionIndex(message)]
  const next = { ...current }
  for (const [key, value] of Object.entries(patch || {})) {
    if (!VERSION_FIELDS.includes(key)) continue
    if (value === undefined) delete next[key]
    else next[key] = value
  }
  const versions = [...list, next]
  return applyVersion(message, versions, versions.length - 1)
}

// 流式重生成占位：先把旧版收进 versions（顶层随后被流式草稿覆盖，
// 失败恢复时按 versionIndex 回到旧版），不新增版本。
export function ensureMessageVersions(message) {
  if (Array.isArray(message?.versions) && message.versions.length)
    return message
  return { ...message, versions: [snapshotVersion(message)], versionIndex: 0 }
}

// 重生成成功提交：当前顶层（流式结果+用量）收成新版。
export function commitMessageVersion(message, patch) {
  const ensured = ensureMessageVersions(message)
  const versions = [...ensured.versions, snapshotVersion({ ...ensured, ...(patch || {}) })]
  return applyVersion(ensured, versions, versions.length - 1)
}

export function switchMessageVersion(message, index) {
  const list = messageVersionList(message)
  const target = Math.min(Math.max(Math.trunc(index) || 0, 0), list.length - 1)
  if (target === messageVersionIndex(message) && Array.isArray(message?.versions))
    return message
  return applyVersion(message, list, target)
}

function applyVersion(message, versions, index) {
  const out = { ...message, versions, versionIndex: index }
  for (const field of VERSION_FIELDS) {
    if (versions[index][field] === undefined) delete out[field]
    else out[field] = versions[index][field]
  }
  return out
}
