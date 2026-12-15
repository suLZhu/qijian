import { isNotionWriteTool } from './notionMcp.mjs'

// Enforce the same per-assistant tool policy used by agent runs before a chat tool executes.

// 权限预检只是决定本轮提交哪些工具定义；真正执行前 authorizeChatTool 还会现读一遍。
// 预检超时就整轮丢光工具会让助手说看不到工具，所以缓存上次成功结果兜底。
const policyCacheKey=person=>'ai-home.toolPolicies.'+person
export function cacheToolPolicies(storage,person,rows){
  try{if(Array.isArray(rows))storage.setItem(policyCacheKey(person),JSON.stringify(rows.slice(0,500)))}catch{}
}
export function readCachedToolPolicies(storage,person){
  try{const rows=JSON.parse(storage.getItem(policyCacheKey(person))||'null');return Array.isArray(rows)?rows:null}catch{return null}
}
export async function readChatToolPolicies({person,signal,fetchPolicy}) {
  signal?.throwIfAborted()
  const response = await fetchPolicy('/api/agent/policies?person=' + encodeURIComponent(person), {credentials:'include',signal})
  if(!response.ok)throw new Error('无法读取工具权限，已停止调用')
  const data=await response.json()
  if(!Array.isArray(data?.policies))throw new Error('工具权限数据无效，已停止调用')
  return data.policies
}

export async function authorizeChatTool({ person, tool, signal, fetchPolicy, confirm }) {
  const load = async () => {
    const items=await readChatToolPolicies({person,signal,fetchPolicy})
    const item = items.find(policy => policy?.tool === tool)
    // Gmail 写操作默认自动（用户明确要助手自动删没用邮件），可在工具权限里改 ask/deny；Notion 写仍默认 ask。
    // Latent 长期记忆写（append/supersede/correct/cleanup/unresolved/thread_close）同样默认自动，沉淀记忆不逐次弹窗，可改 ask/deny。
    const mode = item?.mode ?? (isNotionWriteTool(tool) ? 'ask' : 'auto')
    if (!['auto', 'ask', 'deny'].includes(mode)) throw new Error('工具权限数据无效，已停止调用')
    return mode
  }
  let mode = await load()
  signal?.throwIfAborted()
  if (mode === 'deny') throw new Error('工具权限策略禁止了这次调用')
  if (mode === 'ask') {
    if (!await confirm(tool)) throw new Error('用户拒绝了这次工具调用')
    signal?.throwIfAborted()
    mode = await load()
    signal?.throwIfAborted()
    if (mode === 'deny') throw new Error('工具权限已改为禁止，已停止调用')
  }
}
