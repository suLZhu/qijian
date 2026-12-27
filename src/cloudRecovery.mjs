import {centralSet,centralRemove} from './centralWriteGate.mjs'
import {mergeCoreStates,mergeIdentityCards} from './memoryCore.mjs'
// 云端恢复链的纯决策层（第八阶段：数据安全）。
// 原则：有数据的一侧不能被空数据的一侧覆盖；不实现双向逐消息合并。
// App 启动流程 loadCloudState() 的每个分支都由 decideCloudLoadAction 判定，
// 覆盖前的本地备份由 shouldBackupBeforeApply + buildRecoveryBackup 决策。

// 覆盖前备份的 localStorage 键：云端优先恢复时，若本地存在云端没有的消息
// （典型是上次会话末尾保存失败的窗口），先把本地快照整体备份到这里再覆盖。
export const RECOVERY_BACKUP_KEY = 'ai-home.recoveryBackup.v1'

// HTTP 错误分类：401/403 是凭证问题（必须重新登录）；其余（网络断开、5xx、
// DNS 失败等）视为「云端暂不可用」——本地数据照常可用，云同步暂停等待重连。
export function classifyCloudLoadError(status) {
  return status === 401 || status === 403 ? 'auth' : 'network'
}

// conversations（Record<assistantId, Conversation[]>）里是否存在真实消息。
export function conversationsHaveData(convs) {
  if (!convs || typeof convs !== 'object') return false
  for (const key of Object.keys(convs)) {
    const list = convs[key]
    if (!Array.isArray(list)) continue
    if (list.some(c => c && Array.isArray(c.messages) && c.messages.length > 0)) return true
  }
  return false
}

// 全部助手的消息总数（备份差异判定用）。
export function countConversationMessages(convs) {
  if (!convs || typeof convs !== 'object') return 0
  let total = 0
  for (const key of Object.keys(convs)) {
    const list = convs[key]
    if (!Array.isArray(list)) continue
    for (const c of list) if (c && Array.isArray(c.messages)) total += c.messages.length
  }
  return total
}

// 启动决策：云端 GET /state 的结果 + 本地状态 → 唯一动作。
//   sign-out            凭证失效，回登录页（唯一允许打断进入的分支）
//   offline-keep-local  云端暂不可用：进入本地模式，cloudReady 保持 false，
//                       所有云写入路径被门控关闭，本地数据原样保留
//   apply-cloud         云端有快照：逐字段覆盖本地（云端优先，既有产品行为）
//   upload-local        云端无快照：把本机状态首次迁移上去
// 关键安全性质：cloudState 非空时永远不会返回 upload-local——
// 空本地/初始状态没有任何路径可以覆盖非空云端。
// 云端快照形状校验：核心字段只要出现就必须形状正确。损坏的云端
// 快照（截断/手改/服务端存了坏 payload 后被解析成怪形状）绝不能
// apply 后再被本地空状态保存覆盖上传，也绝不能当「无快照」走
// upload-local 把本机初始空状态盖上去抹掉云端原文。
const plainObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
export function cloudStateShapeValid(state) {
  if (!plainObject(state)) return false
  const objectFields = ['themePrefs', 'conversations', 'messages', 'activeConversationIds',
    'modelConfig', 'memory', 'memoryEntries', 'prompt', 'characters', 'userSettings',
    'worldbook', 'mcpConnections', 'bindings', 'chatPool', 'memoryCore', 'identityCard']
  for (const field of objectFields)
    if (Object.hasOwn(state, field) && state[field] != null && !plainObject(state[field])
      && !(['memory','memoryEntries'].includes(field) && Array.isArray(state[field]))) return false
  const arrayFields = ['assistants', 'worldEntries', 'projects', 'modelProfiles']
  for (const field of arrayFields)
    if (Object.hasOwn(state, field) && state[field] != null && !Array.isArray(state[field])
      && !(field === 'worldEntries' && plainObject(state[field]))) return false
  for (const field of ['conversations', 'messages'])
    if (plainObject(state[field]) && !Object.values(state[field]).every(row => Array.isArray(row))) return false
  // memoryEntries 真实形状 per-person map（值条目数组）或旧数组
  if (plainObject(state.memoryEntries) && !Object.values(state.memoryEntries).every(row => Array.isArray(row) || typeof row === 'string')) return false
  return true
}

// 云快照版本（接缝 P1-6）：本版写 version 3。未来版快照旧版
// apply 后会降级重存 version:3 抹掉新版语义——明示拒绝、保留
// 本机且关云写入，等升级栖间再同步，绝不降级重存。
export const CLOUD_SNAPSHOT_VERSION = 3
export function cloudSnapshotFutureVersion(state) {
  const version = plainObject(state) ? state.version : undefined
  return Number.isInteger(version) && version > CLOUD_SNAPSHOT_VERSION ? version : 0
}
export function cloudFutureVersionError(version) {
  const error = new Error('云端数据来自更新版本的栖间（快照版本 ' + version + '），当前版本无法读取，已保留本机数据且未上传覆盖云端；请先升级栖间再同步')
  error.code = 'CLOUD_SNAPSHOT_FUTURE_VERSION'
  return error
}

export function decideCloudLoadAction({ error, cloudState, _localHasData }) {
  if (error) return classifyCloudLoadError(error.status) === 'auth' ? 'sign-out' : 'offline-keep-local'
  if (cloudSnapshotFutureVersion(cloudState)) return 'future-version'
  // 云端明确无快照（null/undefined）：上传本机（新设备首次迁移 /
  // 服务器空）。空云端本来就没有可覆盖的数据，本机即使是初始空
  // 状态也无害。
  if (cloudState == null) return 'upload-local'
  // 云端有快照（哪怕只有主题配置）：走 apply-cloud，applySnapshot 逐字段
  // 「有才设」，缺 conversations/messages 的字段不会清掉本地对应部分。
  if (cloudStateShapeValid(cloudState)) return 'apply-cloud'
  // 云端快照损坏（非对象/核心字段形状坏）：当云端暂不可用处理——
  // 本地照常进入、cloudReady 保持 false、所有云写入门控关闭，
  // 绝不空上传覆盖云端损坏原文，等人工/服务端修复后重连。
  return 'offline-keep-local'
}

// 覆盖前备份判定：仅当本地有消息、且本地持有云端没有的内容时备份。
// 「本地消息更多」或「存在云端没有的会话」都算持有——宁可多备份，不静默丢。
export function shouldBackupBeforeApply(localConvs, cloudConvs) {
  if (!conversationsHaveData(localConvs)) return false
  for (const [person, localList] of Object.entries(localConvs || {})) {
    const cloudList = Array.isArray(cloudConvs?.[person]) ? cloudConvs[person] : []
    for (const conversation of Array.isArray(localList) ? localList : []) {
      if (!Array.isArray(conversation?.messages) || !conversation.messages.length) continue
      const counterpart = cloudList.find(c => c && c.id === conversation.id)
      if (!counterpart || !Array.isArray(counterpart.messages)) return true
      const cloudById = new Map(counterpart.messages.filter(m => m?.id).map(m => [m.id, m]))
      for (const message of conversation.messages) {
        if (!message?.id) return true
        const remote = cloudById.get(message.id)
        if (!remote) return true
        // 廉价字段比较代替逐条 JSON.stringify：启动时对全部历史逐条
        // 序列化两遍是主线程卡死/内存峰值的主因之一。内容或附件引用
        // 任一不同仍判定为「本地持有云端没有的」，宁可多备份。
        if (message.role !== remote.role || message.content !== remote.content) return true
        const localAtt = Array.isArray(message.attachments) ? message.attachments : []
        const remoteAtt = Array.isArray(remote.attachments) ? remote.attachments : []
        if (localAtt.length !== remoteAtt.length) return true
        for (let i = 0; i < localAtt.length; i++) {
          if ((localAtt[i]?.assetId || '') !== (remoteAtt[i]?.assetId || '')) return true
        }
      }
    }
  }
  return false
}

export function backupBeforeCloudApply(storage, localConvs, localActiveIds, cloudConvs, options = {}) {
  // 聊天专库双代已稳定时不再写整份 recoveryBackup 残余副本，
  // 并清掉存量那份；双代旧槽就是回退保险。未迁移时保留旧保险。
  if (options.storeStable) {
    try { centralRemove(storage,RECOVERY_BACKUP_KEY,{bypass:'restore'}) } catch { /* 下次再清 */ }
    return false
  }
  if (!shouldBackupBeforeApply(localConvs, cloudConvs)) return false
  try { centralSet(storage,RECOVERY_BACKUP_KEY, JSON.stringify(buildRecoveryBackup(localConvs, localActiveIds)),{bypass:'restore'}) }
  catch { throw new Error('本地聊天备份失败，已停止覆盖；请先释放空间后重试') }
  return true
}

// 打包本地备份（整体快照，不做裁剪）：恢复工具/人工取回时数据完整。
export function buildRecoveryBackup(localConvs, localActiveIds) {
  return {
    version: 1,
    backedUpAt: new Date().toISOString(),
    conversations: localConvs,
    activeConversationIds: localActiveIds || {},
  }
}

// Recover each owner's conversation list independently. An explicit empty list is authoritative.
export function restoreConversationLists({ conversations, messages }, previous = {}, now = new Date().toISOString()) {
  const lists = { ...previous }
  const entries = value => value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
  for (const [person, history] of entries(messages)) {
    if (!Array.isArray(history) || Array.isArray(conversations?.[person])) continue
    const id = person === 'assistant-yanweixi' ? 'legacy-yanweixi' : person === 'assistant-yanshuo' ? 'legacy-yanshu' : 'legacy-' + person
    lists[person] = [{ id, title: '旧聊天', messages: history, updatedAt: now }]
  }
  for (const [person, list] of entries(conversations)) {
    if (Array.isArray(list)) lists[person] = list
  }
  return lists
}

// 云端快照 → 各助手活跃会话 id（不存在则回退该助手第一个会话）。
export function pickActiveConversationIds(convs, activeIds) {
  const source = convs && typeof convs === 'object' ? convs : {}
  const ids = activeIds && typeof activeIds === 'object' ? activeIds : {}
  const result = {}
  for (const key of Object.keys(source)) {
    const list = Array.isArray(source[key]) ? source[key] : []
    result[key] = list.some(c => c && !c.archived && c.id === ids[key]) ? ids[key] : list.find(c => c && !c.archived)?.id || ''
  }
  return result
}

// 云端快照 → 各助手视图消息。用回退后的活跃 id 取消息，
// 保证视图与会话列表高亮一致（快照里 active id 失效时不再出现「空视图」）。
// 消息对象原样返回：message id / assetId / 稳定 URL 全部不改写。
export function pickActiveMessagesFromSnapshot(convs, activeIds) {
  const source = convs && typeof convs === 'object' ? convs : {}
  const picked = pickActiveConversationIds(source, activeIds)
  const result = {}
  for (const key of Object.keys(source)) {
    const list = Array.isArray(source[key]) ? source[key] : []
    const found = list.find(c => c && c.id === picked[key])
    result[key] = (found && Array.isArray(found.messages) ? found.messages : [])
  }
  return result
}

// 恢复后的本地快照只有确认上传成功后才能清掉待同步标记；失败或网络中断保留标记以便下次重试。
export async function syncRestoredSnapshot(storage, snapshot, send) {
  const response = await send(snapshot)
  if (!response.ok) throw new Error('HTTP ' + response.status)
  centralRemove(storage,'ai-home.restorePending',{bypass:'restore'})
}

// ---- 409 stale 三方合并（残留 P1-E）----
// 旧 mergeCloudIntoLocal 只并会话/消息 + 本机为空的集合，随后以新
// base 戳整包重存：另一设备改的 bindings/worldEntries/assistants/
// userSettings 等被本机旧值静默盖回。现以「上次同步快照」为 base
// 做三方合并：只本机改的留本机、只云端改的取云端、两边都改同一
// 条目以云端为准并记 conflicts 明示；删除同理（一边删、一边没动
// = 删除生效；一边删、一边改 = 改后版本保留）。无 base（旧会话）
// 时退化为并集 + 同条目云端胜，仍不回滚云端新字段。
// cloudWins（shrink 取消合并回云端）：本机删除/改动让位于云端，
// 但本机独有会话/消息仍并集保留，不丢新消息。
const deepEqual = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a), kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  return ka.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]))
}
const MISSING = Symbol('missing')
// 三方选一：返回胜出值或 MISSING（删除生效）。
function pick3(base, local, cloud, cloudWins, onConflict) {
  if (cloudWins) return cloud !== MISSING ? cloud : local
  if (deepEqual(local, cloud)) return local
  if (base === MISSING) {
    // 无共同祖先：两边都有且不同 = 冲突，云端（更新的 base）胜；
    // 只有一边有 = 新增，保留。
    if (local !== MISSING && cloud !== MISSING) { onConflict?.(); return cloud }
    return local !== MISSING ? local : cloud
  }
  const localChanged = !deepEqual(local, base)
  const cloudChanged = !deepEqual(cloud, base)
  if (localChanged && cloudChanged) {
    // 一边删除、一边修改：保留修改版，不让删除吞掉新内容。
    if (local === MISSING) return cloud
    if (cloud === MISSING) return local
    onConflict?.()
    return cloud
  }
  return localChanged ? local : cloud
}
const objOr = v => plainObject(v) ? v : {}
const arrOr = v => Array.isArray(v) ? v : []
// 子字段级三方合并（残留 P1-4）：会话 props/绑定/角色卡/条目等
// 对象此前整包选一——本机改 title、云端改 summary 时云端整包胜、
// 本机 title 静默丢且不记冲突。现逐子字段 pick3：各改各的都保留，
// 同一子字段双改云端胜并记冲突。删除子字段写同型空值墓碑
// （字符串 ''/数组 []/对象 {}），apply 的 normalize/默认值垫底
// 不会把旧值补回来；布尔/数字无安全空值则省略键。
function mergeObjectFields(base, local, cloud, cloudWins, onConflict, keepLocalOnlyOnCloudWins = false) {
  if (cloudWins) {
    // 会话 props 的 cloudWins 保留本机独有属性（既有语义）；其余
    // 对象整包以云端为准（shrink 取消恢复云端原值）。
    if (keepLocalOnlyOnCloudWins && plainObject(local) && plainObject(cloud)) return { ...local, ...cloud }
    return cloud !== MISSING ? cloud : local
  }
  if (local === MISSING || cloud === MISSING)
    return pick3(base, local, cloud, cloudWins, onConflict)
  if (!plainObject(local) || !plainObject(cloud))
    return pick3(base, local, cloud, cloudWins, onConflict)
  const b = plainObject(base) ? base : {}
  const out = {}
  for (const key of new Set([...Object.keys(b), ...Object.keys(local), ...Object.keys(cloud)])) {
    const picked = pick3(
      Object.hasOwn(b, key) ? b[key] : MISSING,
      Object.hasOwn(local, key) ? local[key] : MISSING,
      Object.hasOwn(cloud, key) ? cloud[key] : MISSING,
      cloudWins, onConflict)
    if (picked !== MISSING) { out[key] = picked; continue }
    const baseValue = b[key]
    if (typeof baseValue === 'string') out[key] = ''
    else if (Array.isArray(baseValue)) out[key] = []
    else if (plainObject(baseValue)) out[key] = {}
  }
  return out
}
// 按 id 合并数组条目（assistants/worldEntries/projects/modelProfiles
// 与每人 memoryEntries/mcpConnections、会话列表）。
function mergeById(baseList, localList, cloudList, cloudWins, onConflict, mergeItem) {
  const index = list => {
    const map = new Map(), loose = []
    for (const item of arrOr(list)) {
      if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) map.set(item.id, item)
      else loose.push(item)
    }
    return { map, loose }
  }
  const b = index(baseList), l = index(localList), c = index(cloudList)
  const out = []
  const seen = new Set()
  // 顺序：本机顺序优先，云端独有条目按云端顺序补尾。
  for (const item of arrOr(localList)) {
    const id = item && typeof item === 'object' ? item.id : null
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id)
    const picked = mergeItem
      ? mergeItem(b.map.get(id) ?? MISSING, item, c.map.get(id) ?? MISSING)
      : mergeObjectFields(b.map.get(id) ?? MISSING, item, c.map.get(id) ?? MISSING, cloudWins, onConflict)
    if (picked !== MISSING) out.push(picked)
  }
  for (const item of arrOr(cloudList)) {
    const id = item && typeof item === 'object' ? item.id : null
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id)
    const picked = mergeItem
      ? mergeItem(b.map.get(id) ?? MISSING, MISSING, item)
      : mergeObjectFields(b.map.get(id) ?? MISSING, MISSING, item, cloudWins, onConflict)
    if (picked !== MISSING) out.push(picked)
  }
  // 无 id 条目无法逐条对齐：整组三方选一（云端胜冲突），不静默丢。
  if (b.loose.length || l.loose.length || c.loose.length) {
    const picked = pick3(b.loose.length ? b.loose : MISSING, l.loose.length ? l.loose : MISSING,
      c.loose.length ? c.loose : MISSING, cloudWins, onConflict)
    if (picked !== MISSING) out.push(...picked)
  }
  return out
}
// 按键合并 map（memory/prompt/worldbook/bindings/characters/
// modelConfig/userSettings/activeConversationIds/themePrefs/chatPool）。
// 删除生效的键写字段空值墓碑：applySnapshot 是 {...previous,...data}
// 合并语义，缺键会被本机旧值复活，空值才能真正盖掉。
function mergeMap(baseMap, localMap, cloudMap, cloudWins, onConflict, emptyValue) {
  const b = objOr(baseMap), l = objOr(localMap), c = objOr(cloudMap)
  const out = {}
  for (const key of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(c)])) {
    const picked = mergeObjectFields(
      Object.hasOwn(b, key) ? b[key] : MISSING,
      Object.hasOwn(l, key) ? l[key] : MISSING,
      Object.hasOwn(c, key) ? c[key] : MISSING,
      cloudWins, onConflict)
    if (picked === MISSING) {
      const empty = emptyValue(key)
      // undefined 墓碑 = 省略键（themePrefs apply 时以默认值垫底）。
      if (empty !== undefined) out[key] = empty
    } else out[key] = picked
  }
  return out
}
const messageKey = m => (m && typeof m === 'object' && m.id) ? 'id:' + m.id : 'at:' + ((m?.at || '') + '|' + (m?.content || ''))
function mergeConversation(base, local, cloud, cloudWins, onConflict) {
  if (local === MISSING || cloud === MISSING)
    return pick3(base, local, cloud, cloudWins, onConflict)
  if (!cloudWins && base !== MISSING) {
    if (deepEqual(local, base)) return cloud
    if (deepEqual(cloud, base)) return local
  }
  // 两边都动过同一会话：消息按 id 并集（同 id 子字段三方合并），
  // 会话属性（标题/摘要等）逐子字段三方合并，各改各的都保留，
  // 同一属性双改云端胜并记冲突（残留 P1-4）。
  const baseMsgs = new Map(arrOr(base?.messages).map(m => [messageKey(m), m]))
  const cloudMsgs = new Map(arrOr(cloud.messages).map(m => [messageKey(m), m]))
  const messages = []
  const seen = new Set()
  for (const m of arrOr(local.messages)) {
    const k = messageKey(m)
    if (seen.has(k)) continue
    seen.add(k)
    const picked = mergeObjectFields(baseMsgs.get(k) ?? MISSING, m, cloudMsgs.get(k) ?? MISSING, cloudWins, onConflict)
    if (picked !== MISSING) messages.push(picked)
  }
  for (const m of arrOr(cloud.messages)) {
    const k = messageKey(m)
    if (seen.has(k)) continue
    seen.add(k)
    const picked = mergeObjectFields(baseMsgs.get(k) ?? MISSING, MISSING, m, cloudWins, onConflict)
    if (picked !== MISSING) messages.push(picked)
  }
  messages.sort((x, y) => (Date.parse(x?.at || '') || 0) - (Date.parse(y?.at || '') || 0))
  const { messages: _bm, ...baseProps } = base && typeof base === 'object' ? base : {}
  const { messages: _lm, ...localProps } = local
  const { messages: _cm, ...cloudProps } = cloud
  const props = mergeObjectFields(base === MISSING ? MISSING : baseProps, localProps, cloudProps, cloudWins, onConflict, true)
  return { ...props, messages }
}
// 同一个会话合并口径用于云端三方合并与备份无共同祖先并集。
export function mergeConversationMaps(base, local, incoming, incomingWins = false, onConflict) {
  const result = {}
  for (const person of new Set([...Object.keys(objOr(base)), ...Object.keys(objOr(local)), ...Object.keys(objOr(incoming))])) {
    result[person] = mergeById(objOr(base)[person], objOr(local)[person], objOr(incoming)[person],
      incomingWins, onConflict, (bv, lv, cv) => mergeConversation(bv, lv, cv, incomingWins, onConflict))
  }
  return result
}
const normalizeWorldEntries = v => Array.isArray(v) ? v
  : Object.entries(objOr(v)).flatMap(([person, list]) => arrOr(list).map(e => ({ ...e, boundCharacters: [person] })))
export function mergeCloudSnapshot({ base, local, cloud, cloudWins = false } = {}) {
  const b = plainObject(base) ? base : {}
  const l = plainObject(local) ? local : {}
  const c = plainObject(cloud) ? cloud : {}
  const conflicts = []
  const mark = field => () => { if (!conflicts.includes(field)) conflicts.push(field) }
  const state = {}
  // 会话：逐人逐会话三方合并；人键取三边并集，删光写 [] 墓碑
  // （restoreConversationLists 以 previous 为底，缺键会复活旧列表）。
  state.conversations = mergeConversationMaps(b.conversations, l.conversations, c.conversations, cloudWins, mark('conversations'))
  state.activeConversationIds = mergeMap(b.activeConversationIds, l.activeConversationIds, c.activeConversationIds, cloudWins, mark('activeConversationIds'), () => '')
  state.messages = pickActiveMessagesFromSnapshot(state.conversations, state.activeConversationIds)
  for (const field of ['assistants', 'projects', 'modelProfiles'])
    state[field] = mergeById(b[field], l[field], c[field], cloudWins, mark(field))
  state.worldEntries = mergeById(normalizeWorldEntries(b.worldEntries), normalizeWorldEntries(l.worldEntries), normalizeWorldEntries(c.worldEntries), cloudWins, mark('worldEntries'))
  // 旧 memoryEntries 数组形状先归一成 per-person map 再合并，不丢
  const entriesMap = value => {
    if (Array.isArray(value)) {
      const out = {}
      for (const row of value) {
        const person = row?.person || row?.assistantId || 'assistant-unknown'
        ;(out[person] ||= []).push(row)
      }
      return out
    }
    return objOr(value)
  }
  for (const field of ['memoryEntries', 'mcpConnections']) {
    const bm = field === 'memoryEntries' ? entriesMap(b[field]) : objOr(b[field])
    const lm = field === 'memoryEntries' ? entriesMap(l[field]) : objOr(l[field])
    const cm = field === 'memoryEntries' ? entriesMap(c[field]) : objOr(c[field])
    const persons = new Set([...Object.keys(bm), ...Object.keys(lm), ...Object.keys(cm)])
    state[field] = {}
    for (const person of persons)
      state[field][person] = mergeById(bm[person], lm[person], cm[person], cloudWins, mark(field))
  }
  const empties = {
    memory: () => '', prompt: () => '', worldbook: () => '',
    bindings: () => ({ modelProfileId: '', keyId: '' }),
    characters: () => ({ name: '', avatar: '', description: '', definition: '', greeting: '', language: '', tags: [], notes: '', temperature: '' }),
    modelConfig: () => ({ endpoint: '', model: '', inputPrice: '', outputPrice: '', cachedInputPrice: '', usdToCny: '7.2' }),
    userSettings: () => ({ callName: '', userName: '', pronoun: '', identity: '', relationship: '', preferences: '', notes: '', avatar: '' }),
    themePrefs: () => undefined, chatPool: () => null,
  }
  for (const field of ['memory', 'prompt', 'worldbook', 'bindings', 'characters', 'modelConfig', 'userSettings', 'themePrefs', 'chatPool']) {
    // memory 数组形状归一成 map（person→条目数组），map 形状原样逐人合并
    const norm = v => field === 'memory' && Array.isArray(v) ? entriesMap(v) : v
    state[field] = mergeMap(norm(b[field]), norm(l[field]), norm(c[field]), cloudWins, mark(field), empties[field])
  }
  // core/身份卡：并集合并（墓碑优先、L3 不降级），不走三方选一丢记录
  state.memoryCore = {}
  for (const person of new Set([...Object.keys(objOr(l.memoryCore)), ...Object.keys(objOr(c.memoryCore))]))
    state.memoryCore[person] = mergeCoreStates(objOr(l.memoryCore)[person], objOr(c.memoryCore)[person])
  if (plainObject(l.identityCard) || plainObject(c.identityCard))
    state.identityCard = mergeIdentityCards(plainObject(l.identityCard) ? l.identityCard : null, plainObject(c.identityCard) ? c.identityCard : null).card
  for (const field of ['timeZone', 'version']) {
    const picked = pick3(
      Object.hasOwn(b, field) ? b[field] : MISSING,
      Object.hasOwn(l, field) ? l[field] : MISSING,
      Object.hasOwn(c, field) ? c[field] : MISSING,
      cloudWins, mark(field))
    if (picked !== MISSING) state[field] = picked
  }
  // 未知字段（前向兼容）：对象值子字段三方合并、其余整值选一，
  // 不丢云端新字段；App 侧以 extras 保留重存（残留 P1-4）。
  const known = new Set([...Object.keys(state), 'conversations', 'messages'])
  for (const field of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(c)])) {
    if (known.has(field) || field === '__proto__' || field === 'constructor' || field === 'prototype') continue
    const picked = mergeObjectFields(
      Object.hasOwn(b, field) ? b[field] : MISSING,
      Object.hasOwn(l, field) ? l[field] : MISSING,
      Object.hasOwn(c, field) ? c[field] : MISSING,
      cloudWins, mark(field))
    if (picked !== MISSING) state[field] = picked
  }
  return { state, conflicts }
}
