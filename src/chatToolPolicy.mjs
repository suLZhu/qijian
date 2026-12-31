// Enforce the same per-assistant tool policy used by agent runs before a chat tool executes.
import {centralSet,centralWriteError} from './centralWriteGate.mjs'

// 权限预检只是决定本轮提交哪些工具定义；真正执行前 authorizeChatTool 还会现读一遍。
// 预检超时就整轮丢光工具会让助手说看不到工具，所以缓存上次成功结果兜底。
const policyCacheKey=person=>'ai-home.toolPolicies.'+person
export function cacheToolPolicies(storage,person,rows){
  // journal 禁写（rescan 82c0 P1-2）：权限缓存恢复未完成不落盘
  // 拼代，返回 false 明示未缓存（预检仍可用现读结果）。
  if(centralWriteError(storage))return false
  try{if(Array.isArray(rows)){centralSet(storage,policyCacheKey(person),JSON.stringify(rows.slice(0,500)));return true}}catch{}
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

// deny 带服务身份：MCP 工具的策略键是 mcp:<服务id>:<工具名>，同名工具
// 不同服务互不误伤；旧的裸工具名 deny 仍生效（兼容存量，禁全部同名）。
export function qualifiedToolKey(serviceId,tool){
  return serviceId?'mcp:'+serviceId+':'+tool:String(tool||'')
}
export function deniedToolNames(rows){
  return new Set((Array.isArray(rows)?rows:[]).filter(row=>row?.mode==='deny').map(row=>row.tool))
}
export function isToolDenied(denied,name,route){
  if(!denied||!denied.size)return false
  if(denied.has(name))return true
  // route 是 MCP 路由 {id,name}：按服务限定键再查一次。
  if(route?.id&&route?.name&&denied.has(qualifiedToolKey(route.id,route.name)))return true
  return false
}

export async function authorizeChatTool({ person, tool, serviceId, signal, fetchPolicy, requiredTools=[] }) {
  const items=await readChatToolPolicies({person,signal,fetchPolicy})
  signal?.throwIfAborted()
  // 权限全开（顾惟定：权限都给他们，不设限）：所有工具默认自动，包括
  // Notion/Gmail 写操作，不逐次弹窗询问（ask 假模式已删，存量 ask 行
  // 按自动放行）。只有他明确设为 deny 的才拦：裸名或带服务键任一命中。
  const denied=deniedToolNames(items)
  if (denied.has(tool)||(serviceId&&denied.has(qualifiedToolKey(serviceId,tool)))||requiredTools.some(name=>denied.has(name)))
    throw new Error('工具权限策略禁止了这次调用')
  return denied
}
