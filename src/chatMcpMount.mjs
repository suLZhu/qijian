import {compactToolSchema} from './contextBudget.mjs'

const unavailable = {ok:false}
const MAX_MCP_TOOLS = 64
const MAX_MCP_TOOL_CHARS = 80000

// Provider-safe aliases must keep distinct names distinct, even when sanitizing
// Unicode or clipping a namespace at the provider's 64-character limit.
function aliasFor(connectionId,name,routes){
  const base=('mcp_'+connectionId.replace(/-/g,'').slice(0,8)+'_'+name).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,64)
  if(!routes.has(base))return base
  let index=2
  while(index<=MAX_MCP_TOOLS+1){
    const suffix='_'+index++
    const alias=base.slice(0,64-suffix.length)+suffix
    if(!routes.has(alias))return alias
  }
  return base
}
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

export async function loadChatMcpMount(fetcher,person,signal,{catalogTimeoutMs=1500,toolTimeoutMs=3500,matchConnection=()=>true,matchTool=()=>true}={}){
  const tools=[],routes=new Map()
  const stats={status:'loaded',bound:0,unavailable:0,empty:0,limited:0,mounted:0}
  // Read the same authoritative binding store as the assistant's checkboxes.
  // The plain catalog is global in both local and server modes.
  const ids=await getJson(fetcher,'/api/mcp/bindings?person='+encodeURIComponent(person),
    {credentials:'include'},signal,catalogTimeoutMs)
  if(!ids.ok||!Array.isArray(ids.data?.connectionIds)){
    stats.status='bindings-unavailable';return {tools,routes,stats}
  }
  const boundIds=new Set(ids.data.connectionIds.filter(id=>typeof id==='string'))
  stats.bound=boundIds.size
  if(!boundIds.size)return {tools,routes,stats}
  const catalog=await getJson(fetcher,'/api/mcp',{credentials:'include'},signal,catalogTimeoutMs)
  if(!catalog.ok||!Array.isArray(catalog.data?.connections)){
    stats.status='catalog-unavailable';return {tools,routes,stats}
  }
  // Binding lookup fails closed; never enumerate or call an unbound service.
  const active=new Map()
  for(const connection of catalog.data.connections){
    if(connection&&boundIds.has(connection.id)&&connection.enabled!==false&&connection.enabled!==0&&matchConnection(connection.name,connection.id))active.set(connection.id,connection)
  }
  stats.unavailable=stats.bound-active.size
  const loaded=await Promise.all([...active.values()].map(async connection=>{
    const list=await getJson(fetcher,'/api/mcp/'+encodeURIComponent(connection.id)+'/tools',
      {method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({person})},signal,toolTimeoutMs)
    if(!list.ok||!Array.isArray(list.data?.tools)){stats.unavailable++;return null}
    const available=[...new Map(list.data.tools.filter(tool=>typeof tool?.name==='string'&&tool.name.trim()&&matchTool(tool.name,connection.id,connection.name)).map(tool=>[tool.name,tool])).values()]
    if(!available.length){stats.empty++;return null}
    return {connection,available}
  }))
  if(signal?.aborted)return {tools,routes,stats}
  // Take tools round-robin so a large first service cannot starve all other
  // bound services. Keep existing request budget and execution permission.
  const entries=loaded.filter(Boolean)
  let cost=0
  for(let n=0;entries.some(entry=>entry.available.length>n);n++){
    for(const {connection,available} of entries){
      const tool=available[n]
      if(!tool)continue
      if(tools.length>=MAX_MCP_TOOLS){stats.limited++;continue}
      const safeName=aliasFor(connection.id,tool.name,routes)
      const connectionName=typeof connection.name==='string'?connection.name:'MCP'
      const description=typeof tool.description==='string'?tool.description:''
      try{
        const parameters=compactToolSchema(tool.inputSchema?.type==='object'?tool.inputSchema:{type:'object',properties:{},additionalProperties:true},5000)
        const toolDef={type:'function',function:{name:safeName,description:('MCP 服务：'+connectionName+'；工具：'+tool.name+'。'+description).slice(0,600),parameters}}
        const size=JSON.stringify(toolDef).length
        if(cost+size>MAX_MCP_TOOL_CHARS){stats.limited++;continue}
        cost+=size
        routes.set(safeName,{id:connection.id,person,name:tool.name,connectionName})
        tools.push(toolDef)
      }catch{stats.limited++}
    }
  }
  stats.mounted=tools.length
  return {tools,routes,stats}
}

export function formatChatMcpMount(stats) {
  if(stats.status==='tools-disabled')return '工具调用总开关已关，本轮未发送 MCP 工具。'
  if(stats.status==='policy-disabled')return '本轮权限不允许发送 MCP 工具。'
  if(stats.status==='bindings-unavailable')return '未能读取当前助手的 MCP 绑定，本轮未发送。'
  if(stats.status==='catalog-unavailable')return '已绑定 '+stats.bound+' 个 MCP 服务，但本轮未能读取服务目录。'
  if(!stats.bound)return '当前助手没有绑定 MCP 服务。'
  return '已绑定 '+stats.bound+' 个服务，随请求提交 '+stats.mounted+' 个 MCP 工具'
    +(stats.unavailable?'；'+stats.unavailable+' 个服务停用、未就绪或超时':'')
    +(stats.empty?'；'+stats.empty+' 个服务没有返回工具':'')
    +(stats.limited?'；'+stats.limited+' 个工具因定义或请求预算限制未提交':'')+'。'
}
