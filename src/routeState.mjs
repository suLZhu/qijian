// 线路层的本机状态：线路配置 + 当前选中的逻辑模型 + 按助手手动固定的线路。
// 单独一个 localStorage key，整包都不进云端快照（线路里可能有内联 API Key）。
// 所有变更都是纯函数，App.tsx 只需要持有一个 state 和一次持久化。

import { logicalModelId, normalizeRoutes, blankRoute, setPrimaryRoute, ROUTES_STORAGE_KEY, MAX_ROUTES_PER_MODEL } from './modelRoutes.mjs'

const str = (v) => String(v ?? '').trim()
const cleanMap = (raw) => {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    const key = str(k).slice(0, 40)
    const value = str(v).slice(0, 160)
    if (key && value && !['__proto__','constructor','prototype'].includes(key)) out[key] = value
  }
  return out
}

export const ROUTE_STATE_KEY = 'ai-home.routeState'

// 兼容两种旧数据：{routes,active,fixed} 结构，或直接一个线路数组。
export function normalizeRouteState(raw) {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const aggregates=[]
  const ids=new Set()
  for(const raw of Array.isArray(o.aggregates)?o.aggregates:[]){
    const row=normalizeRouteAggregate(raw)
    if(row&&!ids.has(row.id)){ids.add(row.id);aggregates.push(row)}
    if(aggregates.length>=MAX_AGGREGATE_GROUPS)break
  }
  const direct=Object.fromEntries(Object.entries(cleanMap(o.direct)).filter(([,flag])=>flag==='1'))
  const active=cleanMap(o.active)
  const aggregate=cleanMap(o.aggregate)
  const fixed=cleanMap(o.fixed)
  for(const [person,id] of Object.entries(aggregate)){
    const group=aggregates.find(row=>row.id===id)
    if(!group?.logicalIds.includes(active[person])){
      delete aggregate[person]
      delete active[person]
    }else delete fixed[person]
  }
  return {
    aggregates,aggregate,direct,
    routes: normalizeRoutes(Array.isArray(o.routes) ? o.routes : (Array.isArray(raw) ? raw : [])),
    active,fixed,
  }
}

export function activeLogicalId(state, person, fallbackModelId = '') {
  const s = normalizeRouteState(state)
  return s.active[str(person)] || str(fallbackModelId)
}

export function fixedRouteId(state, person) {
  return normalizeRouteState(state).fixed[str(person)] || ''
}

export function selectLogicalModel(state, person, logicalId) {
  const s = normalizeRouteState(state)
  const key = str(person)
  const id = str(logicalId)
  const active = { ...s.active }
  const fixed = { ...s.fixed }
  if (id) active[key] = id
  else delete active[key]
  // 换模型时解除旧的手动固定，避免固定到别的模型的线路上。
  delete fixed[key]
  const aggregate={...s.aggregate};delete aggregate[key]
  const direct={...s.direct};delete direct[key]
  return { ...s, active, fixed,aggregate,direct }
}

export function setFixedRoute(state, person, routeId) {
  const s = normalizeRouteState(state)
  const key = str(person)
  const fixed = { ...s.fixed }
  const id = str(routeId)
  if (id) fixed[key] = id
  else delete fixed[key]
  const aggregate={...s.aggregate};if(id)delete aggregate[key]
  const direct={...s.direct};if(id)delete direct[key]
  return { ...s, fixed,aggregate,direct }
}

export function addRoute(state, logicalId, patch = {}, id = '') {
  const s = normalizeRouteState(state)
  const key = str(logicalId)
  if (!key) return s
  const existing = s.routes.filter((r) => r.logicalId === key)
  if (existing.length >= MAX_ROUTES_PER_MODEL) return s
  const route = blankRoute(key, {
    ...patch,
    // 第一条线路自动成为主线路，用户之后再手动改。
    primary: existing.length === 0,
    createdAt: str(patch.createdAt) || new Date().toISOString(),
  }, id)
  return { ...s, routes: [...s.routes, route] }
}

export function updateRoute(state, routeId, patch) {
  const s = normalizeRouteState(state)
  return { ...s, routes: normalizeRoutes(s.routes.map((r) => r.id === routeId ? { ...r, ...patch } : r)) }
}

export function removeRoute(state, routeId) {
  const s = normalizeRouteState(state)
  const routes = s.routes.filter((r) => r.id !== routeId)
  // 删掉主线路时把同模型的下一条顶上来，避免出现「没有主线路」的悬空状态。
  const removed = s.routes.find((r) => r.id === routeId)
  if (removed?.primary) {
    const next = routes.find((r) => r.logicalId === removed.logicalId)
    if (next) return { ...s, routes: setPrimaryRoute(routes, removed.logicalId, next.id) }
  }
  return { ...s, routes }
}

export function primaryRoute(state, logicalId, routeId) {
  const s = normalizeRouteState(state)
  return { ...s, routes: setPrimaryRoute(s.routes, logicalId, routeId) }
}

// 导出 / 诊断用：绝不带出内联 Key。
export function exportRouteState(state) {
  const s = normalizeRouteState(state)
  return {
    ...s,
    routes: s.routes.map((r) => { const c = { ...r }; delete c.apiKey; return c }),
  }
}

export { ROUTES_STORAGE_KEY }

// Named aggregate lines are opt-in, scoped to a selected logical model, and
// reference existing provider credentials rather than copying any secrets.
export const MAX_AGGREGATE_GROUPS=12
export const MAX_AGGREGATE_NODES=8
export const MAX_AGGREGATE_MODELS=16
export const DEFAULT_ROUTE_COOLDOWN_MS=180000
export const AGGREGATE_CHAIN_TARGET='aggregate-chain'
const identifier=value=>/^[\w-]{1,64}$/.test(str(value))?str(value):''
const plainModel=value=>{const s=str(value).slice(0,160);return /[\x00-\x1f\x7f]/.test(s)?'':s}
export function normalizeRouteAggregate(input){
  if(!input||typeof input!=='object'||Array.isArray(input))return null
  const id=identifier(input.id),name=str(input.name).slice(0,60)
  if(!id||!name)return null
  const logicalIds=[...new Set((Array.isArray(input.logicalIds)?input.logicalIds:[]).map(logicalModelId).filter(Boolean))].slice(0,MAX_AGGREGATE_MODELS)
  if(!logicalIds.length)return null
  const chain=input.chain===true&&logicalIds.length===1&&logicalIds[0]===AGGREGATE_CHAIN_TARGET
  const used=new Set(),nodes=[]
  for(const node of Array.isArray(input.nodes)?input.nodes:[]){
    const id=identifier(node?.id),vendorId=str(node?.vendorId).slice(0,80)
    if(!id||!vendorId||used.has(id))continue
    used.add(id)
    const models=Object.fromEntries(logicalIds.map(model=>[model,plainModel(Object.hasOwn(node.models||{},model)?node.models[model]:'')]).filter(([,mapped])=>mapped))
    nodes.push({id,vendorId,keyId:str(node.keyId).slice(0,80),enabled:node.enabled!==false,models})
    if(nodes.length>=MAX_AGGREGATE_NODES)break
  }
  const cooldownMs=Math.min(1800000,Math.max(15000,Math.round(Number(input.cooldownMs)||DEFAULT_ROUTE_COOLDOWN_MS)))
  return {id,name,logicalIds,nodes,cooldownMs,...(chain?{chain:true}:{})}
}
export function saveRouteAggregate(state,group){
  const s=normalizeRouteState(state), next=normalizeRouteAggregate(group)
  if(!next)return s
  const exists=s.aggregates.some(row=>row.id===next.id)
  const aggregates=exists?s.aggregates.map(row=>row.id===next.id?next:row):[...s.aggregates,next].slice(0,MAX_AGGREGATE_GROUPS)
  return normalizeRouteState({...s,aggregates})
}
export function removeRouteAggregate(state,id){
  const s=normalizeRouteState(state)
  const active={...s.active}
  for(const [person,group] of Object.entries(s.aggregate))if(group===id)delete active[person]
  return normalizeRouteState({...s,active,aggregates:s.aggregates.filter(row=>row.id!==id)})
}
export function selectedAggregate(state,person){
  const s=normalizeRouteState(state)
  const id=s.aggregate[str(person)]
  return s.aggregates.find(row=>row.id===id)||null
}
export function selectAggregateModel(state,person,id,logical){
  const s=normalizeRouteState(state),key=str(person),logicalId=logicalModelId(logical)
  const group=s.aggregates.find(row=>row.id===id&&row.logicalIds.includes(logicalId))
  if(!group||!key)return s
  const fixed={...s.fixed};delete fixed[key]
  const direct={...s.direct};delete direct[key]
  return {...s,active:{...s.active,[key]:logicalId},aggregate:{...s.aggregate,[key]:group.id},fixed,direct}
}

export function selectDirectModel(state,person){
  const key=str(person)
  const s=selectLogicalModel(state,key,'')
  return key?{...s,direct:{...s.direct,[key]:'1'}}:s
}
export function isDirectModel(state,person){return normalizeRouteState(state).direct[str(person)]==='1'}
