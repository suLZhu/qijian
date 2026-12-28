// 唯一价格源（模型与账块并16）：Token 累计账、聊天 Token 面板、
// 中转账本本地估算三处共读共写同一份 ai-home.usagePricing，
// 按 助手 + 渠道(channelKey) + 模型 + 订阅 分价，同名模型不同
// 渠道不再共用一价。旧聊天面板的 ai-home.modelPricing（只按模型
// 名、元/百万）只作迁移种子：读时换算成元/千并入「模型名兜底」
// 格（channelKey=''），已有统一价不被旧价盖回；之后所有改价只
// 写统一源，旧键不再被写。单位换算只在迁移处做一次。
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { centralSet } from './centralWriteGate.mjs'

export const PRICING_KEY = 'ai-home.usagePricing'
export const LEGACY_MODEL_PRICING_KEY = 'ai-home.modelPricing'
// 跨助手模型名兜底格（旧 modelPricing 迁移落点）。
export const PRICING_GLOBAL_PERSON = '*'

const isObject = v => !!v && typeof v === 'object' && !Array.isArray(v)
const priceNumber = raw => {
  if (raw === '' || raw === null || raw === undefined) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

export function priceKeyOf(channelKey, model, subscription = false) {
  return JSON.stringify([String(channelKey || ''), String(model || ''), subscription === true])
}

export function normalizePrice(raw) {
  if (!isObject(raw)) return undefined
  const str = v => v === null || v === undefined ? '' : String(v)
  const price = {
    mode: raw.mode === 'perCall' ? 'perCall' : 'perToken',
    price: str(raw.price),
    ...(raw.inputPrice !== undefined ? { inputPrice: str(raw.inputPrice) } : {}),
    ...(raw.outputPrice !== undefined ? { outputPrice: str(raw.outputPrice) } : {}),
    ...(raw.cachePrice !== undefined ? { cachePrice: str(raw.cachePrice) } : {}),
    ...(raw.amount !== undefined && str(raw.amount) !== '' ? { amount: str(raw.amount) } : {}),
    currency: str(raw.currency).slice(0, 4) || '¥',
  }
  return price
}

// 设过价 = 任一价格字段填了合法数字（填 0 是明示免费，也算设过）；
// 全空 = 未设价，界面写「未设价」，绝不显示成 ¥0。
export function isPriced(price) {
  if (!price) return false
  if (priceNumber(price.amount) !== null) return true
  if (price.mode === 'perCall') return priceNumber(price.price) !== null
  return [price.inputPrice, price.outputPrice, price.cachePrice, price.price]
    .some(v => priceNumber(v) !== null)
}

function legacyModelPriceToUnified(value) {
  if (!isObject(value)) return undefined
  if (value.mode === 'perCall') {
    return priceNumber(value.perCall) === null ? undefined
      : { mode: 'perCall', price: String(value.perCall), currency: '¥' }
  }
  const perThousand = raw => {
    const n = priceNumber(raw)
    return n === null ? '' : String(n / 1000)
  }
  const inputPrice = perThousand(value.input)
  const outputPrice = perThousand(value.output)
  const cachePrice = perThousand(value.cache)
  if (!inputPrice && !outputPrice && !cachePrice) return undefined
  return { mode: 'perToken', price: '', inputPrice, outputPrice, cachePrice, currency: '¥' }
}

// 读统一价格表。损坏保留原文并标 corrupt（禁止改价写回覆盖）；
// 旧 modelPricing 损坏同样保留、不作种子。返回 {pricing, corrupt}。
export function loadLedgerPricing(storage) {
  let corrupt = false
  let pricing = {}
  try {
    const raw = storage?.getItem(PRICING_KEY) ?? null
    const parsed = parseStoredJson(raw, isObject)
    if (parsed.status === 'corrupt') {
      corrupt = true
      preserveCorruptRaw(storage, PRICING_KEY, raw)
    } else if (parsed.status === 'ok') {
      for (const [person, value] of Object.entries(parsed.value)) {
        if (!isObject(value)) continue
        // 更旧的形状：{person:{mode,price}} 整人一价 → '*' 兜底格。
        if (typeof value.price === 'string' && typeof value.mode === 'string') {
          pricing[person] = { '*': normalizePrice(value) }
          continue
        }
        const map = {}
        for (const [key, row] of Object.entries(value)) {
          const normalized = normalizePrice(row)
          if (normalized) map[key] = normalized
        }
        pricing[person] = map
      }
    }
  } catch { /* storage unavailable */ }
  // 旧模型名价格迁移种子：只补统一源里没有的模型名兜底格。
  try {
    const rawLegacy = storage?.getItem(LEGACY_MODEL_PRICING_KEY) ?? null
    const parsedLegacy = parseStoredJson(rawLegacy, isObject)
    if (parsedLegacy.status === 'corrupt') {
      preserveCorruptRaw(storage, LEGACY_MODEL_PRICING_KEY, rawLegacy)
    } else if (parsedLegacy.status === 'ok') {
      const global = { ...(pricing[PRICING_GLOBAL_PERSON] || {}) }
      let changed = false
      for (const [model, value] of Object.entries(parsedLegacy.value)) {
        const key = priceKeyOf('', model, false)
        if (global[key]) continue
        const converted = legacyModelPriceToUnified(value)
        if (converted) { global[key] = converted; changed = true }
      }
      if (changed) pricing = { ...pricing, [PRICING_GLOBAL_PERSON]: global }
    }
  } catch { /* storage unavailable */ }
  return { pricing, corrupt }
}

// 查价顺序：本人+渠道精确 → 本人模型名兜底 → 本人整人兜底('*')
// → 跨助手模型名兜底（旧迁移）。都没有返回 undefined（未设价）。
export function lookupLedgerPrice(pricing, person, channelKey, model, subscription = false) {
  if (subscription) return undefined
  const own = pricing?.[person] || {}
  const global = pricing?.[PRICING_GLOBAL_PERSON] || {}
  return own[priceKeyOf(channelKey, model, false)]
    || (channelKey ? own[priceKeyOf('', model, false)] : undefined)
    || own['*']
    || global[priceKeyOf('', model, false)]
    || undefined
}

// 改价只写统一源。写失败抛错给调用方明示并回滚乐观上屏（修43），
// 不再静默假装保存。返回写入后的完整价格表。
export function saveLedgerPrice(storage, pricing, person, channelKey, model, subscription, price) {
  const key = priceKeyOf(channelKey, model, subscription)
  const next = {
    ...pricing,
    [person]: { ...(pricing?.[person] || {}), [key]: normalizePrice(price) },
  }
  centralSet(storage, PRICING_KEY, JSON.stringify(next))
  return next
}

// 一行用量按价算钱。返回 {kind:'actual'|'estimate', cost, currency}
// 或 null（未设价 / 需要的分项没上报或没设价，算不出就明说未知）。
// - amount（实付总额）是真钱，与估算分开，永不混加（修39）。
// - perCall 只看条数；perToken 需要入/出都已知，缓存未知且缓存价
//   与输入价不同也算不出（不按 0 冒充，修45）；缓存价留空按输入价。
// - 分项价留空且该分项有量 = 没设全，返回 null，不按 0 算。
export function priceCost(price, row) {
  if (!isPriced(price)) return null
  const currency = price.currency || '¥'
  const amount = priceNumber(price.amount)
  if (amount !== null) return { kind: 'actual', cost: amount, currency }
  if (price.mode === 'perCall') {
    const per = priceNumber(price.price)
    if (per === null || !Number.isFinite(row?.calls)) return null
    return { kind: 'estimate', cost: row.calls * per, currency }
  }
  const prompt = row?.promptTokens, completion = row?.completionTokens
  if (!Number.isFinite(prompt) || !Number.isFinite(completion)) return null
  const hasSplit = price.inputPrice !== undefined || price.outputPrice !== undefined || price.cachePrice !== undefined
  const inputPrice = priceNumber(hasSplit ? price.inputPrice : price.price)
  const outputPrice = priceNumber(hasSplit ? price.outputPrice : price.price)
  const cachePrice = priceNumber(price.cachePrice) ?? inputPrice
  const cachedRaw = row?.cacheUnknownCalls > 0 ? undefined : row?.cachedTokens
  let cached = 0
  if (Number.isFinite(cachedRaw)) cached = Math.min(prompt, Math.max(0, cachedRaw))
  else if (cachePrice !== inputPrice) return null // 缓存未上报且价不同，算不出
  if (prompt - cached > 0 && inputPrice === null) return null
  if (completion > 0 && outputPrice === null) return null
  if (cached > 0 && cachePrice === null) return null
  const cost = ((prompt - cached) * (inputPrice || 0)
    + completion * (outputPrice || 0)
    + cached * (cachePrice || 0)) / 1000
  return { kind: 'estimate', cost, currency }
}
