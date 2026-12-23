import { guardCorruptOverwrite, readStoredJsonGuarded } from './corruptBackup.mjs'
import { assertNoLeftoverRestoreJournal } from './restoreWriteGate.mjs'
import { directModelFetch } from './nativeSystem.mjs'
// 记忆专用模型：整理模型与向量（embedding）模型各占一个槽位，和聊天模型解耦。
// 留空 = 跟随聊天模型 / 不做向量检索，保证老数据零影响。
export const MEMORY_MODELS_KEY = 'ai-home.memoryModels'

export const EMPTY_MEMORY_MODELS = { organize: { vendorId: '', model: '' }, embed: { vendorId: '', model: '' } }

function slot(raw) {
  const v = raw && typeof raw === 'object' ? raw : {}
  return { vendorId: typeof v.vendorId === 'string' ? v.vendorId : '', model: typeof v.model === 'string' ? v.model : '' }
}

export function normalizeMemoryModels(raw) {
  const v = raw && typeof raw === 'object' ? raw : {}
  return { organize: slot(v.organize), embed: slot(v.embed) }
}

function memoryModelsKey(person) { return person ? MEMORY_MODELS_KEY + '.' + encodeURIComponent(person) : MEMORY_MODELS_KEY }
// 形状校验（rescan P1-1）：存成数组/标量、槽位非对象算损坏保留原文。
const validSlotShape = value => value === undefined ||
  (!!value && typeof value === 'object' && !Array.isArray(value) &&
    (value.vendorId === undefined || typeof value.vendorId === 'string') &&
    (value.model === undefined || typeof value.model === 'string'))
export const validMemoryModelsShape = value =>
  !!value && typeof value === 'object' && !Array.isArray(value) &&
  validSlotShape(value.organize) && validSlotShape(value.embed)
export function readMemoryModels(person = '', storage = globalThis.localStorage) {
  const own = readStoredJsonGuarded(storage, memoryModelsKey(person), null, validMemoryModelsShape)
  if (own.value !== null || own.corrupt) return normalizeMemoryModels(own.value)
  return normalizeMemoryModels(readStoredJsonGuarded(storage, MEMORY_MODELS_KEY, null, validMemoryModelsShape).value)
}

export function writeMemoryModels(next, person = '', storage = globalThis.localStorage) {
  const normalized = normalizeMemoryModels(next)
  assertNoLeftoverRestoreJournal(storage, '记忆模型配置保存')
  const guard = guardCorruptOverwrite(storage, memoryModelsKey(person), normalized, validMemoryModelsShape)
  if (guard.blocked) throw new Error('已存记忆模型配置损坏且原文无法保留，空保存已拒绝以免抹掉原文；请清理存储空间或从备份恢复')
  if (!storage) throw new Error('本地存储不可用，记忆模型配置未保存')
  storage.setItem(memoryModelsKey(person), JSON.stringify(normalized))
  return normalized
}

// 供应商目录含内置与拉取到但未勾选的型号；它不是可选列表。
export function memoryModelOptions(vendors) {
  return vendors.filter(v => v.enabled !== false).flatMap(v =>
    v.models.filter(m => m.selected && !m.hidden)
      .map(m => ({ vendorId: v.id, model: m.id, label: v.name + ' · ' + m.name })))
}

function pickKey(vendor) {
  return (vendor && Array.isArray(vendor.keys) ? vendor.keys.find(k => k && k.value)?.value : '') || ''
}

function embeddingsUrl(endpoint) {
  const base = String(endpoint || '').trim().replace(/\/+$/, '')
  if (!base) return ''
  if (/\/embeddings$/.test(base)) return base
  return base.endsWith('/v1') ? base + '/embeddings' : base + '/v1/embeddings'
}

export function embeddingTarget(vendors, slotValue) {
  const vendor = (vendors || []).find(v => v && v.id === slotValue?.vendorId)
  if (!vendor || vendor.enabled===false || !slotValue?.model || vendor.subscription || vendor.subscriptionAccountId || vendor.subscriptionChannel) return null
  return { endpoint: embeddingsUrl(vendor.endpoint), apiKey: pickKey(vendor), model: slotValue.model }
}

// 一次 embedding 请求：拿不到就抛错，由调用方退回关键词匹配。
export async function embedText(target, input, fetchImpl) {
  if (!target || !target.endpoint || !target.model) return null
  const doFetch = fetchImpl || directModelFetch
  const response = await doFetch(target.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(target.apiKey ? { Authorization: 'Bearer ' + target.apiKey } : {}) },
    body: JSON.stringify({ model: target.model, input: String(input || '').slice(0, 4000) }),
  })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error('向量模型不可用（HTTP ' + response.status + '）' + (text ? '：' + text.slice(0, 80) : ''))
  }
  const data = await response.json().catch(() => null)
  const vector = data?.data?.[0]?.embedding
  return validMemoryVector(vector) ? vector : null
}

export function validMemoryVector(value) {
  return Array.isArray(value)&&value.length>0&&value.length<=4096&&value.every(Number.isFinite)
}

export async function embedMemoryBatch(target, input, fetchImpl = directModelFetch) {
  if(!target?.endpoint||!target.model||!input.length||input.length>16)throw Error('向量模型或批次数量无效。')
  const response=await fetchImpl(target.endpoint,{
    method:'POST',signal:AbortSignal.timeout(12000),
    headers:{'Content-Type':'application/json',...(target.apiKey?{Authorization:'Bearer '+target.apiKey}:{})},
    body:JSON.stringify({model:target.model,input}),
  })
  if(!response.ok)throw Error('向量索引失败（HTTP '+response.status+'），原记忆未改动。')
  const data=await response.json()
  const rows=data?.data
  if(!Array.isArray(rows)||rows.length!==input.length)throw Error('向量接口未返回完整批次。')
  const vectors=Array(input.length)
  for(const item of rows){
    const i=item?.index
    if(!Number.isInteger(i)||i<0||i>=vectors.length||vectors[i]||!validMemoryVector(item.embedding))throw Error('向量回包不完整或次序无效。')
    vectors[i]=item.embedding
  }
  if(vectors.some(vector=>vector.length!==vectors[0].length))throw Error('向量维度不一致。')
  return vectors
}

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0, y = Number(b[i]) || 0
    dot += x * y; na += x * x; nb += y * y
  }
  if (!na || !nb) return 0
  return dot / Math.sqrt(na * nb)
}

// 整理降本 · 确认 flash：整理是后台批量活，用便宜档模型足够。
// 槽位已设就尊重用户选择（只报告是不是便宜档）；没设则从已勾选模型里
// 自动挑便宜档（优先聊天同供应商，少一份凭据/接收方变化），挑不到
// 才回退助手模型。推理档（r1/reasoner/thinking）明确排除。
const CHEAP_ORGANIZE_RE = /(flash|deepseek-chat|deepseek-v\d|qwen[\d.]*-(?:turbo|flash)|glm-[\d.]+-flash|doubao[^/]*(?:lite|mini)|gpt-[\d.]+-mini|haiku|kimi[^/]*lite|ernie[^/]*lite|hunyuan[^/]*lite|step-[^/]*mini)/i
const NOT_CHEAP_RE = /(reasoner|thinking|(?:^|[^a-z])r1(?:[^0-9]|$)|embed|image|vision|vl\b)/i
export const isCheapOrganizeModel = model => {
  const id = String(model || '')
  return !!id && CHEAP_ORGANIZE_RE.test(id) && !NOT_CHEAP_RE.test(id)
}
export function pickOrganizeSlot(vendors, { slot, chatVendorId = '' } = {}) {
  if (slot?.model) return { slot, source: 'configured', cheap: isCheapOrganizeModel(slot.model) }
  const options = memoryModelOptions(vendors || []).filter(o => isCheapOrganizeModel(o.model))
  const picked = options.find(o => o.vendorId === chatVendorId) || options[0]
  if (picked) return { slot: { vendorId: picked.vendorId, model: picked.model }, source: 'auto-flash', cheap: true }
  return { slot: undefined, source: 'assistant-model', cheap: false }
}
