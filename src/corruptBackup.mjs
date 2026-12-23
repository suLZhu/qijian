// 损坏数据保留：读坏绝不当空覆盖。原文先抄到 <key>.corrupt-backup
// （只写第一次，之后不覆盖已保留的原文），调用方据此禁止自动写回、
// 页面明示，等人工/恢复处理。
export const corruptBackupKey = key => key + '.corrupt-backup'

export function preserveCorruptRaw(storage, key, raw) {
  const backupKey = corruptBackupKey(key)
  if (typeof raw !== 'string' || !raw) return backupKey
  try {
    const existing = storage?.getItem(backupKey)
    if (existing == null) storage?.setItem(backupKey, raw)
    else if (existing !== raw) {
      // 二次损坏轮换（残留 P1）：旧原文挪 .prev，新原文进主槽，
      // 不再因旧备份常驻而丢第二次损坏原文。
      try { storage?.setItem(backupKey + '.prev', existing) } catch { /* prev 写不进保主槽 */ }
      storage?.setItem(backupKey, raw)
    }
  } catch { /* 备份键也写不进时仍禁止覆盖原文 */ }
  return backupKey
}

// raw 为 null/空 = 无数据（非损坏）；有内容但解析不出/形状不对 = 损坏。
export function parseStoredJson(raw, validate) {
  if (raw == null || raw === '') return { status: 'empty', value: null }
  let value
  try { value = JSON.parse(raw) } catch { return { status: 'corrupt', value: null } }
  if (validate && !validate(value)) return { status: 'corrupt', value: null }
  return { status: 'ok', value }
}

// 普通键损坏守卫（残留 P1）：vendors/subscriptions/MCP 等普通
// localStorage 键此前读坏回退空值、effect 首写把空值写回，原文
// 永久丢失。读侧发现损坏先保留原文；写侧覆盖损坏原文前同样保留，
// 保留失败且新值为空时拒绝写（不抹掉唯一原文），带真实新内容且
// 原文已保留时照常落盘（用户重新配置不被锁死）。
export function preserveCorruptRawOk(storage, key, raw) {
  if (typeof raw !== 'string' || !raw) return true
  try {
    preserveCorruptRaw(storage, key, raw)
    return storage?.getItem(corruptBackupKey(key)) === raw
  } catch { return false }
}
export function emptyishValue(value) {
  if (value == null || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.values(value).every(emptyishValue)
  return false
}
// 返回 {blocked, corrupt}：blocked=true 时调用方必须拒绝本次写。
export function guardCorruptOverwrite(storage, key, incomingValue, validate) {
  let raw
  try { raw = storage?.getItem(key) } catch { return { blocked: false, corrupt: false } }
  if (typeof raw !== 'string' || !raw || key.endsWith('.corrupt-backup'))
    return { blocked: false, corrupt: false }
  let corrupt = false
  try { const v = JSON.parse(raw); if (validate && !validate(v)) corrupt = true } catch { corrupt = true }
  if (!corrupt) return { blocked: false, corrupt: false }
  const preserved = preserveCorruptRawOk(storage, key, raw)
  return { blocked: !preserved, corrupt: true, preserved }
}
export function readStoredJsonGuarded(storage, key, fallback, validate) {
  let raw
  try { raw = storage?.getItem(key) } catch { return { value: fallback, corrupt: false } }
  const parsed = parseStoredJson(raw, validate)
  if (parsed.status === 'corrupt') {
    preserveCorruptRawOk(storage, key, raw)
    return { value: fallback, corrupt: true }
  }
  return { value: parsed.status === 'empty' ? fallback : parsed.value, corrupt: false }
}
