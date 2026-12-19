// Latent·显影双助手长期记忆库：内容存用户云服务器，栖间只保存连接地址与
// 每位助手各自的 Bearer token。两位助手各有单独的私池记忆库、彼此隔离，
// 群聊没有共同的池子：服务端按 token 决定身份、只能进 token 主人自己的私池。
// 私聊可读写本人私池；群聊只读说话人自己的私池（L3 私密不进群聊）、
// 不能在群聊写入。栖间这一侧做工具白名单、按人选 token、场景 context
// 注入、群聊写拦截与 fail-closed。
export const LATENT_PEOPLE = ['assistant-yanweixi', 'assistant-yanshuo']
export const LATENT_CONNECTION_NAME = 'Latent 长期记忆'

const readTools = new Set(['latent_session_start', 'latent_search', 'latent_passive_recall'])
// 写操作默认自动执行（与 Gmail 一致）：长期记忆的沉淀/纠错/收尾不应逐次
// 弹窗打断聊天；用户可在工具权限里按工具改 ask/deny。
const writeTools = new Set(['latent_append', 'latent_supersede', 'latent_correct',
  'latent_cleanup', 'latent_unresolved', 'latent_thread_close'])
export const isLatentReadTool = name => readTools.has(String(name || ''))
export const isLatentWriteTool = name => writeTools.has(String(name || ''))
export const isLatentAllowedTool = name => isLatentReadTool(name) || isLatentWriteTool(name)

// 场景门：私聊/自主活动读写本人私池；群聊只读说话人自己的私池，
// 写工具在群聊一律不挂载、不执行（要记回私聊），免得群聊内容
// 写进任一私池、或被误当成两位共有的记忆。
export const isLatentToolAllowedInContext = (name, context) =>
  context === 'group' ? isLatentReadTool(name) : isLatentAllowedTool(name)

// 模型给的参数里凡是试图指定池子/范围/主人的，一律剥掉：进哪个私池
// 只由栖间按说话人选的 token 决定，模型不能借参数摸到另一位的私池
// 或某个共同池子。场景 context 同样由栖间覆盖注入，模型改不了。
const latentScopeKeys = ['pool', 'scope', 'visibility', 'audience', 'owner', 'ownerId',
  'assistant', 'assistantId', 'targetAssistant', 'person', 'shared', 'isShared']
export function sanitizeLatentArguments(args, context) {
  const clean = { ...(args && typeof args === 'object' && !Array.isArray(args) ? args : {}) }
  for (const key of latentScopeKeys) delete clean[key]
  clean.context = context === 'group' ? 'group' : 'private'
  return clean
}

// 服务器地址必须 HTTPS（token 在 Authorization 头里）；本地调试放行
// http://localhost / http://127.0.0.1。地址里不许带账号密码或片段。
export function normalizeLatentUrl(raw) {
  const text = String(raw || '').trim()
  if (!text) throw new Error('请填写 Latent 服务器地址')
  let url
  try { url = new URL(text) } catch { throw new Error('Latent 服务器地址无效，请填完整的 https:// 地址') }
  const localDebug = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
  if (url.protocol !== 'https:' && !localDebug)
    throw new Error('Latent 服务器地址必须使用 HTTPS（本地调试可用 http://localhost 或 http://127.0.0.1）')
  if (url.username || url.password) throw new Error('Latent 服务器地址不能带账号密码，身份用每位助手的 token')
  url.hash = ''
  return url.toString()
}

export const latentTokenFor = (connection, person) => {
  if (!LATENT_PEOPLE.includes(person)) return ''
  const token = connection?.assistantTokens?.[person]
  return typeof token === 'string' ? token.trim() : ''
}

// 目录列表/接口回包永不带 token：assistantTokens 与通用 token/headers 一并剥掉。
export function publicMcpConnection(row) {
  if (!row || typeof row !== 'object') return row
  const { token: _token, headers: _headers, assistantTokens: _assistantTokens, ...rest } = row
  return rest
}

// Latent token 不进任何备份（同模式整体/MCP 备份也一样）：备份里只留卡片
// 与绑定，恢复后 token 为空、调用 fail-closed，用户重新连接填一次即可。
// 恢复侧同样剥掉，防旧备份/手改备份把 token 带回来。
export function sanitizeLatentCatalogForBackup(value) {
  if (typeof value !== 'string') return value
  let rows
  try { rows = JSON.parse(value) } catch { return value }
  if (!Array.isArray(rows) || !rows.some(row => row?.provider === 'latent')) return value
  return JSON.stringify(rows.map(row => row?.provider === 'latent' ? publicMcpConnection(row) : row))
}


export const LATENT_USE_GUIDANCE='Latent 是按需的记忆能力，不是每条消息的必经步骤。直接接着当前对话聊；已在眼前的事实不查，提到称呼、人名、日期、语气或临时情绪本身不触发查写。仅在当前上下文确实缺少与回复有关的旧信息时检索。只记录明确要求记住的事或有长期价值的事实、偏好和约定；普通闲聊不写。本规则优先于角色设定里要求逢人名、日期或情绪就查写的旧用法。工具返回错误不代表记住了，不重发相同失败参数。'

// 随口聊天不轮轮调 Latent：只有明确需要旧记忆（问记得/以前/上次、要求记下）
// 时才挂开场召回；普通闲聊不挂 latent_session_start，模型也不必每窗先查一遍。
// 明确需要时 latent_search 仍按意图挂载（chatToolMountPlan memory 组）。
export function latentRecallWanted(text) {
  const t = String(text ?? '').normalize('NFKC')
  return /记得|记不记得|以前|上次|上回|那次|那回|之前说|昨天说|前天说|原话|长期记忆|latent|记下来|记住|别忘了|帮我记|回忆一下|想起来/u.test(t)
}

export function isPlainChatAcknowledgment(text) {
  const t=String(text??'').normalize('NFKC').trim().replace(/[。！？!?,，、～~…\s]/gu,'')
  return /^(?:哈{2,}|嘿{2,}|嘻{2,}|嗯{1,3}|哦{1,3}|好[滴的呀哒]?|是滴|是的|对[啊呀哦的]?|行[吧呀啊]?|知道了|晚安|早安|谢[谢啦了]|收到|我也觉得)$/u.test(t)
}

export function latentAppendProblem(args) {
  if(!Array.isArray(args?.facts)||!args.facts.length||args.facts.some(row=>typeof row?.fact!=='string'||!row.fact.trim()))
    return '未写入：facts 必须是非空数组，每项须用 fact 字段提供明确事实。不要把事实只填入 text。可修正后试一次，不要重复提交同一错误参数。'
  return ''
}
