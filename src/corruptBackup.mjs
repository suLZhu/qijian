// 损坏数据保留：读坏绝不当空覆盖。原文先抄到 <key>.corrupt-backup
// （二次损坏轮换 .prev），调用方据此禁止空写回、页面明示，等人工/
// 恢复处理。守卫口径（rescan P1-3）：
//   - 原文保留成功 → 照常落盘；
//   - 保留失败 + incoming 是空ish（空读派生）→ 拒绝，保住唯一原文；
//   - 保留失败 + incoming 带真实非空内容（用户重新配置）→ 照常落盘
//     不锁死，但诊断明示「原文未能保留已被新内容覆盖」，绝不谎报
//     已保留。诊断写 qijian.errorLog.v1（应用报错同通道，best-effort：
//     配额满时诊断本身也可能写不进，返回值 unpreservedOverwrite 供
//     调用方再明示）。
export const corruptBackupKey = key => key + '.corrupt-backup'
export const isCorruptBackupKey = key =>
  typeof key === 'string' && (key.endsWith('.corrupt-backup') || key.endsWith('.corrupt-backup.prev'))

const ERROR_LOG_KEY = 'qijian.errorLog.v1'
function noteCorruptDiagnostic(storage, message) {
  try {
    let log = []
    try { const parsed = JSON.parse(storage?.getItem(ERROR_LOG_KEY) || '[]'); if (Array.isArray(parsed)) log = parsed } catch { /* 诊断日志本身损坏就重建 */ }
    log.unshift({ at: Date.now(), source: '存储落盘', message: String(message).slice(0, 500) })
    storage?.setItem(ERROR_LOG_KEY, JSON.stringify(log.slice(0, 30)))
    return true
  } catch { return false }
}

// 详细版保留：{backupKey, preserved, prevPreserved}。
// preserved = 主槽现在就是这份原文；prevPreserved = 轮换时旧原文
// 成功挪进 .prev（无旧原文时为 true）。任一步写失败都如实返回
// false，不吞错谎报（rescan P2：.prev 轮换失败曾被吞仍覆盖主槽
// 且谎报保留成功）。
export function preserveCorruptRawDetailed(storage, key, raw) {
  const backupKey = corruptBackupKey(key)
  if (typeof raw !== 'string' || !raw) return { backupKey, preserved: true, prevPreserved: true }
  let existing
  try { existing = storage?.getItem(backupKey) } catch { return { backupKey, preserved: false, prevPreserved: false } }
  if (existing === raw) return { backupKey, preserved: true, prevPreserved: true }
  if (existing == null) {
    try { storage?.setItem(backupKey, raw) } catch { return { backupKey, preserved: false, prevPreserved: true } }
    let ok = false
    try { ok = storage?.getItem(backupKey) === raw } catch { ok = false }
    return { backupKey, preserved: ok, prevPreserved: true }
  }
  // 二次损坏轮换：旧原文先挪 .prev 并回读确认，成功才覆盖主槽；
  // .prev 写不进就停手——主槽旧原文和当前键新原文都原样保留，
  // 不为了留新原文毁掉旧原文。
  let prevPreserved = false
  try {
    storage?.setItem(backupKey + '.prev', existing)
    prevPreserved = storage?.getItem(backupKey + '.prev') === existing
  } catch { prevPreserved = false }
  if (!prevPreserved) return { backupKey, preserved: false, prevPreserved: false }
  try { storage?.setItem(backupKey, raw) } catch { return { backupKey, preserved: false, prevPreserved: true } }
  let ok = false
  try { ok = storage?.getItem(backupKey) === raw } catch { ok = false }
  return { backupKey, preserved: ok, prevPreserved: true }
}

export function preserveCorruptRaw(storage, key, raw) {
  return preserveCorruptRawDetailed(storage, key, raw).backupKey
}

// raw 为 null/空 = 无数据（非损坏）；解析出 null 同样按无数据
// （rescan P2：形状误判 null 为损坏弹诊断）；有内容但解析不出/
// 形状不对 = 损坏。
export function parseStoredJson(raw, validate) {
  if (raw == null || raw === '') return { status: 'empty', value: null }
  let value
  try { value = JSON.parse(raw) } catch { return { status: 'corrupt', value: null } }
  if (value === null) return { status: 'empty', value: null }
  if (validate && !validate(value)) return { status: 'corrupt', value: null }
  return { status: 'ok', value }
}

export function preserveCorruptRawOk(storage, key, raw) {
  if (typeof raw !== 'string' || !raw) return true
  return preserveCorruptRawDetailed(storage, key, raw).preserved
}
export function emptyishValue(value) {
  if (value == null || value === '') return true
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.values(value).every(emptyishValue)
  if (typeof value === 'string') {
    // 调用方可能传 JSON 序列化后的字符串（safeLocalSet 的 value）：
    // '[]'/'{}'/'null'/'""'/'{"a":[]}' 都是空读派生的空写，绝不能
    // 当「真实新内容」放行覆盖唯一原文（rescan P1-A 注入确认）。
    // 解析不出的普通文本、数字/布尔字符串是真实内容，不算空。
    const text = value.trim()
    if (!/^[[{"]/.test(text) && text !== 'null') return false
    try { return emptyishValue(JSON.parse(text)) } catch { return false }
  }
  return false
}
// 返回 {blocked, corrupt, preserved, unpreservedOverwrite?}：
// blocked=true 时调用方必须拒绝本次写（且明示，不得假成功）。
export function guardCorruptOverwrite(storage, key, incomingValue, validate) {
  let raw
  try { raw = storage?.getItem(key) } catch { return { blocked: false, corrupt: false } }
  if (typeof raw !== 'string' || !raw || isCorruptBackupKey(key))
    return { blocked: false, corrupt: false }
  const parsed = parseStoredJson(raw, validate)
  if (parsed.status !== 'corrupt') return { blocked: false, corrupt: false }
  const detail = preserveCorruptRawDetailed(storage, key, raw)
  if (detail.preserved) return { blocked: false, corrupt: true, preserved: true }
  if (emptyishValue(incomingValue))
    return { blocked: true, corrupt: true, preserved: false, prevPreserved: detail.prevPreserved }
  // 真实新内容不锁死：落盘放行，诊断明示原文未能保留。
  const diagnostic = '本机数据损坏（' + key + '）且原文无法保留到 ' + detail.backupKey +
    '（存储空间不足？），本次新内容已照常保存、损坏原文已被覆盖无法找回；请清理存储空间并从备份核对该项配置'
  const diagnosticWritten = noteCorruptDiagnostic(storage, diagnostic)
  return { blocked: false, corrupt: true, preserved: false, prevPreserved: detail.prevPreserved,
    unpreservedOverwrite: true, diagnostic, diagnosticWritten }
}
export function readStoredJsonGuarded(storage, key, fallback, validate) {
  let raw
  try { raw = storage?.getItem(key) } catch { return { value: fallback, corrupt: false, preserved: false } }
  const parsed = parseStoredJson(raw, validate)
  if (parsed.status === 'corrupt') {
    const detail = preserveCorruptRawDetailed(storage, key, raw)
    return { value: fallback, corrupt: true, preserved: detail.preserved }
  }
  return { value: parsed.status === 'empty' ? fallback : parsed.value, corrupt: false, preserved: false }
}
