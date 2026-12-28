import {centralSet} from './centralWriteGate.mjs'
const KEY='ai-home.aggregateRouteHealth.v1'
const identifier=/^aggregate:[\w-]{1,64}:[\w-]{1,64}$/
const label={cooldown:'冷却中',quota:'额度、权限或渠道受限','rate-limit':'限流',upstream:'上游异常',timeout:'等待上游首字超时','thinking-timeout':'模型思考后卡住没动静',network:'网络连接失败',unavailable:'配置或授权不可用','auth-or-config':'请求或配置错误'}
export function readRouteHealth(storage,now=Date.now()){
  try{
    const data=JSON.parse(storage.getItem(KEY)||'{}')
    return Object.fromEntries(Object.entries(data).filter(([id,until])=>identifier.test(id)&&Number.isFinite(until)&&until>now&&until<=now+1800000).slice(0,96))
  }catch{return {}}
}
export function refreshRouteHealth(routes,storage,now=Date.now()){
  const health=readRouteHealth(storage,now)
  return routes.map(r=>r.aggregate?{...r,cooldownUntil:health[r.routeId]||0}:r)
}
export function observeRouteTrace(storage,header,routes,now=Date.now()){
  if(typeof header!=='string'||header.length>4096)return ''
  let trace
  try{trace=JSON.parse(decodeURIComponent(header))}catch{return ''}
  if(!Array.isArray(trace))return ''
  const nodes=new Map(routes.filter(r=>r.aggregate).map(r=>[r.routeId,r]))
  const health=readRouteHealth(storage,now),notes=[],seen=new Set()
  for(const row of trace.slice(0,8)){
    if(!Array.isArray(row))continue
    const [id,status,kind,retryable,ok]=row,node=nodes.get(id)
    if(!node||seen.has(id))continue
    seen.add(id)
    if(ok===true){delete health[id];notes.push(node.label+'：成功');continue}
    if(!Object.hasOwn(label,kind))continue
    // thinking-timeout 进冷却（复扫 P1-6）：思考帧后卡住是真故障，
    // 不冷却的话下一轮还先撞它再等满一轮。
    if(retryable===true&&['quota','rate-limit','upstream','timeout','thinking-timeout','network','unavailable'].includes(kind)){
      health[id]=now+Math.min(1800000,Math.max(15000,node.cooldownMs||180000))
    }
    notes.push(node.label+'：'+label[kind]+(Number.isInteger(status)&&status>=400&&status<=599?'（HTTP '+status+'）':''))
  }
  try{centralSet(storage,KEY,JSON.stringify(health))}catch{}
  return notes.join(' → ')
}

// 把 trace 头解析成逐节点尝试（中转监控用）：只认计划里提交过的节点，
// 不带上游原文 / URL / Key。latencyMs 是旧包没有的第 6 位，缺省 0。
export function parseRouteTrace(header,routes){
  if(typeof header!=='string'||header.length>4096)return []
  let trace
  try{trace=JSON.parse(decodeURIComponent(header))}catch{return []}
  if(!Array.isArray(trace))return []
  const nodes=new Map((Array.isArray(routes)?routes:[]).map(r=>[r.routeId,r]))
  const seen=new Set(),out=[]
  for(const row of trace.slice(0,8)){
    if(!Array.isArray(row))continue
    const [id,status,kind,retryable,ok,latencyMs]=row,node=nodes.get(id)
    if(!node||seen.has(id))continue
    seen.add(id)
    out.push({routeId:id,vendorId:node.vendorId||'',vendorName:node.label||'',endpoint:node.endpoint||node.chatUrl||'',
      model:node.model||'',ok:ok===true,status:Number.isInteger(status)?status:0,
      kind:typeof kind==='string'?kind:'',retryable:retryable===true,
      latencyMs:Math.max(0,Math.round(Number(latencyMs)||0))})
  }
  return out
}
