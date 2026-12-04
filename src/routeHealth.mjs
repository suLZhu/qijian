const KEY='ai-home.aggregateRouteHealth.v1'
const identifier=/^aggregate:[\w-]{1,64}:[\w-]{1,64}$/
const label={cooldown:'冷却中',quota:'额度、权限或渠道受限','rate-limit':'限流',upstream:'上游异常',timeout:'等待上游超时',network:'网络连接失败',unavailable:'配置或授权不可用','auth-or-config':'请求或配置错误'}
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
    if(retryable===true&&['quota','rate-limit','upstream','timeout','network','unavailable'].includes(kind)){
      health[id]=now+Math.min(1800000,Math.max(15000,node.cooldownMs||180000))
    }
    notes.push(node.label+'：'+label[kind]+(Number.isInteger(status)&&status>=400&&status<=599?'（HTTP '+status+'）':''))
  }
  try{storage.setItem(KEY,JSON.stringify(health))}catch{}
  return notes.join(' → ')
}
