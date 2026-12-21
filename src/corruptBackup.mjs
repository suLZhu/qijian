// 损坏数据保留：读坏绝不当空覆盖。原文先抄到 <key>.corrupt-backup
// （只写第一次，之后不覆盖已保留的原文），调用方据此禁止自动写回、
// 页面明示，等人工/恢复处理。
export const corruptBackupKey = key => key + '.corrupt-backup'

export function preserveCorruptRaw(storage, key, raw) {
  const backupKey = corruptBackupKey(key)
  if (typeof raw !== 'string' || !raw) return backupKey
  try {
    if (storage?.getItem(backupKey) == null) storage?.setItem(backupKey, raw)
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
