// 线路层的本机状态：线路配置 + 当前选中的逻辑模型 + 按助手手动固定的线路。
// 单独一个 localStorage key，整包都不进云端快照（线路里可能有内联 API Key）。
// 所有变更都是纯函数，App.tsx 只需要持有一个 state 和一次持久化。

import { logicalModelId, normalizeRoutes, ROUTES_STORAGE_KEY, buildAggregatePlan, aggregateNodeIssues } from './modelRoutes.mjs'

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

// 存量「单模型多线路」迁进聚合（删1 + 复扫 P1-1/2）：
// - 聚合已满 12 个时整组不迁、旧线路原样保留、明说未迁原因，
//   助手绑定不动，不报假成功、不把新聚合塞进去被上限截掉。
// - 线路带 vendorId 又带内联 Key/独立地址：内联 Key 落进供应商
//   （已有同值 Key 就引用它），地址与供应商不同就另建一家承接
//   这条线路的供应商（隐藏/用途/停用照抄原家），配置不丢。
// - 隐藏、功能专用、模型隐藏/未勾选都是顾惟亲手设的，迁移绝不
//   偷改：节点照迁，迁完用不了的在 issues 里明说哪家什么原因，
//   助手切到聚合后发送也会明说，不悄悄切到别处烧钱。
// - 停用的线路迁成停用节点，不悄悄启用。模型目录里根本没有的
//   手填模型补一条勾选目录（没有既有选择可偷改）。
// 返回 unmigrated（保留原线路的组+原因）与 issues（已迁但暂时
// 用不了的节点+原因），调用方必须明示给顾惟。
const normEndpoint = (value) => String(value || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '')
function routeEndpointOf(route) {
  const base = String(route.baseUrl || '').trim()
  if (base) return { endpoint: normEndpoint(base), apiPath: route.apiPath || '' }
  const chat = String(route.chatUrl || '').trim()
  if (!chat) return { endpoint: '', apiPath: route.apiPath || '' }
  try {
    const url = new URL(chat)
    if (/\/chat\/completions$/i.test(url.pathname))
      return { endpoint: url.origin + url.pathname.replace(/\/chat\/completions$/i, ''), apiPath: route.apiPath || '' }
    return { endpoint: url.origin, apiPath: route.apiPath || url.pathname }
  } catch { return { endpoint: normEndpoint(chat), apiPath: route.apiPath || '' } }
}
export function migrateLegacyRoutes(state, vendors, makeId, subscriptions = []) {
  const s = normalizeRouteState(state)
  const inputVendors = Array.isArray(vendors) ? vendors : []
  if (!s.routes.length) return { state: s, vendors: inputVendors, migrated: 0, groups: [], unmigrated: [], issues: [] }
  const idOf = typeof makeId === 'function' ? makeId : () => Math.random().toString(36).slice(2, 10)
  let nextVendors = [...inputVendors]
  let vendorsChanged = false
  const byLogical = new Map()
  for (const route of s.routes) {
    if (!byLogical.has(route.logicalId)) byLogical.set(route.logicalId, [])
    byLogical.get(route.logicalId).push(route)
  }
  const aggregates = [...s.aggregates]
  const migratedIds = new Set()
  const groups = []
  const unmigrated = []
  const issues = []
  const usedNames = new Set(aggregates.map(g => g.name.toLowerCase()))
  const putVendor = (vendor) => {
    const at = nextVendors.findIndex(v => v.id === vendor.id)
    if (at >= 0) nextVendors[at] = vendor; else nextVendors.push(vendor)
    vendorsChanged = true
    return vendor
  }
  // 模型目录补齐：已有条目原样保留（隐藏/未勾选不偷改），
  // 没有条目才补一条勾选的。返回可能更新过的 vendor。
  const ensureModelEntry = (vendor, model) => {
    if ((vendor.models || []).some(m => m.id === model)) return vendor
    return putVendor({ ...vendor, models: [...(vendor.models || []),
      { id: model, name: model, selected: true, source: '', hidden: false }] })
  }
  for (const [logicalId, routes] of byLogical) {
    const ordered = routes.map((r, i) => ({ r, i }))
      .sort((a, b) => Number(b.r.primary) - Number(a.r.primary) || a.r.priority - b.r.priority || a.i - b.i)
      .map(x => x.r)
    if (aggregates.length >= MAX_AGGREGATE_GROUPS) {
      unmigrated.push({ logicalId, routeIds: ordered.map(r => r.id),
        reason: '聚合线路已满 ' + MAX_AGGREGATE_GROUPS + ' 个，这组旧线路没迁、原样保留，删掉一个聚合后下次打开会自动再迁' })
      continue
    }
    const nodes = []
    const skipped = []
    for (const route of ordered) {
      if (nodes.length >= MAX_AGGREGATE_NODES) { skipped.push(route); continue }
      const { endpoint, apiPath } = routeEndpointOf(route)
      const byId = nextVendors.find(v => v.id === route.vendorId)
      const byKey = nextVendors.find(v => route.keyId && v.keys?.some(k => k.id === route.keyId))
      // 无引用线路内联 Key 与现存供应商同值（P1-10）：它就是那家
      // 的线路，迁移按那家承接——隐藏/功能专用/停用照抄，不另建
      // 一家可见供应商把顾惟的隐藏选择偷改掉，内联凭据不丢。
      const byInlineKey = !route.vendorId && !route.keyId && String(route.apiKey || '').trim()
        ? nextVendors.find(v => v.keys?.some(k => String(k?.value || '').trim() === String(route.apiKey).trim()))
        : undefined
      if ((route.vendorId && !byId) || (route.keyId && !byKey)) {
        skipped.push(route)
        unmigrated.push({ logicalId, routeIds: [route.id],
          reason: '线路「' + route.label + '」引用的供应商或 Key 已不存在，保留原配置但禁止发送' })
        continue
      }
      let vendor = byId || byKey || byInlineKey
      // 线路自带的 Key 值：内联的，或 keyId 指向别家的那把。
      const carriedKeyValue = String(route.apiKey || '').trim()
        || (byKey && byId && byKey.id !== byId.id
          ? String(byKey.keys.find(k => k.id === route.keyId)?.value || '') : '')
      const endpointDiffers = !!vendor && !!endpoint && /^https?:\/\//i.test(endpoint)
        && normEndpoint(endpoint) !== normEndpoint(vendor.endpoint)
      const apiPathDiffers = !!vendor && !!apiPath
        && String(apiPath).replace(/^\//, '') !== String(vendor.apiPath || '').replace(/^\//, '')
      if (vendor && (endpointDiffers || apiPathDiffers)
          && (vendor.subscription || vendor.subscriptionChannel || vendor.subscriptionAccountId)) {
        skipped.push(route)
        unmigrated.push({ logicalId, routeIds: [route.id],
          reason: '线路「' + route.label + '」的地址与订阅供应商不一致，没迁、原样保留' })
        continue
      }
      let nodeKeyId = ''
      if (!vendor || endpointDiffers || apiPathDiffers) {
        // 独立地址/内联 Key 落成一家供应商承接；原家存在时隐藏/
        // 用途/停用照抄，不借迁移偷改。Key 只在本机，不外发。
        const targetEndpoint = normEndpoint(endpoint || vendor?.endpoint || '')
        if (!/^https?:\/\//i.test(targetEndpoint)) { skipped.push(route); continue }
        const copiedKeys = []
        if (carriedKeyValue) {
          copiedKeys.push({ id: 'key-' + idOf(), label: '旧线路 Key', value: carriedKeyValue, role: 'primary' })
        } else if (vendor) {
          for (const k of vendor.keys || []) {
            if (!k.value) continue
            const copy = { id: 'key-' + idOf(), label: k.label || 'Key', value: k.value, role: k.role || 'backup' }
            copiedKeys.push(copy)
            if (route.keyId && k.id === route.keyId) nodeKeyId = copy.id
          }
        }
        if (carriedKeyValue) nodeKeyId = copiedKeys[0].id
        const entry = vendor ? (vendor.models || []).find(m => m.id === route.model) : null
        vendor = putVendor({
          id: 'custom-' + idOf(),
          name: route.label || (vendor ? vendor.name + ' · 旧线路' : '旧线路供应商'),
          endpoint: targetEndpoint,
          apiPath: apiPath || '', modelsPath: vendor?.modelsPath || '', builtin: false,
          enabled: vendor ? vendor.enabled !== false : true,
          hidden: vendor?.hidden === true,
          usage: vendor?.usage === 'function' ? 'function' : 'chat',
          group: vendor?.group || '', avatar: vendor?.avatar || '',
          providerType: vendor?.providerType || 'openai',
          apiProtocol: vendor?.apiProtocol || 'openai',
          responseApi: vendor?.responseApi === true, promptCacheKey: vendor?.promptCacheKey === true,
          keys: copiedKeys,
          models: entry ? [{ ...entry }] : [],
          modelOverrides: vendor?.modelOverrides?.[route.model]
            ? { [route.model]: vendor.modelOverrides[route.model] } : {},
        })
      } else {
        // 引用现有供应商：内联/外来 Key 落进这家，不丢；节点指它。
        if (carriedKeyValue) {
          const existing = (vendor.keys || []).find(k => k.value === carriedKeyValue)
          if (existing) nodeKeyId = existing.id
          else {
            const added = { id: 'key-' + idOf(), label: '旧线路 Key', value: carriedKeyValue, role: 'backup' }
            vendor = putVendor({ ...vendor, keys: [...(vendor.keys || []), added] })
            nodeKeyId = added.id
          }
        } else if (route.keyId && vendor.keys?.some(k => k.id === route.keyId)) {
          nodeKeyId = route.keyId
        }
      }
      vendor = ensureModelEntry(vendor, route.model)
      migratedIds.add(route.id)
      nodes.push({
        id: 'node-' + idOf(), vendorId: vendor.id, keyId: nodeKeyId,
        enabled: route.enabled !== false,
        models: { [AGGREGATE_CHAIN_TARGET]: route.model },
      })
    }
    if (skipped.length) {
      const overflow = skipped.filter(r => !unmigrated.some(u => u.routeIds.includes(r.id)))
      if (overflow.length) unmigrated.push({ logicalId, routeIds: overflow.map(r => r.id),
        reason: nodes.length >= MAX_AGGREGATE_NODES
          ? '聚合节点已满 ' + MAX_AGGREGATE_NODES + ' 个，多出的旧线路没迁、原样保留'
          : '地址无效，这条旧线路没迁、原样保留' })
    }
    if (!nodes.length) continue
    let name = '旧线路 · ' + logicalId
    let suffix = 2
    while (usedNames.has(name.toLowerCase())) name = '旧线路 · ' + logicalId + ' ' + suffix++
    usedNames.add(name.toLowerCase())
    const group = { id: 'agg-' + idOf(), name, chain: true, logicalIds: [AGGREGATE_CHAIN_TARGET], nodes, cooldownMs: DEFAULT_ROUTE_COOLDOWN_MS }
    aggregates.push(group)
    groups.push({ logicalId, group })
    // 迁完能不能用当场验：不能用的明说原因（隐藏/功能专用/未勾选
    // 都不偷改），助手切过去后发送也会明说同一原因。
    if (!buildAggregatePlan(group, AGGREGATE_CHAIN_TARGET, nextVendors, subscriptions).length) {
      const reasons = aggregateNodeIssues(group, AGGREGATE_CHAIN_TARGET, nextVendors, subscriptions)
        .map(row => row.label + '：' + row.reason)
      issues.push({ logicalId, groupName: name, reasons })
    }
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
  return {
    state: nextState,
    vendors: vendorsChanged ? nextVendors : inputVendors,
    migrated: s.routes.length - kept.length,
    groups: groups.map(g => g.group),
    unmigrated, issues,
  }
}
