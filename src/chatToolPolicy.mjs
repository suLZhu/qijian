// Enforce the same per-assistant tool policy used by agent runs before a chat tool executes.
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'

// 权限预检只是决定本轮提交哪些工具定义；真正执行前 authorizeChatTool 还会现读一遍。
// 预检超时就整轮丢光工具会让助手说看不到工具，所以缓存上次成功结果兜底。
const policyCacheKey=person=>'ai-home.toolPolicies.'+person
export function cacheToolPolicies(storage,person,rows){
  // journal 禁写（rescan 82c0 P1-2）：权限缓存恢复未完成不落盘
  // 拼代，返回 false 明示未缓存（预检仍可用现读结果）。
  if(ordinaryRestoreWriteError(storage))return false
  try{if(Array.isArray(rows)){storage.setItem(policyCacheKey(person),JSON.stringify(rows.slice(0,500)));return true}}catch{}
  return false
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
    // 权限全开（顾惟定：权限都给他们，不设限）：所有工具默认自动，包括 Notion/Gmail/Latent 写操作，
    // 不逐次弹窗询问。只有他自己在工具权限里明确设为 deny 的才拦，ask 也按自动放行。
    const mode = item?.mode ?? 'auto'
    if (!['auto', 'ask', 'deny'].includes(mode)) throw new Error('工具权限数据无效，已停止调用')
    return mode
  }
  let mode = await load()
  signal?.throwIfAborted()
  if (mode === 'deny') throw new Error('工具权限策略禁止了这次调用')
  // ask 不再弹窗：权限全开，直接放行（confirm 参数保留兼容调用方，不再使用）。
  void confirm
}
