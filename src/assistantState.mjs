// 状态按稳定助手 ID 保存；保留列表外已有键，避免加载后自动保存时丢失数据。
export function assistantStateIds(assistants, ...sources) {
  const ids = new Set()
  for (const item of Array.isArray(assistants) ? assistants : []) {
    const id = typeof item === 'string' ? item : item?.id
    if (typeof id === 'string' && id) ids.add(id)
  }
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    for (const id of Object.keys(source)) if (id) ids.add(id)
  }
  return [...ids]
}
export function assistantStateMap(assistants, source, fallback, valid = () => true) {
  const data = source && typeof source === 'object' && !Array.isArray(source) ? source : {}
  return Object.fromEntries(assistantStateIds(assistants, data).map(id => [id, valid(data[id]) ? data[id] : fallback()]))
}
