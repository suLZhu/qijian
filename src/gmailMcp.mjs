// Gmail's Google credentials and HTTPS transport belong to Android, not the MCP catalog.
// 栖间不支持 MCP form elicitation，故走官方回退端点 v1self，写操作改由栖间
// 自己的工具权限把关（写操作默认自动，可在工具权限里改 ask/deny）。
export const GMAIL_MCP_URL = 'https://gmailmcp.googleapis.com/mcp/v1self'
const bare = name => String(name || '').replace(/^gmail[._]/, '')
const readTools = new Set(['search_threads', 'get_thread', 'get_message',
  'list_drafts', 'get_draft', 'list_labels', 'list_filters'])
// 用户明确全开：草稿、发送、回复、转发、标签、归档（label）、垃圾邮件、
// 回收站、过滤器全部开放，写操作默认自动执行（用户明确要求，可改 ask/deny）。
const writeTools = new Set(['create_draft', 'update_draft', 'send_message', 'reply', 'forward',
  'create_label', 'update_label', 'label_message', 'label_thread', 'unlabel_message', 'unlabel_thread',
  'update_message_labels', 'apply_sensitive_message_label', 'apply_sensitive_thread_label',
  'mark_message_spam', 'mark_thread_spam', 'unmark_message_spam', 'unmark_thread_spam',
  'trash_message', 'trash_thread', 'untrash_message', 'untrash_thread', 'create_filter'])
export const GMAIL_TOOL_NAMES = Object.freeze([...readTools, ...writeTools])
export const isGmailReadTool = name => readTools.has(bare(name))
export const isGmailWriteTool = name => writeTools.has(bare(name))
export const isGmailAllowedTool = name => readTools.has(bare(name)) || writeTools.has(bare(name))

const bridge = () => globalThis.AiHomeGmail
const parse = (value) => { try { return JSON.parse(value) || {} } catch { return {} } }
export const gmailAvailable = () => typeof bridge()?.begin === 'function' && typeof bridge()?.request === 'function' && typeof bridge()?.take === 'function'
export const gmailLinked = () => bridge()?.connected?.() === true
export const gmailStatus = () => parse(bridge()?.status?.())
export function startGmailAuth(clientId, clientSecret) {
  if (!gmailAvailable()) throw new Error('请使用支持 Gmail MCP 的 Android 版栖间')
  const id = String(clientId || '').trim()
  if (!id) throw new Error('请先填 Google OAuth Client ID')
  const error = bridge().begin(id, String(clientSecret || '').trim())
  if (error) throw new Error(error)
}
export const cancelGmailAuth = () => bridge()?.cancel?.()
export const acknowledgeGmailAuth = () => bridge()?.acknowledge?.()
export const disconnectGmail = () => bridge()?.disconnect?.()
export function createGmailMcpClient() {
  let id = 0
  return { client: { async rpc(method, params, signal) {
    signal?.throwIfAborted()
    if (method !== 'tools/list' && !(method === 'tools/call' && isGmailAllowedTool(params?.name))) throw new Error('Gmail 该工具未开放')
    if (!gmailAvailable()) throw new Error('请在 Android 栖间连接 Gmail')
    const requestId = ++id
    const native = bridge()
    const ticket = native.request(JSON.stringify({jsonrpc:'2.0',id:requestId,method,params}))
    if (!ticket) throw new Error('Gmail 请求过多或内容过长，请稍后重试')
    let raw
    try {
      const deadline = Date.now()+90000
      while (!(raw=native.take(ticket))) {
        if (signal?.aborted) throw new Error('已停止：Gmail 调用已取消等待；请求此前已发出，外部服务可能已执行，不可撤回，请到对应服务确认')
        if (Date.now()>deadline) throw new Error('Gmail 请求超时，请重试')
        await new Promise(resolve=>setTimeout(resolve,120))
      }
    } finally { native.forget?.(ticket) }
    const response = parse(raw)
    if (response.bridgeError) throw new Error(response.bridgeError)
    if (response.id !== requestId) throw new Error('Gmail MCP 响应无效')
    if (response.error) throw new Error(response.error.message || 'Gmail MCP 请求失败')
    if (!Object.hasOwn(response,'result')) throw new Error('Gmail MCP 响应无效')
    return response.result
  }, async close() {} } }
}
