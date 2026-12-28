// 线路层的本机状态：线路配置 + 当前选中的逻辑模型 + 按助手手动固定的线路。
// 单独一个 localStorage key，整包都不进云端快照（线路里可能有内联 API Key）。
// 所有变更都是纯函数，App.tsx 只需要持有一个 state 和一次持久化。

import { logicalModelId, normalizeRoutes, ROUTES_STORAGE_KEY } from './modelRoutes.mjs'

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

// 存量「单模型多线路」迁进聚合（删1）：旧面板没入口、线路停用不了，
// 现在整批迁成聚合链，routes 清空。引用现有供应商的直接成节点；
// 内联 Key/独立地址的先落成一家供应商（Key 只在本机供应商里，
// 不丢不外发），模型勾选上。停用的线路迁成停用节点，不悄悄启用。
// 正在用这些线路的助手（active 逻辑模型对上、没选直连）切到新聚合。
export function migrateLegacyRoutes(state, vendors, makeId) {
  const s = normalizeRouteState(state)
  if (!s.routes.length) return { state: s, vendors: vendors || [], migrated: 0, groups: [] }
  const idOf = typeof makeId === 'function' ? makeId : () => Math.random().toString(36).slice(2, 10)
  const nextVendors = [...(Array.isArray(vendors) ? vendors : [])]
  const byLogical = new Map()
  for (const route of s.routes) {
    if (!byLogical.has(route.logicalId)) byLogical.set(route.logicalId, [])
    byLogical.get(route.logicalId).push(route)
  }
  const aggregates = [...s.aggregates]
  const migratedIds = new Set()
  const groups = []
  const usedNames = new Set(aggregates.map(g => g.name.toLowerCase()))
  for (const [logicalId, routes] of byLogical) {
    const ordered = routes.map((r, i) => ({ r, i }))
      .sort((a, b) => Number(b.r.primary) - Number(a.r.primary) || a.r.priority - b.r.priority || a.i - b.i)
      .map(x => x.r)
    const nodes = []
    for (const route of ordered.slice(0, MAX_AGGREGATE_NODES)) {
      let vendor = nextVendors.find(v => v.id === route.vendorId)
        || nextVendors.find(v => route.keyId && v.keys?.some(k => k.id === route.keyId))
      if (!vendor) {
        const endpoint = String(route.baseUrl || route.chatUrl || '').replace(/\/chat\/completions$/i, '')
        if (!/^https?:\/\//i.test(endpoint)) continue
        vendor = {
          id: 'custom-' + idOf(), name: route.label || '旧线路供应商', endpoint,
          apiPath: route.apiPath || '', modelsPath: '', builtin: false, enabled: true,
          usage: 'chat', group: '', avatar: '', providerType: 'openai', apiProtocol: 'openai',
          responseApi: false, promptCacheKey: false,
          keys: route.apiKey ? [{ id: 'key-' + idOf(), label: '主号', value: route.apiKey, role: 'primary' }] : [],
          models: [], modelOverrides: {},
        }
        nextVendors.push(vendor)
      }
      const entry = (vendor.models || []).find(m => m.id === route.model)
      const models = entry
        ? vendor.models.map(m => m.id === route.model ? { ...m, selected: true, hidden: false } : m)
        : [...(vendor.models || []), { id: route.model, name: route.model, selected: true, source: '', hidden: false }]
      const at = nextVendors.findIndex(v => v.id === vendor.id)
      nextVendors[at] = { ...vendor, models, ...(vendor.usage === 'function' ? {} : {}), hidden: false }
      migratedIds.add(route.id)
      nodes.push({
        id: 'node-' + idOf(), vendorId: vendor.id,
        keyId: route.keyId && vendor.keys?.some(k => k.id === route.keyId) ? route.keyId : '',
        enabled: route.enabled !== false,
        models: { [AGGREGATE_CHAIN_TARGET]: route.model },
      })
    }
    if (!nodes.length) continue
    let name = '旧线路 · ' + logicalId
    let suffix = 2
    while (usedNames.has(name.toLowerCase())) name = '旧线路 · ' + logicalId + ' ' + suffix++
    usedNames.add(name.toLowerCase())
    const group = { id: 'agg-' + idOf(), name, chain: true, logicalIds: [AGGREGATE_CHAIN_TARGET], nodes, cooldownMs: DEFAULT_ROUTE_COOLDOWN_MS }
    aggregates.push(group)
    groups.push({ logicalId, group })
  }
  const kept = s.routes.filter(route => !migratedIds.has(route.id))
  const active = { ...s.active }, aggregate = { ...s.aggregate }, fixed = { ...s.fixed }, direct = { ...s.direct }
  for (const [person, logicalId] of Object.entries(active)) {
    const hit = groups.find(g => g.logicalId === logicalId)
    if (!hit || direct[person] === '1' || aggregate[person]) continue
    active[person] = AGGREGATE_CHAIN_TARGET
    aggregate[person] = hit.group.id
    delete fixed[person]
  }
  for (const person of Object.keys(fixed)) {
    if (!kept.some(r => r.id === fixed[person])) delete fixed[person]
  }
  const nextState = normalizeRouteState({ ...s, aggregates, aggregate, active, fixed, direct, routes: kept })
  return { state: nextState, vendors: nextVendors, migrated: s.routes.length - kept.length, groups: groups.map(g => g.group) }
}
