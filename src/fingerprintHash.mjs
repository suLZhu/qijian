// 备份指纹哈希的成本控制（scan77 P1-12）：正确性口径不变——仍是
// 全量内容哈希，同长同抽样区的替换照样检出；只控成本三件事：
//  1. 分片 yield：大字符串按片哈希、片间让行主线程，不再一次
//     同步扫完 20MB 把前台卡数百毫秒（idle 门控也救不了长任务本身）。
//  2. 精确值缓存：同一 key 的值与上次逐字相等（原生字符串相等，
//     远快于 JS 逐字循环）时复用上次哈希。一次备份检查要扫 3–5 遍
//     （计划指纹 + 收集前后戳），未变化的数据重复扫只剩原生比对。
//     缓存只认逐字相等，绝不按长度/抽样猜「没变」。
//  3. 统计可测：charsHashed/yields/cacheHits 供量级断言，防回归
//     悄悄变回全量同步扫。
import { yieldToMain } from './perfYield.mjs'

// 每片字符数：约 256K 字符的逐字循环在真机约数毫秒，片间让行后
// 单个长任务有界；片太小则 yield 本身的调度开销反噬。
export const FINGERPRINT_SLICE_CHARS = 262144
// 只缓存大值：小值哈希本身便宜，留副本只占内存。缓存总量封顶，
// 超限按插入序淘汰最旧（Map 迭代序即插入序，命中时刷新位置）。
const CACHE_MIN_CHARS = 65536
// P2-5：常驻上限 32MB→16MB。附件指纹改元数据后不再常驻附件
// 副本（旧 16MB 附件缓存一并退役），指纹缓存总常驻上限由
// 约 48MB 降到 16MB；被淘汰的大值复扫走分片哈希（idle 门控
// + yield），只是多花 CPU，不影响指纹值与正确性。
export const FINGERPRINT_CACHE_MAX_CHARS = 16 * 1024 * 1024
const CACHE_MAX_CHARS = FINGERPRINT_CACHE_MAX_CHARS

const stats = { scans: 0, yields: 0, charsHashed: 0, cacheHits: 0, cacheMisses: 0 }
export function fingerprintHashStats() { return { ...stats } }
export function __resetFingerprintHashStatsForTests() {
  stats.scans = 0; stats.yields = 0; stats.charsHashed = 0
  stats.cacheHits = 0; stats.cacheMisses = 0
}
export function noteFingerprintScan() { stats.scans++ }

const mixSlice = (h, text, from, to) => {
  for (let i = from; i < to; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0
  return h
}
// 同步版：小文本与同步回退路径用；大文本走 hashTextChunked。
export function hashTextSync(text, seed = 5381) {
  return mixSlice(seed >>> 0, text, 0, text.length)
}
// 分片版：与 hashTextSync 同算法同结果，只是片间让行。
export async function hashTextChunked(text, seed = 5381, sliceChars = FINGERPRINT_SLICE_CHARS) {
  let h = seed >>> 0
  for (let at = 0; at < text.length; at += sliceChars) {
    if (at > 0) { stats.yields++; await yieldToMain() }
    const to = Math.min(text.length, at + sliceChars)
    h = mixSlice(h, text, at, to)
    stats.charsHashed += to - at
  }
  return h
}
// 流式累加器：许多小行（聊天消息/记忆行）拼起来哈希，累计字符
// 超过一片就让行一次，不必每行都 await。
export function createChunkedHasher(seed = 5381, sliceChars = FINGERPRINT_SLICE_CHARS) {
  let h = seed >>> 0
  let sinceYield = 0
  return {
    async add(text) {
      if (!text) return
      if (text.length >= sliceChars) {
        h = await hashTextChunked(text, h, sliceChars)
        sinceYield = 0
        return
      }
      h = mixSlice(h, text, 0, text.length)
      stats.charsHashed += text.length
      sinceYield += text.length
      if (sinceYield >= sliceChars) {
        sinceYield = 0
        stats.yields++
        await yieldToMain()
      }
    },
    addSync(text) {
      if (!text) return
      h = mixSlice(h, text, 0, text.length)
      stats.charsHashed += text.length
    },
    value() { return h },
  }
}

// 精确值哈希缓存：key -> {value, hash}。命中条件是 value 与缓存
// 逐字相等（=== 对大字符串走原生 memcmp/哈希短路）。存的是字符串
// 引用（不可变），总量封顶防把大库常驻内存翻倍。
export function createValueHashCache({ maxChars = CACHE_MAX_CHARS, minChars = CACHE_MIN_CHARS } = {}) {
  const entries = new Map()
  let totalChars = 0
  const evict = () => {
    while (totalChars > maxChars && entries.size) {
      const [key, entry] = entries.entries().next().value
      entries.delete(key)
      totalChars -= entry.value.length
    }
  }
  const remember = (key, value, hash) => {
    if (value.length < minChars || value.length > maxChars) return
    const old = entries.get(key)
    if (old) { totalChars -= old.value.length; entries.delete(key) }
    entries.set(key, { value, hash })
    totalChars += value.length
    evict()
  }
  const lookup = (key, value) => {
    const hit = entries.get(key)
    if (!hit || hit.value !== value) return null
    // 刷新淘汰序：刚命中的留到最后。
    entries.delete(key); entries.set(key, hit)
    return hit.hash
  }
  return {
    async hash(key, value) {
      const cached = lookup(key, value)
      if (cached !== null) { stats.cacheHits++; return cached }
      stats.cacheMisses++
      const hash = await hashTextChunked(value)
      remember(key, value, hash)
      return hash
    },
    hashSync(key, value) {
      const cached = lookup(key, value)
      if (cached !== null) { stats.cacheHits++; return cached }
      stats.cacheMisses++
      const hash = hashTextSync(value)
      stats.charsHashed += value.length
      remember(key, value, hash)
      return hash
    },
    clear() { entries.clear(); totalChars = 0 },
    get size() { return entries.size },
    get chars() { return totalChars },
    get maxChars() { return maxChars },
  }
}
