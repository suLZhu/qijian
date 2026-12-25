// 在本机和服务器之间恢复时转换记忆、密钥，保留当前连接模式。
import { LEGACY_MEMORY_KEY as MEMORY_KEY } from './memoryDatabase.mjs'
const KEY_KEY = 'ai-home.apiKey'
const BASE_KEY = 'ai-home.apiBaseOverride'
const validPerson = x => typeof x === 'string' && /^assistant-[a-zA-Z0-9-]{4,}$/.test(x) && x.length <= 64
const validId = x => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)
function parseObject(raw, fallback) {
  if (raw == null) return fallback
  try { return JSON.parse(raw) } catch { throw new Error('备份中的本机数据格式无效') }
}
export function backupStorageMode(payload, kind) {
  const mode = payload?.data?.storageMode
  if (mode === 'local' || mode === 'server') return mode
  const server = payload?.data?.server
  if (server && ['keys','memory','attachments','mcp'].some(key=>Object.hasOwn(server,key))) return 'server'
  if (['full','memory','models','mcp'].includes(kind)) return 'local'
  return ''
}
export function prepareBackupStorage(payload, kind, local, targetLocal) {
  const out = {...local}, sourceMode = backupStorageMode(payload, kind), targetMode = targetLocal ? 'local' : 'server'
  const crossMode = !!sourceMode && sourceMode !== targetMode
  const server = {...(payload?.data?.server || {})}
  if (!crossMode) return {local:out,server,crossMode}
  delete out[BASE_KEY]
  // 另一模式的内部快照不能覆盖刚恢复的会话与设置。
  delete out['ai-home.local.state']
  delete out['ai-home.local.stateUpdatedAt']
  if (kind === 'full' || kind === 'memory') {
    // core 键两模式同形随 local 走；旧本机条目与旧 server.memory
    // 合并进 LEGACY 段，恢复 transform 一次性迁入 core，不再写旧表。
    const own = parseObject(out[MEMORY_KEY], [])
    if (!Array.isArray(own)) throw new Error('本机记忆备份格式无效')
    const remote = server.memory ?? {}
    if (!remote || typeof remote !== 'object' || Array.isArray(remote)) throw new Error('服务器记忆备份格式无效')
    const rows = [...own]
    for (const [person, list] of Object.entries(remote)) {
      if (!validPerson(person) || !Array.isArray(list)) throw new Error('服务器记忆备份格式无效')
      for (const record of list) rows.push({ ...record, person })
    }
    if (rows.length) out[MEMORY_KEY] = JSON.stringify(rows)
    delete server.memory
  }
  if (kind === 'full' || kind === 'models') {
    const keys = parseObject(out[KEY_KEY], {})
    if (!keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('本机密钥备份格式无效')
    const remote = server.keys ?? {}
    if (!remote || typeof remote !== 'object' || Array.isArray(remote)) throw new Error('服务器密钥备份格式无效')
    for (const [person,key] of Object.entries({...keys,...remote})) if (!validPerson(person) || typeof key !== 'string' || key.length > 8192) throw new Error('备份密钥格式无效')
    if (targetLocal) out[KEY_KEY] = JSON.stringify({...keys,...remote})
    else server.keys = {...keys,...remote}
  }
  return {local:out,server,crossMode}
}
