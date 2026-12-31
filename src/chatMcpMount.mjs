import {compactToolSchemaPreserving,normalizeMcpInputSchema,summarizeToolDescription} from './toolSchema.mjs'
import {resolveMcpToolTimeoutMs} from './chatSendState.mjs'

const unavailable = {ok:false}
const MAX_MCP_TOOLS = 64
const MAX_MCP_TOOL_CHARS = 80000
const MAX_DISCOVERABLE_TOOLS = 512
const MAX_DISCOVERABLE_CHARS = 2_000_000
// 工具目录缓存：远程 MCP 冷启动 initialize+tools/list 常超过单轮超时，
// 助手就会说看不到工具。绑定与服务目录每轮仍现读（解绑/停用立即生效），
// 只缓存工具清单 5 分钟；拉取失败时用旧清单兜底而不是整轮无工具。
const catalogCache=new Map()
const catalogPending=new Set()
const CATALOG_TTL_MS=5*60_000
export function clearChatMcpCatalogCache(){catalogCache.clear()}
export function invalidateChatMcpCatalog(person,serviceId){
  const prefix=person+'|'+serviceId+'|'
  for(const key of catalogCache.keys())if(key.startsWith(prefix))catalogCache.delete(key)
}
function cacheKey(connection,context,person){return person+'|'+connection.id+'|'+(context||'private')+'|'+(connection.updated_at||connection.updatedAt||connection.url||connection.name||'')}

// Provider-safe aliases must keep distinct names distinct, even when sanitizing
// Unicode or clipping a namespace at the provider's 64-character limit.
function aliasFor(connectionId,name,routes){
  const base=('mcp_'+connectionId.replace(/-/g,'').slice(0,8)+'_'+name).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,64)
  if(!routes.has(base))return base
  let index=2
  while(index<=MAX_DISCOVERABLE_TOOLS+1){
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

export async function loadChatMcpMount(fetcher,person,signal,{catalogTimeoutMs=2500,toolTimeoutMs=3500,matchConnection=()=>true,matchTool=()=>true,context,discoverable=false}={}){
  const tools=[],routes=new Map()
  const stats={status:'loaded',bound:0,unavailable:0,empty:0,limited:0,mounted:0,timedOutServices:[],retiredServices:[]}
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
    if(!connection||!boundIds.has(connection.id))continue
    // Latent 已退役：不挂载、不冒充「暂时连不上」，明示去记忆一次性导入。
    if(connection.provider==='latent'){stats.retiredServices.push(connection.name||'Latent');continue}
    if(connection.enabled!==false&&connection.enabled!==0&&matchConnection(connection.name,connection.id))active.set(connection.id,connection)
  }
  stats.unavailable=stats.bound-active.size-stats.retiredServices.length
  const loaded=await Promise.all([...active.values()].map(async connection=>{
    const key=cacheKey(connection,context,person),cached=catalogCache.get(key)
    let rawTools=cached&&Date.now()-cached.at<CATALOG_TTL_MS?cached.tools:null
    if(!rawTools){
      const list=await getJson(fetcher,'/api/mcp/'+encodeURIComponent(connection.id)+'/tools',
        {method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(context?{person,context}:{person})},signal,toolTimeoutMs)
      if(list.ok&&Array.isArray(list.data?.tools)){rawTools=list.data.tools;catalogCache.set(key,{at:Date.now(),tools:rawTools})}
      else if(cached){rawTools=cached.tools;stats.timedOutServices.push(connection.name||'MCP')} // 拉取失败/超时：旧目录兜底并明示，不让助手整轮看不到工具
      else if(!catalogPending.has(key)){
        // 冷启动慢服务不拖住本轮聊天：后台续拉目录，下一条消息就能挂上。
        catalogPending.add(key)
        void getJson(fetcher,'/api/mcp/'+encodeURIComponent(connection.id)+'/tools',
          {method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify(context?{person,context}:{person})},undefined,15000)
          .then(bg=>{if(bg.ok&&Array.isArray(bg.data?.tools))catalogCache.set(key,{at:Date.now(),tools:bg.data.tools})})
          .finally(()=>catalogPending.delete(key))
      }
    }
    if(!rawTools){stats.unavailable++;stats.timedOutServices.push(connection.name||'MCP');return null}
    const available=[...new Map(rawTools.filter(tool=>typeof tool?.name==='string'&&tool.name.trim()&&matchTool(tool.name,connection.id,connection.name)).map(tool=>[tool.name,tool])).values()]
    if(!available.length){stats.empty++;return null}
    return {connection,available}
  }))
  if(signal?.aborted)return {tools,routes,stats}
  // Take tools round-robin so a large first service cannot starve all other
  // bound services. Keep existing request budget and execution permission.
  const entries=loaded.filter(Boolean)
  // 本轮真实挂载的工具名集合：描述里引用未挂载工具的句子会被去掉，
  // 免得模型按不存在的工具组织参数。
  const mountedNames=entries.flatMap(entry=>entry.available.map(tool=>tool.name))
  let cost=0
  for(let n=0;entries.some(entry=>entry.available.length>n);n++){
    for(const {connection,available} of entries){
      const tool=available[n]
      if(!tool)continue
      if(tools.length>=(discoverable?MAX_DISCOVERABLE_TOOLS:MAX_MCP_TOOLS)){stats.limited++;continue}
      const safeName=aliasFor(connection.id,tool.name,routes)
      const connectionName=typeof connection.name==='string'?connection.name:'MCP'
      const description=typeof tool.description==='string'?tool.description:''
      try{
        // 两种挂载同口径（P1-5）：inputSchema 缺失/缺 type/根 $ref 等
        // 形状统一归一化后入目录，不再按需模式整件消失、更不冒充
        // 容量限制。rawSchema 是归一化后的完整定义（lookup/执行/
        // 服务端 revision 同源），发给供应商的是压缩清洗版。
        const rawSchema=normalizeMcpInputSchema(tool.inputSchema)
        const parameters=compactToolSchemaPreserving(rawSchema,5000)
        const cleanDescription=summarizeToolDescription(description,{mountedNames,toolName:tool.name})
        const toolDef={type:'function',function:{name:safeName,description:('MCP 服务：'+connectionName+'；工具：'+tool.name+'。'+cleanDescription).slice(0,1100),parameters}}
        const size=JSON.stringify(toolDef).length
        if(cost+size>(discoverable?MAX_DISCOVERABLE_CHARS:MAX_MCP_TOOL_CHARS)){stats.limited++;continue}
        cost+=size
        routes.set(safeName,{id:connection.id,person,name:tool.name,connectionName,provider:connection.provider,
          // 长工具超时可配置：工具元数据优先，其次服务（连接）
          // 元数据；都没有则默认 180s，App 侧还有本机覆盖。
          timeoutMs:resolveMcpToolTimeoutMs(tool,connection),
          rawSchema,modelSchema:parameters,rawDescription:description,modelDescription:toolDef.function.description})
        tools.push(toolDef)
      }catch{stats.failed=(stats.failed||0)+1}
    }
  }
  stats.mounted=tools.length
  if(discoverable)stats.discoverable=true
  stats.services=[...new Set([...routes.values()].map(route=>route.connectionName).filter(Boolean))]
  return {tools,routes,stats}
}

export function formatChatMcpMount(stats) {
  if(stats.status==='tools-disabled')return '工具调用总开关已关，本轮未发送 MCP 工具。'
  if(stats.status==='policy-disabled')return '本轮权限不允许发送 MCP 工具。'
  if(stats.status==='bindings-unavailable')return '未能读取当前助手的 MCP 绑定，本轮未发送。'
  if(stats.status==='catalog-unavailable')return '已绑定 '+stats.bound+' 个 MCP 服务，但本轮未能读取服务目录。'
  if(!stats.bound)return '当前助手没有绑定 MCP 服务。'
  return '已绑定 '+stats.bound+' 个服务，'+(stats.discoverable?'目录可用 ':'随请求提交 ')+stats.mounted+' 个 MCP 工具'
    +(stats.retiredServices?.length?'；'+stats.retiredServices.join('、')+' 已退役不挂载（去设置→记忆一次性导入后删除连接）':'')
    +(stats.timedOutServices?.length?'；'+[...new Set(stats.timedOutServices)].join('、')+' 目录拉取超时（冷启动），本轮 lookup 也加载不到，后台正在续拉，下一条消息再试，不要说没绑定':'')
    +(stats.unavailable?'；'+stats.unavailable+' 个服务停用、未就绪或超时':'')
    +(stats.empty?'；'+stats.empty+' 个服务没有返回工具':'')
    +(stats.limited?'；'+stats.limited+' 个工具因目录安全容量限制未列入':'')
    +(stats.failed?'；'+stats.failed+' 个工具定义处理失败未列入（不是容量限制）':'')+'。'
}
