// 自定义素材（字体/背景/气泡）大文件存储：IndexedDB，突破 localStorage ~5MB 配额。
// 旧数据仍在 localStorage 时读取即迁移；保存成功后清掉旧副本。
//
// 读失败保护（P1）：界面初始值是空素材，保存 effect 在读取完成前
// 就会触发一次空保存；读取失败时界面拿到的也是空回退。两种情况
// 都绝不能把空/部分素材整包写回覆盖 IDB 里已存的真素材：
//   - 本进程尚未成功读到已存素材前，空保存跳过、部分保存与已存
//     字段合并（已存非空字段不被空值抹掉）；
//   - 成功读过之后保存才是权威（用户真清空照常生效）；
//   - 保存前严格重读已存值，读失败明示抛错不覆盖未知状态。
import { preserveCorruptRaw } from './corruptBackup.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover,centralWriteError} from './centralWriteGate.mjs'

const DB_NAME = 'ai-home-assets'
const STORE = 'kv'
const ASSETS_KEY = 'customAssets'
const LEGACY_KEY = 'ai-home.customAssets'

// 素材指纹戳（rescan P1-7）：customAssets 在 IDB 里，备份指纹的
// localStorage 扫描看不见，只换背景/字体时每日备份误跳过。每次
// 保存/恢复/严格读取后把全量哈希戳写回 localStorage 小键，指纹
// 扫描自动纳入。全量哈希不抽样（同长同样本替换也检出，P2）。
export const CUSTOM_ASSETS_FINGERPRINT_KEY = 'ai-home.customAssets.fingerprint.v1'
export function customAssetsFingerprint(assets) {
  if (!assets || typeof assets !== 'object') return 'customAssets:0:0'
  let h = 5381
  const mix = text => { for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0 }
  const keys = Object.keys(assets).sort()
  for (const key of keys) {
    const value = assets[key]
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
    mix(key + ':' + text.length + ':')
    for (let i = 0; i < text.length; i += 65536) mix(text.slice(i, i + 65536))
    mix(';')
  }
  return 'customAssets:' + keys.length + ':' + (h >>> 0).toString(36)
}
function stampCustomAssetsFingerprint(assets) {
  try {
    if (typeof localStorage !== 'undefined')
      centralSet(localStorage,CUSTOM_ASSETS_FINGERPRINT_KEY, customAssetsFingerprint(assets))
  } catch { /* 戳写不进时指纹可能误判不变，下次保存/读取再补 */ }
}
let loadSucceeded = false
export function __resetAssetStoreForTests() { loadSucceeded = false }

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB 不可用')); return }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE) }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
    req.onblocked = () => reject(new Error('主题素材数据库被另一个窗口占用'))
  })
}

function readLegacy(fallback) {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LEGACY_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ...fallback, ...parsed }
      preserveCorruptRaw(localStorage, LEGACY_KEY, raw)
    }
  } catch {
    // 旧副本损坏：原文抄到 .corrupt-backup 保留，不当空、后续保存
    // 清理旧键时也不抹掉损坏原文。
    try { preserveCorruptRaw(localStorage, LEGACY_KEY, localStorage.getItem(LEGACY_KEY)) } catch { /* 保留失败仍不覆盖 */ }
  }
  return fallback
}

export async function loadCustomAssets(fallback) {
  try {
    const value = await readStoredCustomAssets()
    loadSucceeded = true
    if (value && typeof value === 'object') return { ...fallback, ...value }
  } catch { /* 无 IDB 或读取失败：回退 localStorage 旧数据，保存侧据 loadSucceeded 防空覆盖 */ }
  return readLegacy(fallback)
}

const hasAssetValue = assets => !!assets && typeof assets === 'object' &&
  Object.values(assets).some(value => typeof value === 'string' ? value.length > 0 : value != null && value !== '')

export async function saveCustomAssets(assets) {
  centralAssertNoLeftover(typeof localStorage !== 'undefined' ? localStorage : null, '主题素材保存')
  // 保存前严格重读：读失败/已存值损坏时抛错，绝不覆盖未知状态。
  const stored = await readStoredCustomAssets()
  let next = assets
  if (!loadSucceeded && hasAssetValue(stored)) {
    if (!hasAssetValue(assets)) {
      // 未读完/读失败期间的空保存（界面初始空值）：跳过不覆盖。
      console.warn('[assetStore] 素材尚未成功读取，空保存已跳过以免覆盖已存素材')
      return 'skipped-unloaded'
    }
    // 部分保存：已存非空字段不被本次空字段抹掉。
    next = { ...stored }
    for (const [key, value] of Object.entries(assets || {}))
      if (typeof value === 'string' ? value.length > 0 : value != null && value !== '') next[key] = value
  }
  const db = await openDb()
  centralAssertNoLeftover(typeof localStorage !== 'undefined' ? localStorage : null, '主题素材写入')
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(next, ASSETS_KEY)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
  // 合并保存不等于界面已读到全部已存字段：只有原本已成功读过、
  // 或已存本就为空时，本次保存后才算权威基线。
  if (!hasAssetValue(stored)) loadSucceeded = true
  stampCustomAssetsFingerprint(next)
  // 尾写复查闸（scan77 P2）：IDB 写入期间恢复可能开始，尾部删
  // legacy 键会删掉恢复刚落的旧副本/拼代；闸内跳过清理，下次
  // 保存再清（legacy 副本留着无害，读取以 IDB 为准）。
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(LEGACY_KEY)
      if (raw) {
        try { const parsed = JSON.parse(raw); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) preserveCorruptRaw(localStorage, LEGACY_KEY, raw) }
        catch { preserveCorruptRaw(localStorage, LEGACY_KEY, raw) }
      }
      centralRemove(localStorage,LEGACY_KEY)
    }
  } catch { /* 清理失败不影响保存 */ }
  return 'saved'
}

// 严格读取及写入：备份不能把读取失败误当作没有自定义素材。
export async function readStoredCustomAssets() {
  const db = await openDb()
  const value = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly'), req = tx.objectStore(STORE).get(ASSETS_KEY)
    req.onsuccess = () => resolve(req.result ?? null)
    req.onerror = () => reject(req.error || new Error('主题素材读取失败'))
    tx.onabort = () => reject(tx.error || new Error('主题素材读取失败'))
  })
  if (value !== null && (typeof value !== 'object' || Array.isArray(value)))
    throw new Error('主题素材数据损坏，已拒绝当作空素材处理')
  stampCustomAssetsFingerprint(value)
  return value
}
export async function writeStoredCustomAssets(value, { restoreBypass = false } = {}) {
  if (!restoreBypass)
    centralAssertNoLeftover(typeof localStorage !== 'undefined' ? localStorage : null, '主题素材写入')
  if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw new Error('主题素材备份无效')
  const db = await openDb()
  if (!restoreBypass) centralAssertNoLeftover(typeof localStorage !== 'undefined' ? localStorage : null, '主题素材写入')
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite'), store = tx.objectStore(STORE)
    if (value === null) store.delete(ASSETS_KEY); else store.put(value, ASSETS_KEY)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error || new Error('主题素材恢复失败'))
    tx.onabort = () => reject(tx.error || new Error('主题素材恢复失败'))
  })
  loadSucceeded = true
  stampCustomAssetsFingerprint(value)
}

// Independent theme pack record in the existing asset database.
const THEME_PACKS_KEY='themePacks'
export async function readStoredThemePacks(){
  const db=await openDb()
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,'readonly'),req=tx.objectStore(STORE).get(THEME_PACKS_KEY)
    tx.oncomplete=()=>resolve(req.result??null)
    tx.onabort=tx.onerror=()=>reject(tx.error||new Error('主题包读取失败'))
  })}finally{db.close()}
}
export async function updateStoredThemePacks(update){
  const storage=globalThis.localStorage
  const blocked=centralWriteError(storage,'主题包保存')
  if(blocked)throw blocked
  const db=await openDb()
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction(STORE,'readwrite'),store=tx.objectStore(STORE),req=store.get(THEME_PACKS_KEY)
    let next
    req.onsuccess=()=>{
      try{
        const blocked=centralWriteError(storage,'主题包保存')
        if(blocked)throw blocked
        next=update(req.result??null)
        store.put(next,THEME_PACKS_KEY)
      }catch(error){reject(error);tx.abort()}
    }
    tx.oncomplete=()=>resolve(next)
    tx.onabort=tx.onerror=()=>reject(tx.error||new Error('主题包保存失败，未覆盖旧包'))
  })}finally{db.close()}
}
