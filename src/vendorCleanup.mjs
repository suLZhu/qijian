// 删供应商/切功能专用/删模型时的引用清点与清理（复扫 P1-7）。
// 纯函数 + storage 注入，可假数据模拟：弹窗先数全影响，确认后
// 才清理；聚合节点被删空时整组移除、选中它的助手解除选择，
// 不悬空指着一个空聚合。
import { readAuxiliarySlot, writeAuxiliarySlot } from './auxiliaryModel.mjs'
import { centralSet } from './centralWriteGate.mjs'
import { normalizeRouteState } from './routeState.mjs'
import { routeVendorMatch } from './modelRoutes.mjs'

const parse = (storage, key) => {
  try {
    const value = JSON.parse(storage?.getItem(key) || 'null')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}

// 本机配置快照：语音/生图/听觉/后台槽位当前引用了谁。
// App 组装弹窗文案与清理都用这一份，不各扫各的。
export function readLocalModelReferences(storage, assistantIds = []) {
  const speech = []
  const image = []
  const hearing = {}
  const auxSlots = {}
  const globalSpeech = parse(storage, 'ai-home.media.audio')
  if (globalSpeech) speech.push({ label: '语音（全局）', config: globalSpeech })
  const globalImage = parse(storage, 'ai-home.media.image')
  if (globalImage) image.push({ label: '生图（全局）', config: globalImage })
  for (const id of assistantIds) {
    const scopedSpeech = parse(storage, 'ai-home.media.audio.' + encodeURIComponent(id))
    if (scopedSpeech) speech.push({ label: '语音', person: id, config: scopedSpeech })
    const scopedImage = parse(storage, 'ai-home.media.image.' + encodeURIComponent(id))
    if (scopedImage) image.push({ label: '生图', person: id, config: scopedImage })
    const heard = parse(storage, 'ai-home.hearing.' + id)
    if (heard) hearing[id] = heard
    const slot = readAuxiliarySlot(id, storage)
    if (slot) auxSlots[id] = slot
  }
  return { speech, image, hearing, auxSlots }
}

// mode='function' 只数聊天侧影响（绑定/默认/聚合节点），功能侧
// 引用切功能专用后照常可用，不列进清理清单误导。mode='delete'
// 数全部。input: {vendor, assistants:[{id,name}], bindings,
// profiles, defaultModelId, aggregates, local:{speech,image,
// hearing,auxSlots}}
export function vendorReferenceList(input, mode = 'delete') {
  const { vendor, assistants = [], bindings = {}, profiles = [],
    defaultModelId = '', aggregates = [], routes = [], local = {} } = input || {}
  if (!vendor?.id) return []
  const refs = []
  const nameOf = (id) => assistants.find(a => a.id === id)?.name || id
  const profileOf = (id) => profiles.find(p => p.id === id)
  const bound = assistants.filter(a => {
    const profile = profileOf(bindings[a.id]?.modelProfileId || '')
    return profile?.vendorId === vendor.id
      || (bindings[a.id]?.modelProfileId || '').startsWith('vendor:' + vendor.id + ':')
  }).map(a => a.name)
  if (bound.length) refs.push(bound.join('、') + ' 的聊天绑定')
  const keyBound = assistants.filter(a => {
    const keyId = bindings[a.id]?.keyId
    return keyId && (vendor.keys || []).some(k => k.id === keyId)
      && !bound.includes(a.name)
  }).map(a => a.name)
  if (keyBound.length) refs.push(keyBound.join('、') + ' 选的这家 Key')
  const defaultProfile = profileOf(defaultModelId)
  if (defaultProfile?.vendorId === vendor.id
    || defaultModelId.startsWith('vendor:' + vendor.id + ':'))
    refs.push('默认模型')
  const aggs = aggregates.filter(g => g.nodes?.some(n => n.vendorId === vendor.id))
  if (aggs.length) refs.push('聚合线路节点：' + aggs.map(g => g.name).join('、')
    + '（确认后删掉这些节点，删空的聚合整组移除）')
  const oldRoutes = routes.filter(r => routeVendorMatch(r, vendor) === 'reference')
  if (oldRoutes.length) refs.push('待迁移旧线路 ' + oldRoutes.length + ' 条：' + oldRoutes.map(r => r.label).join('、') + '（一并清理）')
  // 无引用孤儿线路（P1-10）：同 Key/同地址认出是这家的，弹窗
  // 列明计数与名字，确认删除时一并清理，不删完还照发。
  const orphanRoutes = routes.filter(r => ['key', 'endpoint'].includes(routeVendorMatch(r, vendor)))
  if (orphanRoutes.length) refs.push('无引用旧线路 ' + orphanRoutes.length + ' 条（与这家同 Key/同地址）：'
    + orphanRoutes.map(r => r.label).join('、') + '（一并清理）')
  if (mode === 'function') return [...new Set(refs)]
  for (const [person, slot] of Object.entries(local.auxSlots || {}))
    if (slot?.vendorId === vendor.id) refs.push(nameOf(person) + ' 的后台便宜模型')
  for (const [person, config] of Object.entries(local.hearing || {})) {
    if (config?.vendor === vendor.id) refs.push(nameOf(person) + ' 的听觉')
    if (config?.audioAnalysis?.vendor === vendor.id) refs.push(nameOf(person) + ' 的原始音频理解')
  }
  for (const row of local.speech || [])
    if (row.config?.source !== 'independent' && row.config?.vendor === vendor.id)
      refs.push((row.person ? nameOf(row.person) + ' 的' : '') + row.label)
  for (const row of local.image || []) {
    if (row.config?.vendor === vendor.id && row.config?.apiSource !== 'aggregate')
      refs.push((row.person ? nameOf(row.person) + ' 的' : '') + row.label)
    else if (row.config?.apiSource === 'aggregate' && row.config?.aggregateId
      && aggs.some(g => g.id === row.config.aggregateId))
      refs.push((row.person ? nameOf(row.person) + ' 的' : '') + row.label + '（走含这家的聚合）')
  }
  if (vendor.id === 'siliconflow') refs.push('向量检索（自动用硅基流动）')
  return [...new Set(refs)]
}

// 删某个模型时列该模型的影响（不是整家供应商的影响）。
export function modelReferenceList(input, vendorId, modelId) {
  const { assistants = [], bindings = {}, profiles = [],
    defaultModelId = '', aggregates = [], local = {} } = input || {}
  const refs = []
  const nameOf = (id) => assistants.find(a => a.id === id)?.name || id
  const isThis = (profile) => profile?.vendorId === vendorId && profile?.model === modelId
  const bound = assistants.filter(a =>
    isThis(profiles.find(p => p.id === (bindings[a.id]?.modelProfileId || '')))
    || bindings[a.id]?.modelProfileId === 'vendor:' + vendorId + ':' + modelId)
    .map(a => a.name)
  if (bound.length) refs.push(bound.join('、') + ' 正在用这个模型聊天')
  if (isThis(profiles.find(p => p.id === defaultModelId))
    || defaultModelId === 'vendor:' + vendorId + ':' + modelId)
    refs.push('默认模型就是它')
  const aggs = aggregates.filter(g => g.nodes?.some(n => n.vendorId === vendorId
    && Object.values(n.models || {}).includes(modelId)))
  if (aggs.length) refs.push('聚合线路：' + aggs.map(g => g.name).join('、') + ' 的节点映射了它')
  for (const [person, slot] of Object.entries(local.auxSlots || {}))
    if (slot?.vendorId === vendorId && slot?.model === modelId)
      refs.push(nameOf(person) + ' 的后台便宜模型')
  for (const [person, config] of Object.entries(local.hearing || {})) {
    if (config?.vendor === vendorId && config?.model === modelId)
      refs.push(nameOf(person) + ' 的听觉')
    if (config?.audioAnalysis?.vendor === vendorId && config?.audioAnalysis?.model === modelId)
      refs.push(nameOf(person) + ' 的原始音频理解')
  }
  for (const row of local.speech || [])
    if (row.config?.source !== 'independent' && row.config?.vendor === vendorId
      && row.config?.model === modelId)
      refs.push((row.person ? nameOf(row.person) + ' 的' : '') + row.label)
  for (const row of local.image || [])
    if (row.config?.vendor === vendorId && row.config?.model === modelId
      && row.config?.apiSource !== 'aggregate')
      refs.push((row.person ? nameOf(row.person) + ' 的' : '') + row.label)
  return [...new Set(refs)]
}

// 从聚合里删掉某家的全部节点；删空的组整组移除，选中它的助手
// 解除聚合选择（normalizeRouteState 清 aggregate+active），
// 返回受影响助手名单给调用方明示。
// vendor 对象在场时按值认孤儿（同 Key/同地址，P1-10）；只有 id/
// keyIds 的旧调用按引用认。App 删供应商时传 vendor 本体。
const routeReferencesVendor = (route, vendorId, keyIds, vendor) => vendor
  ? !!routeVendorMatch(route, vendor)
  : route.vendorId === vendorId || (!!route.keyId && keyIds.includes(route.keyId))

export function pruneVendorFromAggregates(routeState, vendorId, keyIds = [], vendor = null) {
  const before = normalizeRouteState(routeState)
  const aggregates = before.aggregates
    .map(g => ({ ...g, nodes: g.nodes.filter(n => n.vendorId !== vendorId) }))
    .filter(g => g.nodes.length > 0)
  const surviving = new Set(aggregates.map(g => g.id))
  const affected = new Set(Object.entries(before.aggregate)
    .filter(([, groupId]) => !surviving.has(groupId))
    .map(([person]) => person))
  const routes = before.routes.filter(r => !routeReferencesVendor(r, vendorId, keyIds, vendor))
  const dropped = before.routes.filter(r => !routes.some(x => x.id === r.id))
  const fixed = {...before.fixed}, active = {...before.active}
  for (const [person, id] of Object.entries(fixed)) {
    if (dropped.some(r => r.id === id)) {
      delete fixed[person]; delete active[person]; affected.add(person)
    }
  }
  for (const [person, logicalId] of Object.entries(active)) {
    if (before.aggregate[person] || before.direct[person]) continue
    if (dropped.some(r => r.logicalId === logicalId) && !routes.some(r => r.logicalId === logicalId)) {
      delete fixed[person]; delete active[person]; affected.add(person)
    }
  }
  return {
    state: normalizeRouteState({ ...before, aggregates, routes, fixed, active }),
    affected: [...affected],
    removedGroups: before.aggregates.filter(g => !surviving.has(g.id)).map(g => g.id),
    removedRoutes: dropped.map(r => r.id),
  }
}

// 删供应商后清本机引用：后台槽位、听觉、语音、生图。
// 配置其余字段（音色、语言、提示词等）保留，只清供应商/模型，
// 不整份删掉顾惟的设置。removedAggregateIds 是被删空移除的
// 聚合，生图指着它们也要清。
export function clearVendorLocalReferences(storage, vendorId, assistantIds = [], removedAggregateIds = []) {
  const cleared = []
  const patchConfig = (key, shouldClear, patch, label) => {
    const config = parse(storage, key)
    if (!config || !shouldClear(config)) return
    centralSet(storage, key, JSON.stringify({ ...config, ...patch }))
    cleared.push(label)
  }
  for (const id of assistantIds) {
    if (readAuxiliarySlot(id, storage)?.vendorId === vendorId) {
      writeAuxiliarySlot(id, null, storage)
      cleared.push('后台便宜模型')
    }
    patchConfig('ai-home.hearing.' + id,
      c => c.vendor === vendorId, { vendor: '', model: '' }, '听觉')
    patchConfig('ai-home.hearing.' + id,
      c => c.audioAnalysis?.vendor === vendorId, { audioAnalysis: {enabled:false,vendor:'',model:''} }, '原始音频理解')
    patchConfig('ai-home.media.audio.' + encodeURIComponent(id),
      c => c.source !== 'independent' && c.vendor === vendorId,
      { vendor: '', model: '' }, '语音')
    patchConfig('ai-home.media.image.' + encodeURIComponent(id),
      c => (c.apiSource !== 'aggregate' && c.vendor === vendorId)
        || (c.apiSource === 'aggregate' && removedAggregateIds.includes(c.aggregateId)),
      { vendor: '', model: '', aggregateId: '', apiSource: 'vendor' }, '生图')
  }
  patchConfig('ai-home.media.audio',
    c => c.source !== 'independent' && c.vendor === vendorId,
    { vendor: '', model: '' }, '语音（全局）')
  patchConfig('ai-home.media.image',
    c => (c.apiSource !== 'aggregate' && c.vendor === vendorId)
      || (c.apiSource === 'aggregate' && removedAggregateIds.includes(c.aggregateId)),
    { vendor: '', model: '', aggregateId: '', apiSource: 'vendor' }, '生图（全局）')
  return [...new Set(cleared)]
}
