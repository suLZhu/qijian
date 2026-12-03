// The old scheduler still owns these rows. Editing presentation fields must
// never rebuild the row, alter its original trigger, or accept an owner change.
export function legacyTaskTextPatch(row, body) {
  const patch = {}
  for (const [field, limit, label] of [['title', 160, '名称'], ['prompt', 12000, '执行内容']]) {
    if (!Object.hasOwn(body, field)) continue
    const value = typeof body[field] === 'string' ? body[field].trim() : ''
    if (!value || value.length > limit) {
      const error = new Error(label + '不能为空且不得超过 ' + limit + ' 字')
      error.status = 400
      throw error
    }
    if (value !== row[field]) patch[field] = value
  }
  return patch
}
