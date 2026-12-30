// 统一模型线路层：同一个「逻辑模型」可以挂多条 API Provider / 线路。
//
// 设计边界（很重要，别踩）：
// 1) 叠加层，不是替换层。现有 modelProfiles / vendors.keys / subscriptions 全部原样工作；
//    只有当用户给某个逻辑模型显式配置了线路，请求链路才切到线路模式。
// 2) 这里只负责模型和线路的映射；聊天选择使用 ModelPickerSheet，重试判定见 routeFallback.mjs。
// 3) 安全：线路里的 API Key 只存本机 localStorage，不进云端快照、不进 Git。
//    优先用 keyId 引用 vendors.keys（现成的安全方案），内联 apiKey 仅作兼容。
// 4) 本阶段只留计费 / 延迟 / 活动价 / 优先级 / 启用状态的字段，不做自动成本算法。

import { chatRequestUrl, resolveChatAccess, providerProtocolOf, vendorAllowsChat, vendorModelUsable, orderedKeys } from './vendors.mjs'
import { specRequestExtras } from './modelSpecs.mjs'

const str = (v) => String(v ?? '').trim()
const num = (v, fallback = 0) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}
const bool = (v, fallback = true) => typeof v === 'boolean' ? v : fallback

export const ROUTES_STORAGE_KEY = 'ai-home.modelRoutes'
export const MAX_ROUTE_ATTEMPTS = 3
export const MAX_ROUTES_PER_MODEL = 8

const hasControlChar = (s) => {
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) < 32) return true
  return false
}
const clean = (v, limit = 200) => {
  const s = str(v).slice(0, limit)
  return hasControlChar(s) ? '' : s
}

// 逻辑模型 id：'google/gemini-2.5-pro' 与 'Gemini-2.5-Pro' 归为同一个模型，
// 但 'gpt-4o' 与 'gpt-4o-mini' 绝不合并。用于把三家线路收成一条模型行。
export function logicalModelId(value) {
  const s = clean(value, 160)
  if (!s) return ''
  return s.split('/').pop().trim().toLowerCase().replace(/\s+/g, '')
}

// 新增线路的默认模板。id 由调用方生成（浏览器 crypto.randomUUID / node 测试可传入）。
export function blankRoute(logicalId, patch = {}, id = '') {
  return normalizeRoute({
    id: id || 'route-' + Math.random().toString(36).slice(2, 10),
    logicalId, label: '新线路', source: 'api',
    baseUrl: '', apiPath: '', chatUrl: '', model: str(logicalId),
    enabled: true, primary: false, priority: 0,
    createdAt: '', ...patch,
  })
}

export function normalizeRoute(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = clean(raw.id, 80)
  const logicalId = logicalModelId(raw.logicalId || raw.model)
  if (!id || !logicalId) return null
  return {
    id,
    logicalId,
    label: clean(raw.label, 60) || '线路',
    source: raw.source === 'subscription' ? 'subscription' : 'api',
    vendorId: clean(raw.vendorId, 80),
    keyId: clean(raw.keyId, 80),
    apiKey: clean(raw.apiKey, 4096),
    baseUrl: clean(raw.baseUrl, 500),
    apiPath: clean(raw.apiPath, 200),
    chatUrl: clean(raw.chatUrl, 500),
    model: clean(raw.model, 160) || logicalId,
    enabled: bool(raw.enabled, true),
    primary: !!raw.primary,
    priority: Math.max(-1000, Math.min(1000, num(raw.priority, 0))),
    createdAt: clean(raw.createdAt, 40),
  }
}

export function normalizeRoutes(raw) {
  const out = []
  const seen = new Set()
  for (const r of Array.isArray(raw) ? raw : []) {
    const route = normalizeRoute(r)
    if (!route || seen.has(route.id)) continue
    seen.add(route.id)
    out.push(route)
  }
  // 每个逻辑模型最多 MAX_ROUTES_PER_MODEL 条，避免脏数据把 UI 撑爆。
  const counts = new Map()
  return out.filter((r) => {
    const n = counts.get(r.logicalId) || 0
    if (n >= MAX_ROUTES_PER_MODEL) return false
    counts.set(r.logicalId, n + 1)
    return true
  })
}

export function routesForModel(routes, logicalId) {
  const key = logicalModelId(logicalId)
  if (!key) return []
  return (Array.isArray(routes) ? routes : []).filter((r) => r && r.logicalId === key)
}

// 主线路：同一逻辑模型下最多一条 primary。设置后其余自动取消。
export function setPrimaryRoute(routes, logicalId, routeId) {
  const key = logicalModelId(logicalId)
  return (Array.isArray(routes) ? routes : []).map((r) => r && r.logicalId === key
    ? { ...r, primary: r.id === routeId }
    : r)
}

// 路由选择：手动固定只走那一条（固定就是固定，不偷偷 fallback）；
// 自动模式 = 主线路优先 → priority 升序 → 添加顺序；停用的线路永远不进队列。
// 返回顺序就是实际尝试顺序，调用方按 maxAttempts 截断，避免循环。
export function planRouteOrder(routes, logicalId, options = {}) {
  const { fixedRouteId = '', maxAttempts = MAX_ROUTE_ATTEMPTS } = options
  const limit = Math.max(1, Math.min(MAX_ROUTE_ATTEMPTS + 2, Math.floor(num(maxAttempts, MAX_ROUTE_ATTEMPTS))))
  const candidates = routesForModel(routes, logicalId).filter((r) => r.enabled)
  if (fixedRouteId) {
    const fixed = candidates.find((r) => r.id === fixedRouteId)
    return fixed ? [fixed] : []
  }
  return candidates
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(b.r.primary) - Number(a.r.primary) || a.r.priority - b.r.priority || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.r)
}

// 无引用旧线路的归属判定（2026-12-30 复扫 P1-10）：既无 vendorId
// 又无 keyId、只带内联 Key+地址的旧线路，删供应商时按引用认不出
// 它，删完照发。归属按值认：内联 Key 与某家 Key 同值 = 那家的线
// 路（'key'）；地址与那家请求地址同址 = 疑似那家（'endpoint'，
// 只在删供应商弹窗明示确认后清理，发送侧不凭同址误拦同网关的
// 独立线路）。带引用指向别家的线路不算这家的孤儿。
export function normalizedRouteEndpoint(value) {
  const text = str(value).replace(/\/+$/, '').replace(/\/(chat\/completions|responses)$/i, '')
  if (!text) return ''
  try {
    const url = new URL(text)
    // 域名、域名/v1、域名/v1/chat/completions 是同一家的三种写法。
    const path = url.pathname.replace(/\/+$/, '').replace(/\/v\d+$/i, '')
    return url.origin + path
  } catch { return text.replace(/\/v\d+$/i, '') }
}
export function routeVendorMatch(route, vendor) {
  if (!route || !vendor?.id) return ''
  if (route.vendorId === vendor.id) return 'reference'
  const vendorKeys = Array.isArray(vendor.keys) ? vendor.keys : []
  if (route.keyId && vendorKeys.some(k => k?.id === route.keyId)) return 'reference'
  if (route.vendorId || route.keyId) return ''
  const inline = str(route.apiKey)
  if (inline && vendorKeys.some(k => str(k?.value) === inline)) return 'key'
  const routeEndpoint = normalizedRouteEndpoint(route.baseUrl || route.chatUrl)
  if (!routeEndpoint) return ''
  const vendorEndpoints = [vendor.endpoint, chatRequestUrl(vendor)]
    .map(normalizedRouteEndpoint).filter(Boolean)
  return vendorEndpoints.includes(routeEndpoint) ? 'endpoint' : ''
}
// 发送侧归属：无引用线路内联 Key 与某家同值时，它就是那家的线路
// 在裸奔——隐藏/功能专用/停用/模型目录检查一律按那家走，不借
// 无引用绕过顾惟的设置。真正独立的线路（Key 不属于任何现存供应
// 商）不受影响。
export function routeInlineKeyVendor(route, vendors = []) {
  if (!route || route.vendorId || route.keyId) return undefined
  const inline = str(route.apiKey)
  if (!inline) return undefined
  return (Array.isArray(vendors) ? vendors : [])
    .find(v => (Array.isArray(v?.keys) ? v.keys : []).some(k => str(k?.value) === inline))
}

// 线路 → 一次 /api/chat 请求需要的参数。
// Key 解析顺序：keyId 引用的 vendors.keys → 线路内联 Key → 该 vendor 的候选 Key → 旧助手 Key。
// 返回值里只有「值」，线路对象本身不出本机，方便服务端直接按数组换 Key。
export function routeRequestParams(route, vendors = [], fallbackKeys = [], subscriptions = []) {
  if (!route) return null
  // A legacy reference to a deleted provider is not an independent route.
  // Inline credentials/fallback keys must not revive a removed provider.
  if (route.vendorId && !vendors.some(v => v.id === route.vendorId)) return null
  if (route.keyId && !vendors.some(v => v.keys?.some(k => k.id === route.keyId))) return null
  const keys = []
  const push = (v) => { const s = str(v); if (s && !keys.includes(s)) keys.push(s) }
  if (route.keyId) {
    for (const v of Array.isArray(vendors) ? vendors : []) {
      const found = (Array.isArray(v.keys) ? v.keys : []).find((k) => k && k.id === route.keyId)
      if (found) push(found.value)
    }
  }
  push(route.apiKey)
  if (route.vendorId && !route.keyId && !route.apiKey) {
    const v = (Array.isArray(vendors) ? vendors : []).find((x) => x && x.id === route.vendorId)
    for (const k of Array.isArray(v?.keys) ? v.keys : []) push(k?.value)
  }
  for (const k of Array.isArray(fallbackKeys) ? fallbackKeys : []) push(k)
  const owner = vendors.find(v => route.keyId && v.keys?.some(k => k.id === route.keyId))
    || vendors.find(v => v.id === route.vendorId)
    || routeInlineKeyVendor(route, vendors)
  const matchesRouteKey = a => vendors.some(v => v.id === a.vendorId &&
    v.keys?.some(k => k.id === a.vendorKeyId && keys.includes(k.value)))
  // A merged Grok login refreshes more than one historical key slot with the same token.
  // Prefer the route's own vendor so an old aggregate binding does not look cross-account.
  const linked = (owner && subscriptions.find(a => a.vendorId === owner.id && matchesRouteKey(a)))
    || subscriptions.find(matchesRouteKey)
  let source = route.source === 'subscription' ? 'subscription' : 'api'
  let protocol = '', accountId = ''
  let candidates = keys
  if (owner?.subscription || owner?.subscriptionChannel || linked) {
    const vendorId = owner?.id || linked.vendorId
    const selected = route.keyId || (route.apiKey ? owner?.keys?.find(k => k.value === route.apiKey)?.id : '') || linked?.vendorKeyId || ''
    const access = resolveChatAccess(vendors, subscriptions, vendorId, selected, '')
    if (access.protocol || access.error || (linked && linked.vendorId !== vendorId)) source = 'subscription'
    if (!access.error && (!linked || linked.vendorId === vendorId)) {
      protocol = access.protocol
      accountId = access.accountId
      candidates = access.apiKeys.filter(key => keys.includes(key))
    }
  }
  if (owner && !vendorAllowsChat(owner)) return null
  // 旧线路保留期间（聚合满了没迁完）也真拦：目录里明确隐藏/取消
  // 勾选的模型不照发；目录里没有的手填模型保留（迁移时会补目录）。
  const ownerEntry = owner ? (owner.models || []).find(m => m?.id === route.model) : null
  const subscriptionOwner = !!(owner?.subscription || owner?.subscriptionChannel || linked)
  if (!subscriptionOwner && ownerEntry && (ownerEntry.hidden === true || (ownerEntry.selected !== true && ownerEntry.pausedSelection !== true))) return null
  return {
    specExtras: owner ? specRequestExtras(owner, route.model) : null,
    routeId: route.id,
    vendorId: owner?.id || route.vendorId,
    label: route.label,
    source,
    subscriptionProtocol: protocol,
    providerProtocol: source === 'api' ? providerProtocolOf(owner) : '',
    subscriptionAccountId: accountId,
    endpoint: route.baseUrl,
    chatUrl: route.chatUrl,
    apiPath: route.apiPath,
    apiKeys: candidates.slice(0, 6),
    model: route.model,
  }
}

// 前端一次性生成有序候选（自动已有最大尝试次数），服务端按同一顺序执行。
export function buildRoutePlan({ routes = [], logicalId = '', vendors = [], fallbackKeys = [], subscriptions = [], binding = {}, maxAttempts = MAX_ROUTE_ATTEMPTS } = {}) {
  const fixedRouteId = str(binding?.fixedRouteId)
  const ordered = planRouteOrder(routes, logicalId, { fixedRouteId, maxAttempts })
  return ordered
    .map((r) => routeRequestParams(r, vendors, fallbackKeys, subscriptions))
    .filter((r) => r && r.apiKeys.length > 0 && (r.endpoint || r.chatUrl))
}

// 聚合节点为什么不可用（修33）：私聊/群聊/辅助计划为空时明说哪家
// 出了什么问题，不把空计划发给后端猜。返回 [{label, reason}]。
export function aggregateNodeIssues(group, logicalId, vendors = [], subscriptions = []) {
  const key = logicalModelId(logicalId)
  if (!group?.logicalIds?.includes(key)) return [{ label: group?.name || '聚合线路', reason: '没有这个模型的映射' }]
  const issues = []
  for (const node of group.nodes || []) {
    const vendor = (vendors || []).find(row => row.id === node.vendorId)
    const label = vendor?.name || node.vendorId || '节点'
    const model = node.models?.[key]
    if (!node.enabled) { issues.push({ label, reason: '节点已停用' }); continue }
    if (!model) { issues.push({ label, reason: '没映射模型' }); continue }
    if (!vendor) { issues.push({ label, reason: '供应商已被删除' }); continue }
    if (vendor.enabled === false) { issues.push({ label, reason: '供应商已停用' }); continue }
    if (vendor.hidden) { issues.push({ label, reason: '供应商已隐藏' }); continue }
    if (vendor.usage === 'function') { issues.push({ label, reason: '已切成功能专用，不参与聊天' }); continue }
    const entry = (vendor.models || []).find(m => m?.id === model)
    if (!entry) { issues.push({ label, reason: '模型「' + model + '」已被删除（目录里没有了）' }); continue }
    if (entry.hidden) { issues.push({ label, reason: '模型「' + model + '」已隐藏' }); continue }
    if (entry.selected !== true) { issues.push({ label, reason: '模型「' + model + '」已取消勾选' }); continue }
    if (!/^https?:\/\//i.test(str(vendor.endpoint))) { issues.push({ label, reason: '没填有效的 API 地址' }); continue }
    if (node.keyId && !vendor.keys?.some(item => item.id === node.keyId && item.value)) {
      issues.push({ label, reason: '选的那把 Key 已不存在' }); continue
    }
    const access = resolveChatAccess(vendors, subscriptions, vendor.id, node.keyId || '', '')
    if (access.error) { issues.push({ label, reason: access.error }); continue }
    if (!access.apiKeys.length) { issues.push({ label, reason: '没有可用的 API Key' }); continue }
  }
  return issues
}
export function aggregateUnavailableText(group, logicalId, vendors = [], subscriptions = []) {
  const issues = aggregateNodeIssues(group, logicalId, vendors, subscriptions)
  const detail = issues.map(row => row.label + '：' + row.reason).join('；')
  return '聚合线路「' + (group?.name || '') + '」没有可用节点' + (detail ? '（' + detail + '）' : '') + '。请在模型管理里检查后重试。'
}

// Only explicit mappings in the selected aggregate leave this device. No
// fallback assistant Key is ever applied to a different gateway.
// 取消勾选/隐藏真拦（并11/拍板6）；多 Key 同家先换备用→主号（并12），
// 节点选了哪把就哪把排最前，其余按统一顺序兜底。
export function buildAggregatePlan(group,logicalId,vendors=[],subscriptions=[],health={}){
  const key=logicalModelId(logicalId)
  if(!group?.logicalIds?.includes(key))return []
  return group.nodes.flatMap(node=>{
    const model=node.models[key]
    const vendor=vendors.find(row=>row.id===node.vendorId&&vendorAllowsChat(row))
    if(!node.enabled||!model||!vendor||!vendorModelUsable(vendor,model))return []
    if(node.keyId&&!vendor.keys?.some(item=>item.id===node.keyId&&item.value))return []
    const routeId='aggregate:'+group.id+':'+node.id
    const baseUrl=str(vendor.endpoint)
    if(!/^https?:\/\//i.test(baseUrl))return []
    const subscribed=vendor.subscription||vendor.subscriptionChannel||vendor.subscriptionAccountId||subscriptions.some(account=>account.vendorId===vendor.id)
    let apiKeys
    if(subscribed){
      const access=resolveChatAccess(vendors,subscriptions,vendor.id,node.keyId||'','')
      if(access.error||!access.apiKeys.length)return []
      apiKeys=access.apiKeys.slice(0,6)
      var subscriptionProtocol=access.protocol, subscriptionAccountId=access.accountId
    }else{
      const ordered=orderedKeys(vendor.keys).filter(item=>item.value)
      const picked=node.keyId?ordered.find(item=>item.id===node.keyId):null
      const queue=picked?[picked,...ordered.filter(item=>item.id!==picked.id)]:ordered
      apiKeys=[...new Set(queue.map(item=>item.value))].slice(0,6)
      if(!apiKeys.length)return []
      var subscriptionProtocol='', subscriptionAccountId=''
    }
    return [{
      routeId,vendorId:vendor.id,label:vendor.name||'网关',
      source:subscriptionProtocol?'subscription':'api',
      subscriptionProtocol,subscriptionAccountId,
      providerProtocol:subscriptionProtocol?'':providerProtocolOf(vendor),endpoint:baseUrl,
      chatUrl:chatRequestUrl(vendor),apiPath:vendor.apiPath||'',apiKeys,model,
      specExtras:specRequestExtras(vendor,model),
      aggregate:true,cooldownMs:group.cooldownMs,cooldownUntil:Number(health[routeId])||0,
    }]
  })
}
