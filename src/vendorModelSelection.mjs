// The fetched catalog and saved rows are independent of the selection, so a
// model (including a manually added one) never vanishes when unchecked.
export function visibleVendorModelIds(remoteIds, models, query) {
  const names = new Map(models.map(model => [model.id, model.name]))
  const normalize = value => value.normalize('NFKC').toLowerCase()
  const search = normalize(query.trim())
  return [...new Set([...remoteIds, ...names.keys()])]
    .filter(id => !search || normalize(id).includes(search) || normalize(names.get(id) || '').includes(search))
}

export function summarizeModelSelection(ids, isSelected) {
  const selected = ids.filter(isSelected).length
  return { selected, total: ids.length, all: ids.length > 0 && selected === ids.length }
}

// Functional state update: even two clicks queued before a render each read
// the result of the preceding click. Only touched IDs with actual edits remain.
export function changeModelSelection(edits, saved, ids, checked) {
  if (!ids.length) return edits
  const next = new Map(edits)
  const value = checked ?? !summarizeModelSelection(ids, id => edits.get(id) ?? saved.has(id)).all
  for (const id of ids) {
    if (value === saved.has(id)) next.delete(id)
    else next.set(id, value)
  }
  return next
}

export function applyVendorModelSelection(models, edits) {
  const byId = new Map(models.map(model => [model.id, model]))
  for (const [id, selected] of edits) {
    const model = byId.get(id)
    if (model && model.selected !== selected) {
      const { pausedSelection: _oldPause, ...fields } = model
      byId.set(id, { ...fields, selected, ...(!selected && { pausedSelection: true }) })
    } else if (!model && selected) {
      byId.set(id, { id, name: id, selected })
    }
  }
  return [...byId.values()]
}
