// 备份完整性清单：每段数据（local/server/indexed/…）记字节数与 SHA-256，
// 恢复前逐段重算比对，文件被截断/改动就拒绝恢复，不拿坏备份覆盖好数据。
// 旧备份没有清单：放行但标 legacy，恢复确认里如实说明未校验。

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort()
  return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}

async function sha256Hex(text) {
  if (!globalThis.crypto?.subtle) throw new Error('当前环境无法计算备份校验和')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('')
}

async function sectionDigest(value) {
  const text = canonicalJson(value ?? null)
  return { bytes: new TextEncoder().encode(text).length, sha256: await sha256Hex(text) }
}

export async function attachBackupManifest(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {}
  const sections = {}
  for (const [name, value] of Object.entries(data)) {
    if (value === undefined) continue
    sections[name] = await sectionDigest(value)
    if (value && typeof value === 'object' && !Array.isArray(value)) sections[name].keys = Object.keys(value).length
  }
  payload.manifest = {
    algorithm: 'sha256',
    kind: payload.kind,
    exportedAt: payload.exportedAt,
    sections,
    totalBytes: Object.values(sections).reduce((sum, section) => sum + section.bytes, 0),
  }
  return payload
}

// 返回 {verified:true} 或 {verified:false, legacy:true}；清单存在但对不上直接抛错。
export async function verifyBackupManifest(payload) {
  const manifest = payload?.manifest
  if (!manifest) return { verified: false, legacy: true }
  if (manifest.algorithm !== 'sha256' || !manifest.sections || typeof manifest.sections !== 'object') {
    throw new Error('备份完整性清单格式无效，未恢复')
  }
  if (manifest.kind !== payload.kind) throw new Error('备份完整性清单与备份类型不符，未恢复')
  const data = payload.data && typeof payload.data === 'object' ? payload.data : {}
  const names = Object.keys(data).filter(name => data[name] !== undefined)
  const listed = Object.keys(manifest.sections)
  if (names.length !== listed.length || names.some(name => !listed.includes(name))) {
    throw new Error('备份内容与完整性清单不一致（段落缺失或多出），未恢复')
  }
  for (const name of names) {
    const expected = manifest.sections[name]
    const actual = await sectionDigest(data[name])
    if (expected.bytes !== actual.bytes || expected.sha256 !== actual.sha256) {
      throw new Error('备份完整性校验失败：「' + name + '」段与清单不一致，文件可能已损坏，未恢复')
    }
  }
  return { verified: true, legacy: false, sections: listed.length, totalBytes: manifest.totalBytes }
}
