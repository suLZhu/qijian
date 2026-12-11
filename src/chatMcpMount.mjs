import {compactToolSchema} from './contextBudget.mjs'

const unavailable = {ok:false}
// 热度分层：完整 schema 常驻的「热」工具上限与字符预算；其余工具只进索引，
// 由模型通过 mcp_tool_show 按需展开、mcp_tool_call 执行。完整定义照存不删。
const USAGE_KEY='ai-home.mcpToolUsage'
const HOT_SCHEMA_LIMIT=12
const HOT_SCHEMA_BUDGET=30000
const INDEX_DESC_CHARS=80

export function readMcpToolUsage(storage=globalThis.localStorage){
  try{
    const raw=storage?.getItem(USAGE_KEY)
    const parsed=raw?JSON.parse(raw):null
    return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{}
  }catch{return {}}
}
export function recordMcpToolUse(safeName,storage=globalThis.localStorage){
  if(typeof safeName!=='string'||!safeName)return
  try{
    const store=storage??globalThis.localStorage
    if(typeof store?.setItem!=='function')return
    const usage=readMcpToolUsage(store)
    const item=usage[safeName]&&typeof usage[safeName]==='object'?usage[safeName]:{}
    usage[safeName]={count:(Number(item.count)||0)+1,lastUsed:Date.now()}
    store.setItem(USAGE_KEY,JSON.stringify(usage))
  }catch{/* 统计失败不影响调用 */}
}
function usageRank(usage){
  return (item)=>usage[item]&&Number(usage[item].count)>0?Number(usage[item].lastUsed||0):-1
}
const indexLine=(safeName,connectionName,description)=>'- '+safeName+'（'+connectionName+'）：'+String(description||'').replace(/\s+/g,' ').slice(0,INDEX_DESC_CHARS)
const showToolDef={type:'function',function:{name:'mcp_tool_show',description:'查看某个 MCP 扩展工具的完整参数说明。tool 填索引里的工具名；调用任何索引工具前必须先查看，不要凭猜测构造参数。',parameters:{type:'object',properties:{tool:{type:'string',description:'索引中的工具名'}},required:['tool'],additionalProperties:false}}}
const callToolDef={type:'function',function:{name:'mcp_tool_call',description:'执行索引中的 MCP 扩展工具。tool 填索引里的工具名；arguments 按该工具 mcp_tool_show 返回的说明构造。',parameters:{type:'object',properties:{tool:{type:'string',description:'索引中的工具名'},arguments:{type:'object',description:'按该工具说明构造的参数',additionalProperties:true}},required:['tool'],additionalProperties:false}}}

function getJson(fetcher,path,init,signal,limit){
  if(signal?.aborted)return Promise.resolve(unavailable)
  const controller=new AbortController()
  let timer, cancel
  const stop=new Promise(resolve=>{
    cancel=()=>{controller.abort();resolve(unavailable)}
    timer=setTimeout(cancel,limit)
    signal?.addEventListener('abort',cancel,{once:true})
  })
  const read=Promise.resolve().then(async()=>{
    try{
      if(controller.signal.aborted)return unavailable
      const response=await fetcher(path,{...init,signal:controller.signal})
      return response.ok?{ok:true,data:await response.json()}:unavailable
    }catch{return unavailable}
  })
  return Promise.race([read,stop]).finally(()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel)})
}

export async function loadChatMcpMount(fetcher,person,signal,{catalogTimeoutMs=1500,toolTimeoutMs=3500,storage=globalThis.localStorage}={}){
  const tools=[],routes=new Map(),definitions=new Map(),indexLines=[]
  const stats={status:'loaded',bound:0,unavailable:0,empty:0,limited:0,mounted:0,hot:0,cold:0}
  // Read the same authoritative binding store as the assistant's checkboxes.
  // The plain catalog is global in both local and server modes.
  const ids=await getJson(fetcher,'/api/mcp/bindings?person='+encodeURIComponent(person),
    {credentials:'include'},signal,catalogTimeoutMs)
  if(!ids.ok||!Array.isArray(ids.data?.connectionIds)){
    stats.status='bindings-unavailable';return {tools,routes,stats,definitions,indexText:''}
  }
  const boundIds=new Set(ids.data.connectionIds.filter(id=>typeof id==='string'))
  stats.bound=boundIds.size
  if(!boundIds.size)return {tools,routes,stats,definitions,indexText:''}
  const catalog=await getJson(fetcher,'/api/mcp',{credentials:'include'},signal,catalogTimeoutMs)
  if(!catalog.ok||!Array.isArray(catalog.data?.connections)){
    stats.status='catalog-unavailable';return {tools,routes,stats,definitions,indexText:''}
  }
  // Binding lookup fails closed; never enumerate or call an unbound service.
  const active=new Map()
  for(const connection of catalog.data.connections){
    if(connection&&boundIds.has(connection.id)&&connection.enabled!==false&&connection.enabled!==0)active.set(connection.id,connection)
  }
  stats.unavailable=stats.bound-active.size
  const loaded=await Promise.all([...active.values()].map(async connection=>{
    const list=await getJson(fetcher,'/api/mcp/'+encodeURIComponent(connection.id)+'/tools',
      {method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({person})},signal,toolTimeoutMs)
    if(!list.ok||!Array.isArray(list.data?.tools)){stats.unavailable++;return null}
    const available=list.data.tools.filter(tool=>typeof tool?.name==='string'&&tool.name.trim())
    if(!available.length){stats.empty++;return null}
    return {connection,available}
  }))
  if(signal?.aborted)return {tools,routes,stats,definitions,indexText:''}
  // Take tools round-robin so a large first service cannot starve all other
  // bound services. Build every candidate first; hot/cold split happens below.
  const entries=loaded.filter(Boolean)
  const candidates=[]
  for(let n=0;entries.some(entry=>entry.available.length>n);n++){
    for(const {connection,available} of entries){
      const tool=available[n]
      if(!tool)continue
      const safeName=('mcp_'+connection.id.replace(/-/g,'').slice(0,8)+'_'+tool.name).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,64)
      if(definitions.has(safeName)){stats.limited++;continue}
      if(candidates.length>=24){stats.limited++;continue}
      const connectionName=typeof connection.name==='string'?connection.name:'MCP'
      const description=typeof tool.description==='string'?tool.description:''
      try{
        const parameters=compactToolSchema(tool.inputSchema?.type==='object'?tool.inputSchema:{type:'object',properties:{},additionalProperties:true},5000)
        const toolDef={type:'function',function:{name:safeName,description:('MCP 服务：'+connectionName+'；工具：'+tool.name+'。'+description).slice(0,600),parameters}}
        const route={id:connection.id,person,name:tool.name,connectionName}
        candidates.push({safeName,toolDef,route,size:JSON.stringify(toolDef).length})
        definitions.set(safeName,{tool:safeName,description:toolDef.function.description,parameters,route})
      }catch{stats.limited++}
    }
  }
  // 热度分层：最近实际调用过的工具排前，完整 schema 常驻；其余只进索引。
  const usage=readMcpToolUsage(storage)
  const rank=usageRank(usage)
  const used=candidates.filter(candidate=>rank(candidate)>=0)
  const fresh=candidates.filter(candidate=>rank(candidate)<0)
  used.sort((a,b)=>rank(b)-rank(a))
  const hot=[],cold=[]
  let cost=0
  for(const candidate of [...used,...fresh]){
    if(hot.length>=HOT_SCHEMA_LIMIT||cost+candidate.size>HOT_SCHEMA_BUDGET)cold.push(candidate)
    else{hot.push(candidate);cost+=candidate.size}
  }
  for(const candidate of hot)routes.set(candidate.safeName,candidate.route)
  for(const candidate of cold){
    routes.set(candidate.safeName,candidate.route)
    indexLines.push(indexLine(candidate.safeName,candidate.route.connectionName,candidate.toolDef.function.description.replace(/^MCP 服务：.*?；工具：.*?。/,'')))
  }
  tools.push(...hot.map(candidate=>candidate.toolDef))
  if(cold.length){
    tools.push(showToolDef,callToolDef)
    stats.cold=cold.length
  }
  stats.hot=hot.length
  stats.mounted=tools.length
  const indexText=cold.length
    ?'【MCP 扩展工具索引】下列工具未随请求携带完整参数定义；需要使用时先调用 mcp_tool_show 查看完整说明，再用 mcp_tool_call 执行。不在列表里的工具已随请求提供完整定义，可直接调用。\n'+indexLines.join('\n')
    :''
  return {tools,routes,stats,definitions,indexText}
}

export function formatChatMcpMount(stats) {
  if(stats.status==='tools-disabled')return '工具调用总开关已关，本轮未发送 MCP 工具。'
  if(stats.status==='policy-disabled')return '本轮权限不允许发送 MCP 工具。'
  if(stats.status==='bindings-unavailable')return '未能读取当前助手的 MCP 绑定，本轮未发送。'
  if(stats.status==='catalog-unavailable')return '已绑定 '+stats.bound+' 个 MCP 服务，但本轮未能读取服务目录。'
  if(!stats.bound)return '当前助手没有绑定 MCP 服务。'
  return '已绑定 '+stats.bound+' 个服务，随请求提交 '+stats.mounted+' 个 MCP 工具'
    +'（完整定义 '+stats.hot+' 个，索引按需展开 '+stats.cold+' 个）'
    +(stats.unavailable?'；'+stats.unavailable+' 个服务停用、未就绪或超时':'')
    +(stats.empty?'；'+stats.empty+' 个服务没有返回工具':'')
    +(stats.limited?'；'+stats.limited+' 个工具因定义、重名或请求限制省略':'')+'。'
}
