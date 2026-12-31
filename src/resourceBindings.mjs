// 资源库绑定层：设置区管「有哪些」，聊天窗口管「哪个助手用哪个」。
// 纯函数、无 React / DOM 依赖，便于 node --test 直接覆盖。
// 兼容原则：旧快照没有 modelProfiles / bindings 时，行为与改造前完全一致。

export function emptyBinding() {
  return { modelProfileId: '', keyId: '' }
}

// 旧勾选池仅作快照兼容，正式世界书走条目绑定：MCP 绑定真源是 /api/mcp/bindings，
// 旧 chatPool.mcpIds 死轨已删（读入丢弃）。null = 未配置默认全可见。
export function normalizePool(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}
  return {
    worldIds: Array.isArray(o.worldIds) ? o.worldIds.filter((x) => typeof x === 'string') : null,
  }
}

export function normalizeProfiles(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && p.id)
    .map((p) => ({
      id: p.id,
      name: String(p.name || '').trim() || '未命名模型',
      endpoint: String(p.endpoint || '').trim(),
      model: String(p.model || '').trim(),
      // 供应商中心勾选出来的模型带分组名，聊天窗口按名称分类显示；旧数据缺字段时为空串。
      vendor: String(p.vendor ?? ''),
      vendorId: String(p.vendorId ?? ''),
      inputPrice: String(p.inputPrice ?? ''),
      outputPrice: String(p.outputPrice ?? ''),
      cachedInputPrice: String(p.cachedInputPrice ?? ''),
      usdToCny: String(p.usdToCny ?? '7.2'),
    }))
}

export function restoreModelConfigs(saved, people, previous = {}) {
  const blank = { endpoint: '', model: '', inputPrice: '', outputPrice: '', cachedInputPrice: '', usdToCny: '7.2' }
  const shared = typeof saved?.endpoint === 'string' ? saved : null
  const keyed = !shared && saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
  const ids = new Set([...people, ...Object.keys(previous), ...Object.keys(keyed)])
  return Object.fromEntries([...ids].map(id => {
    const config = shared ?? keyed[id]
    return [id, config && typeof config === 'object' && !Array.isArray(config)
      ? { ...blank, ...config }
      : previous[id] ?? { ...blank }]
  }))
}

export function normalizeBindings(raw, people) {
  const out = {}
  for (const id of Array.isArray(people) ? people : []) {
    const v = raw && typeof raw === 'object' ? raw[id] : null
    out[id] = {
      modelProfileId: v && typeof v.modelProfileId === 'string' ? v.modelProfileId : '',
      // 多 KEY：助手选用供应商里的哪一把 Key；空串 = 回退旧的「每助手一份」Key。
      keyId: v && typeof v.keyId === 'string' ? v.keyId : '',
    }
  }
  return out
}

// 聊天请求用哪套模型：优先助手绑定的全局预设；未绑定或预设已删除则回退旧的 modelConfig[person]。
export function resolveModelConfig(profileId, profiles, fallback, vendors = []) {
  const found = normalizeProfiles(profiles).find((p) => p.id === profileId)
  // A saved catalog opt-out removes this model from new picks, but does
  // not switch an assistant that was already bound to this vendor and ID.
  if (!found && profileId?.startsWith('vendor:')) {
    for (const vendor of vendors) {
      const prefix = 'vendor:' + vendor.id + ':'
      if (vendor.enabled === false || vendor.hidden || vendor.usage === 'function' || !profileId.startsWith(prefix)) continue
      const id = profileId.slice(prefix.length)
      if (vendor.models.some(model => model.id === id && !model.selected && model.pausedSelection === true)) {
        return { endpoint: vendor.endpoint, model: id, vendor: vendor.name, vendorId: vendor.id }
      }
    }
  }
  // 显示名绝不能当请求 model id：预设缺 model 时回退旧配置，而不是拿 name 顶替。
  if (!found || !found.model.trim()) return fallback
  return {
    endpoint: found.endpoint,
    model: found.model,
    vendor: found.vendor,
    vendorId: found.vendorId,
    inputPrice: found.inputPrice,
    outputPrice: found.outputPrice,
    cachedInputPrice: found.cachedInputPrice,
    usdToCny: found.usdToCny,
  }
}

// 世界书的绑定真源仍是 worldEntries[].boundCharacters（原本就是全局池 + 每条目绑定）。
export function isWorldEntryBound(entry, person) {
  return !!(entry && Array.isArray(entry.boundCharacters) && entry.boundCharacters.includes(person))
}

export function toggleWorldEntryBinding(entries, person, entryId, checked) {
  return (Array.isArray(entries) ? entries : []).map((e) => {
    if (e.id !== entryId) return e
    const bound = Array.isArray(e.boundCharacters) ? e.boundCharacters : []
    return {
      ...e,
      boundCharacters: checked
        ? [...bound.filter((x) => x !== person), person]
        : bound.filter((x) => x !== person),
    }
  })
}

// 旧三件套回退明示（并13 + 复扫 P1-3）：绑定失效/没绑定悄悄用旧
// modelConfig/旧 Key 是最难查的「删了还在烧」。返回一句人话或空串，
// 调用方必须聊天可见地告诉顾惟（旧配置在 设置→中转 可清理）。
export function legacyFallbackNotice({ profileId = '', profiles = [], keyId = '', vendors = [], fallback = null, fallbackKey = '', vendorId = '' } = {}) {
  const notes = []
  const found = normalizeProfiles(profiles).find(p => p.id === profileId)
  // pausedSelection 重构出的模型不是旧配置，不误报。
  let pausedAlive = false
  if (!found && profileId?.startsWith('vendor:')) {
    for (const vendor of vendors || []) {
      const prefix = 'vendor:' + vendor.id + ':'
      if (!profileId.startsWith(prefix)) continue
      const id = profileId.slice(prefix.length)
      if (vendor.enabled !== false && !vendor.hidden && vendor.usage !== 'function'
        && (vendor.models || []).some(m => m.id === id && !m.selected && m.pausedSelection === true))
        pausedAlive = true
    }
  }
  if (!pausedAlive && (!found || !found.model.trim()) && (fallback?.endpoint || fallback?.model))
    notes.push((profileId ? '绑定的模型已不存在' : '还没绑定聊天模型')
      + '，本轮用了旧配置「' + (fallback.model || fallback.endpoint) + '」')
  const fbKey = String(fallbackKey || '').trim()
  if (fbKey) {
    const boundKeyAlive = !!keyId && (vendors || []).some(v => v.keys?.some(k => k.id === keyId))
    const owner = (vendors || []).find(v => v.id === vendorId)
    const sameAsOwnerKey = !!owner?.keys?.some(k => String(k?.value || '').trim() === fbKey)
    const belongsElsewhere = (vendors || []).some(v => v?.id !== vendorId
      && v?.keys?.some(k => String(k?.value || '').trim() === fbKey))
    // 旧 Key 真会进候选（排最后）才明示；与供应商 Key 同值或属于
    // 别家（候选里会被排除）不误报。
    if (!sameAsOwnerKey && !belongsElsewhere) {
      if (keyId && !boundKeyAlive)
        notes.push('绑定的 Key 已不存在，本轮用了旧的按助手 Key')
      else if (owner)
        notes.push((owner.keys || []).some(k => String(k?.value || '').trim())
          ? '旧的按助手 Key 也在候选里排最后，供应商的 Key 都失败会用它'
          : '本轮用了旧的按助手 Key（供应商里没填 Key）')
    }
  }
  return notes.join('；')
}
