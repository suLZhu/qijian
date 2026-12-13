// Notion's service credentials and HTTPS transport belong to Android, not the MCP catalog.
export const NOTION_MCP_URL = 'https://mcp.notion.com/mcp'
const readTools = new Set(['notion-search', 'notion-fetch'])
export const isNotionReadTool = name => readTools.has(name)

const bridge = () => globalThis.AiHomeNotion
const parse = (value) => { try { return JSON.parse(value) || {} } catch { return {} } }
export const notionAvailable = () => typeof bridge()?.begin === 'function' && typeof bridge()?.request === 'function' && typeof bridge()?.take === 'function'
export const notionLinked = () => bridge()?.connected?.() === true
export const notionStatus = () => parse(bridge()?.status?.())
export function startNotionAuth() {
  if (!notionAvailable()) throw new Error('请使用支持 Notion MCP 的 Android 版栖间')
  const error = bridge().begin()
  if (error) throw new Error(error)
}
export const cancelNotionAuth = () => bridge()?.cancel?.()
export const acknowledgeNotionAuth = () => bridge()?.acknowledge?.()
export const disconnectNotion = () => bridge()?.disconnect?.()
export function createNotionMcpClient() {
  let id = 0
  return { client: { async rpc(method, params) {
    if (method !== 'tools/list' && !(method === 'tools/call' && isNotionReadTool(params?.name))) throw new Error('Notion 当前只开放搜索与读页')
    if (!notionAvailable()) throw new Error('请在 Android 栖间连接 Notion')
    const requestId = ++id
    const native = bridge()
    const ticket = native.request(JSON.stringify({jsonrpc:'2.0',id:requestId,method,params}))
    if (!ticket) throw new Error('Notion 请求过多或内容过长，请稍后重试')
    let raw
    try {
      const deadline = Date.now()+60000
      while (!(raw=native.take(ticket))) {
        if (Date.now()>deadline) throw new Error('Notion 请求超时，请重试')
        await new Promise(resolve=>setTimeout(resolve,120))
      }
    } finally { native.forget?.(ticket) }
    const response = parse(raw)
    if (response.bridgeError) throw new Error(response.bridgeError)
    if (response.id !== requestId) throw new Error('Notion MCP 响应无效')
    if (response.error) throw new Error(response.error.message || 'Notion MCP 请求失败')
    if (!Object.hasOwn(response,'result')) throw new Error('Notion MCP 响应无效')
    return response.result
  }, async close() {} } }
}
