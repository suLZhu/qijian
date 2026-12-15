// Latent·显影双助手长期记忆库：内容存用户云服务器，栖间只保存连接地址与
// 每位助手各自的 Bearer token。服务端按 token 决定身份与三池可见范围
// （shared 相通池 + 各自私池，L3 不跨助手/不进群聊）；栖间这一侧只做
// 工具白名单、按人选 token、场景 context 注入与 fail-closed。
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
