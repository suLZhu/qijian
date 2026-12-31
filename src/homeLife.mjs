// 冰箱贴 + 栖间邮局 + 收藏柜（统一数字物品）（2026-12-30 顾惟拍板整批）。
//
// 三件共用一个重键 ai-home.homeLife.v1、同一套物品模型：
// - 冰箱贴是三人共享留言墙：自由摆放/拖动/旋转/大小/纸色，文字/图片/
//   手绘/贴纸都能贴，可在别人便签上追加，可定时出现、固定、揭下进
//   「已揭下」抽屉（不销毁、可翻看搜索贴回，永久删除单独确认进回收站）。
//   撤下：作者撤自己的；顾惟可撤任何一张但留痕；助手不能撤另一位的。
//   固定便签撤下要多一步确认。贴便签不弹窗、不催已读、夜里也能贴，
//   不设配额与字数限制。
// - 邮局：普通信/未来信/明信片/包裹，信纸/信封/邮票/火漆样式真生效；
//   未寄出信是每人自己的私人抽屉（另一位和顾惟默认看不见，工具层按
//   身份隔离）；写完封存、封存后送达前谁都打不开也改不了（作者也
//   一样），内容是封存当时写定的，绝不送达日临时生成；到日子图标
//   亮小圆点，不弹窗不催已读。纪念邮册按收到过的邮票自动成册。
// - 收藏柜：统一数字物品，可创建/持有/赠送/收藏/展示且有来历
//   （谁做的/哪天/持有人/附言/历次转手）；明信片可收进柜、包裹里
//   的物品送达即真转手，小游戏纪念品/礼物走同一套。私人物品隔离，
//   分享单件才可见（只读）。
// 三处开局全空，不预填任何便签/信/物品。
//
// 落盘同糖果柜口径：重键 spill IndexedDB、损坏标 broken 原文保留
// 禁止写回、save 查返回值不假成功。身份只认调用方绑定的 actorId
// （助手 id 或 'user'），args 里带的 authorId/ownerId 一律不信。

export const HOME_LIFE_KEY = 'ai-home.homeLife.v1'
export const HOME_LIFE_UPDATED = 'qijian:home-life-updated'
export const USER_ACTOR = 'user'

export const NOTE_KINDS = ['text', 'image', 'drawing', 'sticker']
export const NOTE_PAPERS = ['#fdf3d8', '#dcead9', '#d9e6f2', '#f6dde0', '#efe6f7', '#fdeeda', '#ffffff', '#f3ead9']
export const LETTER_KINDS = ['letter', 'future', 'postcard', 'parcel']
export const LETTER_KIND_LABELS = { letter: '普通信', future: '未来信', postcard: '明信片', parcel: '包裹' }
export const PAPER_STYLES = ['素纸', '横线', '方格', '花边', '星空', '海浪', '牛皮纸', '洒金']
export const ENVELOPE_STYLES = ['米白', '牛皮', '浅蓝', '浅粉', '浅绿', '深蓝', '条纹航空']
export const STAMP_STYLES = ['三角梅', '铃兰', '月亮', '小鱼', '邮筒', '星星', '山茶', '风筝']
export const WAX_STYLES = ['无火漆', '红蜡', '金蜡', '蓝蜡', '绿蜡', '粉蜡']
export const ITEM_KINDS = ['gift', 'souvenir', 'postcard', 'letter', 'parcel', 'game', 'other']
export const ITEM_KIND_LABELS = {
  gift: '礼物', souvenir: '纪念品', postcard: '明信片', letter: '信件',
  parcel: '包裹里的东西', game: '小游戏纪念品', other: '小物',
}
// 三人默认笔迹色不同（顾惟棕、第一位助手青绿、第二位梅紫），可改。
export const DEFAULT_INKS = ['#8a5a3b', '#2e7d6b', '#8e4a7a']

const str = (value, max = 20000) => typeof value === 'string' ? value.slice(0, max) : ''
const trimmed = (value, max = 200) => str(value, max).trim()
const isoOrNull = value => {
  if (typeof value !== 'string' || !value) return null
  const at = Date.parse(value)
  return Number.isFinite(at) ? new Date(at).toISOString() : null
}
const num = (value, fallback = 0) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
const clamp = (value, low, high) => Math.min(high, Math.max(low, value))
const color = value => {
  const text = trimmed(value, 32)
  return /^#[0-9a-fA-F]{3,8}$/.test(text) ? text : ''
}
const imageValue = value => {
  const text = str(value, 2_100_000).trim()
  if (!text) return ''
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(text)) return text
  if (/^https:\/\/[^\s"'<>]+$/.test(text) && text.length <= 2000) return text
  return ''
}
let idCounter = 0
export const homeId = prefix =>
  prefix + '-' + Date.now().toString(36) + '-' + (++idCounter).toString(36) +
  Math.random().toString(36).slice(2, 8)

export function emptyHomeLifeState() {
  return { version: 1, notes: [], letters: [], items: [], ink: {}, purgedIds: [] }
}

function cleanAppend(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  const text = str(raw.text)
  if (!text.trim()) return null
  return {
    id: raw.id.slice(0, 80),
    authorId: trimmed(raw.authorId, 80), authorName: trimmed(raw.authorName, 60),
    text, inkColor: color(raw.inkColor), at: isoOrNull(raw.at) || new Date().toISOString(),
  }
}
function cleanNote(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return {
    id: raw.id.slice(0, 80),
    authorId: trimmed(raw.authorId, 80), authorName: trimmed(raw.authorName, 60),
    kind: NOTE_KINDS.includes(raw.kind) ? raw.kind : 'text',
    text: str(raw.text), image: imageValue(raw.image),
    sticker: trimmed(raw.sticker, 40),
    paperColor: color(raw.paperColor) || NOTE_PAPERS[0],
    inkColor: color(raw.inkColor),
    x: clamp(num(raw.x, 8), 0, 92), y: clamp(num(raw.y, 8), 0, 92),
    width: clamp(num(raw.width, 150), 70, 320),
    rotation: clamp(num(raw.rotation, 0), -45, 45),
    z: num(raw.z, 0),
    pinned: raw.pinned === true,
    appearAt: isoOrNull(raw.appearAt),
    archivedAt: isoOrNull(raw.archivedAt),
    removedBy: trimmed(raw.removedBy, 80), removedByName: trimmed(raw.removedByName, 60),
    trashedAt: isoOrNull(raw.trashedAt),
    appends: (Array.isArray(raw.appends) ? raw.appends : []).map(cleanAppend).filter(Boolean),
    createdAt: isoOrNull(raw.createdAt) || new Date().toISOString(),
    updatedAt: isoOrNull(raw.updatedAt) || isoOrNull(raw.createdAt) || new Date().toISOString(),
  }
}
function cleanStyle(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    paper: PAPER_STYLES.includes(src.paper) ? src.paper : PAPER_STYLES[0],
    envelope: ENVELOPE_STYLES.includes(src.envelope) ? src.envelope : ENVELOPE_STYLES[0],
    stamp: STAMP_STYLES.includes(src.stamp) ? src.stamp : STAMP_STYLES[0],
    wax: WAX_STYLES.includes(src.wax) ? src.wax : WAX_STYLES[0],
  }
}
// 草稿的预约与封存后的送达同一 ISO 时刻，不另建日历或排程字段。
function requireFutureDelivery(value, now) {
  const deliverAt = isoOrNull(value)
  if (!deliverAt) throw Error('未来信需要 deliverAt 送达日期和时间（ISO）')
  if (Date.parse(deliverAt) <= now.getTime()) throw Error('送达时间要在将来')
  return deliverAt
}
function cleanLetter(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  const status = ['draft', 'sealed', 'delivered'].includes(raw.status) ? raw.status : 'draft'
  return {
    id: raw.id.slice(0, 80),
    kind: LETTER_KINDS.includes(raw.kind) ? raw.kind : 'letter',
    fromId: trimmed(raw.fromId, 80), fromName: trimmed(raw.fromName, 60),
    toId: trimmed(raw.toId, 80), toName: trimmed(raw.toName, 60),
    title: trimmed(raw.title, 200), body: str(raw.body),
    image: imageValue(raw.image),
    style: cleanStyle(raw.style),
    itemId: trimmed(raw.itemId, 80),
    collectedItemId: trimmed(raw.collectedItemId, 80),
    status,
    writtenAt: isoOrNull(raw.writtenAt) || new Date().toISOString(),
    sealedAt: isoOrNull(raw.sealedAt),
    deliverAt: isoOrNull(raw.deliverAt),
    deliveredAt: isoOrNull(raw.deliveredAt),
    readAt: isoOrNull(raw.readAt),
    trashedAt: isoOrNull(raw.trashedAt),
    createdAt: isoOrNull(raw.createdAt) || new Date().toISOString(),
    updatedAt: isoOrNull(raw.updatedAt) || isoOrNull(raw.createdAt) || new Date().toISOString(),
  }
}
function cleanProvenance(raw) {
  if (!raw || typeof raw !== 'object') return null
  return {
    at: isoOrNull(raw.at) || new Date().toISOString(),
    event: trimmed(raw.event, 40) || '转手',
    fromId: trimmed(raw.fromId, 80), fromName: trimmed(raw.fromName, 60),
    toId: trimmed(raw.toId, 80), toName: trimmed(raw.toName, 60),
    note: str(raw.note, 2000),
  }
}
function cleanItem(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return {
    id: raw.id.slice(0, 80),
    kind: ITEM_KINDS.includes(raw.kind) ? raw.kind : 'other',
    name: trimmed(raw.name, 120) || '未命名小物',
    description: str(raw.description, 4000),
    image: imageValue(raw.image),
    creatorId: trimmed(raw.creatorId, 80), creatorName: trimmed(raw.creatorName, 60),
    holderId: trimmed(raw.holderId, 80), holderName: trimmed(raw.holderName, 60),
    note: str(raw.note, 4000),
    sharedTo: [...new Set((Array.isArray(raw.sharedTo) ? raw.sharedTo : [])
      .filter(row => typeof row === 'string' && row).map(row => row.slice(0, 80)))].slice(0, 8),
    displayed: raw.displayed === true,
    favorite: raw.favorite === true,
    sourceRef: trimmed(raw.sourceRef, 200),
    provenance: (Array.isArray(raw.provenance) ? raw.provenance : []).map(cleanProvenance).filter(Boolean),
    trashedAt: isoOrNull(raw.trashedAt),
    createdAt: isoOrNull(raw.createdAt) || new Date().toISOString(),
    updatedAt: isoOrNull(raw.updatedAt) || isoOrNull(raw.createdAt) || new Date().toISOString(),
  }
}

// 整体形状不对 = broken（原文保留、禁止写回，绝不当空墙覆盖）；
// 单行形状不对就地丢行不拖垮整份（同糖果柜单柜隔离的取舍：行级
// 损坏在 normalize 时剔除，整份不是对象/三表不是数组才算 broken）。
export function normalizeHomeLifeState(raw) {
  if (raw == null || raw === '') return { state: emptyHomeLifeState(), broken: false }
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return { state: emptyHomeLifeState(), broken: true } }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { state: emptyHomeLifeState(), broken: true }
  }
  for (const field of ['notes', 'letters', 'items']) {
    if (value[field] !== undefined && !Array.isArray(value[field])) {
      return { state: emptyHomeLifeState(), broken: true }
    }
  }
  const purgedIds = [...new Set((Array.isArray(value.purgedIds) ? value.purgedIds : [])
    .filter(row => typeof row === 'string' && row).map(row => row.slice(0, 80)))]
  const purged = new Set(purgedIds)
  const dedupe = rows => {
    const seen = new Set()
    return rows.filter(row => row && !purged.has(row.id) && !seen.has(row.id) && seen.add(row.id))
  }
  const ink = {}
  if (value.ink && typeof value.ink === 'object' && !Array.isArray(value.ink)) {
    for (const [actor, row] of Object.entries(value.ink)) {
      const picked = color(row)
      if (actor && picked) ink[actor.slice(0, 80)] = picked
    }
  }
  return {
    broken: false,
    state: {
      version: 1,
      notes: dedupe((value.notes || []).map(cleanNote)),
      letters: dedupe((value.letters || []).map(cleanLetter)),
      items: dedupe((value.items || []).map(cleanItem)),
      ink, purgedIds,
    },
  }
}

// 到日子结算：封存信到期变已送达；包裹里的物品真转手到收件人
// （来历记一笔）。幂等，任何读写前先跑，changed 才落盘。
export function settleHomeLife(state, now = new Date()) {
  const at = now.getTime()
  let changed = false
  for (const letter of state.letters) {
    if (letter.status !== 'sealed' || !letter.deliverAt) continue
    if (Date.parse(letter.deliverAt) > at) continue
    letter.status = 'delivered'
    letter.deliveredAt = letter.deliverAt
    letter.updatedAt = letter.deliverAt
    changed = true
    if (letter.kind === 'parcel' && letter.itemId) {
      const item = state.items.find(row => row.id === letter.itemId && !row.trashedAt)
      // 只从寄件人手里转手：物品若已不在寄件人手里（旧数据/合并
      // 冲突），绝不从第三人手里抢走。
      if (item && item.holderId === letter.fromId) {
        item.provenance.push({
          at: letter.deliverAt, event: '包裹送达',
          fromId: letter.fromId, fromName: letter.fromName,
          toId: letter.toId, toName: letter.toName,
          note: letter.title ? '随包裹「' + letter.title + '」送达' : '随包裹送达',
        })
        item.holderId = letter.toId
        item.holderName = letter.toName
        item.displayed = false
        item.favorite = false
        item.sharedTo = []
        item.updatedAt = letter.deliverAt
      }
    }
  }
  return changed
}

export function actorNameOf(actorId, assistants = [], userName = '') {
  if (actorId === USER_ACTOR) return trimmed(userName, 60) || '顾惟'
  return assistants.find(row => row.id === actorId)?.name || actorId
}
export function defaultInkOf(actorId, assistants = []) {
  if (actorId === USER_ACTOR) return DEFAULT_INKS[0]
  const index = assistants.findIndex(row => row.id === actorId)
  return DEFAULT_INKS[1 + (index >= 0 ? index % 2 : 0)]
}
export const inkOf = (state, actorId, assistants = []) =>
  state.ink[actorId] || defaultInkOf(actorId, assistants)

// ── 可见性（工具层按身份，不靠模型自觉）────────────────────────────
const noteAppeared = (note, now) => !note.appearAt || Date.parse(note.appearAt) <= now.getTime()
// 墙上便签：已出现、没揭下、没进回收站。未到点的定时便签只有作者
// 自己看得见（惊喜不提前露），顾惟也看不见助手定时的。
export function visibleNotes(state, actorId, now = new Date()) {
  return state.notes.filter(note => !note.archivedAt && !note.trashedAt &&
    (noteAppeared(note, now) || note.authorId === actorId))
    .sort((a, b) => a.z - b.z || String(a.createdAt).localeCompare(String(b.createdAt)))
}
export function archivedNotes(state, actorId = '', now = new Date()) {
  // 未到点的定时便签揭下进抽屉也不露：到点前只有作者看得见，
  // 另一位和顾惟的抽屉都不出现（惊喜不提前泄）。
  return state.notes.filter(note => note.archivedAt && !note.trashedAt &&
    (noteAppeared(note, now) || note.authorId === actorId))
    .sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt)))
}
// 信的可见口径：草稿只有作者；封存未送达谁都打不开（作者只能看
// 信封面：寄给谁/哪天到，body 不出）；送达后收发双方可读全文。
export function letterViewFor(letter, actorId, now = new Date()) {
  if (letter.trashedAt) return null
  if (letter.status === 'draft') return letter.fromId === actorId ? { ...letter } : null
  const party = letter.fromId === actorId || letter.toId === actorId
  if (!party) return null
  if (letter.status === 'sealed') {
    const { body, image, ...envelope } = letter
    return { ...envelope, body: '', image: '', sealed: true }
  }
  return { ...letter }
}
export function visibleLetters(state, actorId, now = new Date()) {
  return state.letters.map(letter => letterViewFor(letter, actorId, now)).filter(Boolean)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}
// 邮局小圆点：有已送达、还没读的信（只算寄给自己的）。
export function postDotCount(state, actorId, now = new Date()) {
  return state.letters.filter(letter => !letter.trashedAt &&
    letter.status === 'delivered' && letter.toId === actorId && !letter.readAt).length
}
// 包裹里的物品在信未送达（草稿/封存）期间锁定：只有持有人（寄件
// 人）看得见，旧分享关系也不露；转手/分享/删除在工具层一并拦。
export const parcelLockedLetter = (state, item) => state.letters.find(letter =>
  letter.itemId === item.id && !letter.trashedAt && letter.status !== 'delivered')
export function visibleItems(state, actorId) {
  return state.items.filter(item => !item.trashedAt &&
    (item.holderId === actorId ||
      (item.sharedTo.includes(actorId) && !parcelLockedLetter(state, item))))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

// 搜索：便签（墙上+已揭下，未到点的只搜自己的）、信（自己的草稿、
// 送达的收发信；封存未送达只搜信封面不搜正文）、物品（持有/分享
// 给自己的）。别人的草稿与私人物品搜不到。
export function searchHomeLife(state, actorId, query, now = new Date()) {
  const q = trimmed(query, 100).toLowerCase()
  if (!q) return { notes: [], letters: [], items: [] }
  const hit = (...fields) => fields.some(field => String(field || '').toLowerCase().includes(q))
  const notes = state.notes.filter(note => !note.trashedAt &&
    (noteAppeared(note, now) || note.authorId === actorId) &&
    hit(note.text, note.sticker, note.authorName, ...note.appends.map(row => row.text)))
  const letters = visibleLetters(state, actorId, now)
    .filter(letter => hit(letter.title, letter.body, letter.fromName, letter.toName))
  const items = visibleItems(state, actorId)
    .filter(item => hit(item.name, item.description, item.note, item.creatorName,
      ...item.provenance.map(row => row.note)))
  return { notes, letters, items }
}

// ── 备份合并：逐条并集，同 id 较新 updatedAt 胜，墓碑并集防复活 ──
export function mergeHomeLifeValues(currentRaw, incomingRaw) {
  const current = normalizeHomeLifeState(currentRaw ?? null)
  const incoming = normalizeHomeLifeState(incomingRaw ?? null)
  if (current.broken || incoming.broken) {
    throw Error('冰箱贴/邮局/收藏柜备份格式无效，未修改本机数据')
  }
  const purgedIds = [...new Set([...current.state.purgedIds, ...incoming.state.purgedIds])]
  const purged = new Set(purgedIds)
  const mergeRows = (mine, theirs, unionField = '') => {
    const byId = new Map(mine.map(row => [row.id, row]))
    for (const row of theirs) {
      const existing = byId.get(row.id)
      if (!existing) { byId.set(row.id, row); continue }
      const winner = String(row.updatedAt) > String(existing.updatedAt) ? row : existing
      const loser = winner === row ? existing : row
      if (unionField) {
        // 追加/来历是只增的历史：两边各写一条时并集保留，不因整行
        // 较新胜而丢掉另一边的追加或转手记录。
        const keyOf = entry => unionField === 'appends'
          ? entry.id : [entry.at, entry.event, entry.fromId, entry.toId, entry.note].join('|')
        const seen = new Set(winner[unionField].map(keyOf))
        winner[unionField] = [...loser[unionField].filter(entry => !seen.has(keyOf(entry))),
          ...winner[unionField]]
          .sort((a, b) => String(a.at).localeCompare(String(b.at)))
      }
      byId.set(row.id, winner)
    }
    return [...byId.values()].filter(row => !purged.has(row.id))
  }
  return JSON.stringify({
    version: 1,
    notes: mergeRows(current.state.notes, incoming.state.notes, 'appends'),
    letters: mergeRows(current.state.letters, incoming.state.letters),
    items: mergeRows(current.state.items, incoming.state.items, 'provenance'),
    // 笔迹色本机设过的优先，旧包不冲回；本机没设的才用包里的。
    ink: { ...incoming.state.ink, ...current.state.ink },
    purgedIds,
  })
}

// ── 工具 ────────────────────────────────────────────────────────────
const def = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
})
export const HOME_TOOL_NAMES = ['fridge_notes', 'post_office', 'collection_cabinet']
export const isHomeTool = name => HOME_TOOL_NAMES.includes(name)

export function homeToolSchemas() {
  return [
    def('fridge_notes',
      '冰箱贴：小手机公共页上三人共享的留言墙（不是朋友圈/群聊）。你随时可贴——私聊/群聊/自主醒来/工作流都能贴，不用等用户确认，不设配额和字数限制，贴了不弹窗不打扰用户聊天，夜里也能贴。operation=list 看墙上便签（含作者/位置/追加）；post 贴一张（kind: text文字/image图片/drawing手绘/sticker贴纸；text 正文（给用户的话写在 text，贴纸仅装饰；纯图/贴纸可无正文），image 图片 https 或 data:image，sticker 贴纸字；paperColor 纸色 #hex，inkColor 笔迹色（不填用你的默认笔迹色），x/y 墙上位置 0-92，width 纸宽 70-320，rotation 旋转 -45..45，pinned 固定，appearAt 定时出现 ISO 时间——到点前只有你自己看得见）；append 在某张便签上追加一句（id+text，谁的便签都能追加）；update 改自己便签的内容/纸色/大小/旋转/固定；move 挪自己便签的位置（x/y，可带 rotation/width）；remove 揭下自己便签进「已揭下」抽屉（不销毁；固定便签要 confirmPinned=true 才揭；你不能揭另一位或用户的便签，只能追加）；drawer 看已揭下抽屉；repost 把抽屉里的便签重新贴回墙；trash 把抽屉里自己的便签进回收站（confirm=true，可 restore 恢复回抽屉）；purge 彻底删回收站里的（confirm=true）；search 按关键词搜便签（含抽屉）；set_ink 改自己的默认笔迹色。墙初始是空的，第一张由你们自己贴。',
      {
        operation: { type: 'string', enum: ['list', 'post', 'append', 'update', 'move', 'remove', 'drawer', 'repost', 'search', 'set_ink', 'trash', 'restore', 'purge'] },
        id: { type: 'string', description: '便签 id' },
        kind: { type: 'string', enum: NOTE_KINDS },
        text: { type: 'string', description: '便签文字 / append 追加的话' },
        image: { type: 'string', description: '图片 https 链接或 data:image' },
        sticker: { type: 'string', description: '贴纸字（如 🌙）' },
        paperColor: { type: 'string', description: '纸色 #hex' },
        inkColor: { type: 'string', description: '笔迹色 #hex' },
        x: { type: 'number', description: '墙上横位置 0-92（%）' },
        y: { type: 'number', description: '墙上竖位置 0-92（%）' },
        width: { type: 'number', description: '纸宽 70-320' },
        rotation: { type: 'number', description: '旋转角度 -45..45' },
        pinned: { type: 'boolean', description: '固定在墙上' },
        appearAt: { type: 'string', description: '定时出现时间 ISO（如 2027-01-01T08:00:00+08:00）' },
        confirmPinned: { type: 'boolean', description: '揭下固定便签时确认' },
        confirm: { type: 'boolean', description: 'trash/purge 永久删除确认' },
        query: { type: 'string', description: 'search 关键词' },
        offset: { type: 'number' }, limit: { type: 'number' },
      }, ['operation']),
    def('post_office',
      '栖间邮局：给用户或另一位寄信。operation=compose 写一封进你自己的未寄出抽屉（kind: letter普通信/future未来信/postcard明信片/parcel包裹；to 收件人名字或 user=用户；title/body 正文；style 信纸信封邮票火漆 {paper,envelope,stamp,wax}，样式真生效；parcel 可带 itemName/itemNote/itemImage——包裹里的东西会做成收藏柜物品，送达即转手给收件人）；update 改自己未寄出的信（future 在 compose/update 可给 deliverAt 约定具体送达日期与时间）；seal 封存寄出（future 使用草稿中已定的 deliverAt 或本次指定的时间，必须在将来；封存后送达前谁都打不开也改不了，你自己也一样，内容就是现在写定的，不会在送达日临时生成）；list 看自己的抽屉/寄出/收到（封存未送达的只看得见信封面）；read 读一封已送达的信（收发双方可读）；mark_read 标已读（不标也没人催）；collect 把收到的明信片收进收藏柜；album 看纪念邮册（收到过的邮票）；search 搜自己的信；discard 丢弃自己未寄出的草稿。未寄出抽屉只有你自己看得见，用户和另一位都看不到。到日子对方邮局图标亮小圆点，不弹窗不催已读。邮局初始是空的。',
      {
        operation: { type: 'string', enum: ['compose', 'update', 'seal', 'list', 'read', 'mark_read', 'collect', 'album', 'search', 'discard'] },
        id: { type: 'string', description: '信 id' },
        kind: { type: 'string', enum: LETTER_KINDS },
        to: { type: 'string', description: '收件人：user=用户，或另一位的名字/id' },
        title: { type: 'string' }, body: { type: 'string', description: '信的正文（封存当时写定）' },
        image: { type: 'string', description: '明信片图 https 或 data:image' },
        style: {
          type: 'object', description: '信纸/信封/邮票/火漆样式',
          properties: {
            paper: { type: 'string', enum: PAPER_STYLES },
            envelope: { type: 'string', enum: ENVELOPE_STYLES },
            stamp: { type: 'string', enum: STAMP_STYLES },
            wax: { type: 'string', enum: WAX_STYLES },
          },
        },
        itemName: { type: 'string', description: 'parcel 包裹里物品的名字' },
        itemNote: { type: 'string', description: '包裹里物品的附言' },
        itemImage: { type: 'string' },
        deliverAt: { type: 'string', description: '具体送达日期和时间 ISO（含时区）；future 可在 compose/update 中保存到草稿，seal 可沿用或指定新的未来时间。未封存不送达。' },
        query: { type: 'string' },
        offset: { type: 'number' }, limit: { type: 'number' },
      }, ['operation']),
    def('collection_cabinet',
      '收藏柜（统一数字物品）：礼物/纪念品/明信片/信件/包裹/小游戏纪念品共用同一套物品。operation=list 看你持有的和分享给你的（别人的私人物品看不到）；create 做一件物品（name 必填，kind: gift/souvenir/postcard/letter/parcel/game/other，description，image，note 附言，giveTo 直接送给谁=user 或另一位名字，不填自己持有）；get 看一件全貌含来历（谁做的/哪天/持有人/历次转手）；gift 把自己持有的一件送给 user 或另一位（双方持有真实增减，来历记一笔）；favorite 收藏/取消收藏自己持有的；display 摆上展示架/撤下；share/unshare 把单件分享给 user 或另一位看（只读，分享只能由持有人决定）；search 搜物品；trash 自己持有的进回收站；restore 从回收站恢复；purge 彻底删回收站里的一件（confirm=true）。柜子初始是空的，不预置任何物品。',
      {
        operation: { type: 'string', enum: ['list', 'create', 'get', 'gift', 'favorite', 'display', 'share', 'unshare', 'search', 'trash', 'restore', 'purge'] },
        id: { type: 'string', description: '物品 id' },
        kind: { type: 'string', enum: ITEM_KINDS },
        name: { type: 'string' }, description: { type: 'string' },
        image: { type: 'string' }, note: { type: 'string', description: '附言' },
        giveTo: { type: 'string', description: 'create 时直接送给谁：user 或另一位名字/id' },
        to: { type: 'string', description: 'gift/share 的对象：user 或另一位名字/id' },
        on: { type: 'boolean', description: 'favorite/display 开关，不填取反' },
        confirm: { type: 'boolean', description: 'purge 彻底删除确认' },
        query: { type: 'string' },
        offset: { type: 'number' }, limit: { type: 'number' },
      }, ['operation']),
  ]
}

function page(rows, args) {
  const offset = Math.max(0, Math.floor(num(args.offset, 0)))
  const limit = Math.max(1, Math.min(Math.floor(num(args.limit, 30)) || 30, 100))
  const slice = rows.slice(offset, offset + limit)
  return {
    rows: slice, total: rows.length, offset, limit,
    nextOffset: offset + slice.length < rows.length ? offset + slice.length : null,
  }
}

// 收件人/赠送对象解析：'user' 或名字/id，只认三人名单。
function resolvePerson(raw, actorId, assistants, userName) {
  const text = trimmed(raw, 80)
  if (!text) throw Error('需要指定对象：user（用户）或另一位的名字')
  if (text === USER_ACTOR || text === trimmed(userName, 60)) {
    return { id: USER_ACTOR, name: actorNameOf(USER_ACTOR, assistants, userName) }
  }
  const hit = assistants.find(row => row.id === text || row.name === text)
  if (!hit) throw Error('找不到这个人：' + text + '（只能给三人中的一位）')
  return { id: hit.id, name: hit.name }
}

const noteBrief = (note, actorId, now) => ({
  ...note,
  pending: !noteAppeared(note, now),
  mine: note.authorId === actorId,
})
const itemBrief = (item, actorId) => ({
  ...item, kindLabel: ITEM_KIND_LABELS[item.kind],
  mine: item.holderId === actorId,
  sharedWithMe: item.holderId !== actorId && item.sharedTo.includes(actorId),
})

function runFridge(state, args, ctx) {
  const { actorId, assistants, userName, now } = ctx
  const nowIso = now.toISOString()
  const operation = String(args.operation || '')
  if (operation === 'list') {
    const rows = visibleNotes(state, actorId, now)
    const paged = page(rows, args)
    return {
      changed: false,
      result: {
        ok: true, notes: paged.rows.map(row => noteBrief(row, actorId, now)),
        total: paged.total, nextOffset: paged.nextOffset,
        myInk: inkOf(state, actorId, assistants),
        note: rows.length ? '这是墙上现在的便签。post 贴新的，append 在某张上追加。'
          : '墙还是空的。想贴就 post 贴第一张，纸色大小角度位置都由你定；不想贴就先空着。',
      },
    }
  }
  if (operation === 'drawer') {
    const rows = archivedNotes(state, actorId, now)
    const paged = page(rows, args)
    return {
      changed: false,
      result: {
        ok: true, notes: paged.rows.map(row => noteBrief(row, actorId, now)),
        total: paged.total, nextOffset: paged.nextOffset,
        note: '已揭下抽屉：便签没销毁，repost 可重新贴回墙。removedBy 是谁揭的。',
      },
    }
  }
  if (operation === 'search') {
    const found = searchHomeLife(state, actorId, args.query, now)
    return { changed: false, result: { ok: true, notes: found.notes.map(row => noteBrief(row, actorId, now)), total: found.notes.length } }
  }
  if (operation === 'set_ink') {
    const picked = color(args.inkColor)
    if (!picked) throw Error('笔迹色需要 #hex，如 #2e7d6b')
    state.ink[actorId] = picked
    return { changed: true, result: { ok: true, ink: picked, message: '你的默认笔迹色改好了，之后贴的便签都用这个色（单张也能另选）' } }
  }
  if (operation === 'post') {
    const kind = NOTE_KINDS.includes(args.kind) ? args.kind : 'text'
    const text = str(args.text)
    const image = imageValue(args.image)
    const sticker = trimmed(args.sticker, 40)
    if (kind === 'text' && !text.trim()) throw Error('文字便签需要 text')
    if ((kind === 'image' || kind === 'drawing') && !image) throw Error('图片/手绘便签需要 image（https 链接或 data:image）')
    if (kind === 'sticker' && !sticker) throw Error('贴纸便签需要 sticker（如 🌙）')
    const appearAt = args.appearAt !== undefined ? isoOrNull(args.appearAt) : null
    if (args.appearAt !== undefined && !appearAt) throw Error('appearAt 需要 ISO 时间')
    const maxZ = state.notes.reduce((top, row) => Math.max(top, row.z), 0)
    const note = cleanNote({
      id: homeId('note'),
      authorId: actorId, authorName: actorNameOf(actorId, assistants, userName),
      kind, text, image, sticker,
      paperColor: color(args.paperColor) || NOTE_PAPERS[state.notes.length % NOTE_PAPERS.length],
      inkColor: color(args.inkColor) || inkOf(state, actorId, assistants),
      x: args.x !== undefined ? num(args.x, 8) : 6 + (state.notes.length * 23) % 62,
      y: args.y !== undefined ? num(args.y, 8) : 8 + (state.notes.length * 17) % 55,
      width: args.width !== undefined ? num(args.width, 150) : 150,
      rotation: args.rotation !== undefined ? num(args.rotation, 0) : [-4, 3, -2, 5, -3][state.notes.length % 5],
      z: maxZ + 1,
      pinned: args.pinned === true,
      appearAt, appends: [],
      createdAt: nowIso, updatedAt: nowIso,
    })
    state.notes.push(note)
    return {
      changed: true,
      result: {
        ok: true, note: noteBrief(note, actorId, now),
        message: appearAt && Date.parse(appearAt) > now.getTime()
          ? '便签贴好了，定在 ' + appearAt + ' 出现，到点前只有你看得见。'
          : '便签贴上墙了。',
      },
    }
  }
  const note = state.notes.find(row => row.id === trimmed(args.id, 80) &&
    (!row.trashedAt || operation === 'trash' || operation === 'purge' || operation === 'restore'))
  if (!note) throw Error('找不到这张便签（先用 fridge_notes list 看墙）')
  if (operation === 'append') {
    if (note.archivedAt) throw Error('这张便签已揭下在抽屉里，先 repost 贴回墙再追加')
    if (!noteAppeared(note, now) && note.authorId !== actorId) throw Error('找不到这张便签')
    const text = str(args.text)
    if (!text.trim()) throw Error('追加需要 text')
    note.appends.push(cleanAppend({
      id: homeId('append'), authorId: actorId,
      authorName: actorNameOf(actorId, assistants, userName),
      text, inkColor: color(args.inkColor) || inkOf(state, actorId, assistants), at: nowIso,
    }))
    note.updatedAt = nowIso
    return { changed: true, result: { ok: true, note: noteBrief(note, actorId, now), message: '追加写在便签上了' } }
  }
  if (operation === 'repost') {
    if (!noteAppeared(note, now) && note.authorId !== actorId) throw Error('找不到这张便签')
    if (!note.archivedAt) throw Error('这张便签还在墙上，不用重新贴')
    if (note.authorId !== actorId && actorId !== USER_ACTOR) throw Error('只能重新贴回自己的便签（用户的便签由用户或作者贴回）')
    note.archivedAt = null
    note.removedBy = ''
    note.removedByName = ''
    note.z = state.notes.reduce((top, row) => Math.max(top, row.z), 0) + 1
    if (args.x !== undefined) note.x = clamp(num(args.x, note.x), 0, 92)
    if (args.y !== undefined) note.y = clamp(num(args.y, note.y), 0, 92)
    note.updatedAt = nowIso
    return { changed: true, result: { ok: true, note: noteBrief(note, actorId, now), message: '便签重新贴回墙了' } }
  }
  // 以下只动自己的便签；顾惟可挪/揭任何一张（揭下留痕），改内容
  // 不行——改别人的话走 append 追加（同书房只读原则）。
  const mine = note.authorId === actorId
  if (operation === 'update') {
    if (!mine) throw Error('只能改自己的便签；想在别人的便签上说话用 append 追加')
    if (args.text !== undefined) note.text = str(args.text)
    if (args.image !== undefined) note.image = imageValue(args.image)
    if (args.sticker !== undefined) note.sticker = trimmed(args.sticker, 40)
    if (args.paperColor !== undefined && color(args.paperColor)) note.paperColor = color(args.paperColor)
    if (args.inkColor !== undefined && color(args.inkColor)) note.inkColor = color(args.inkColor)
    if (args.width !== undefined) note.width = clamp(num(args.width, note.width), 70, 320)
    if (args.rotation !== undefined) note.rotation = clamp(num(args.rotation, note.rotation), -45, 45)
    if (args.pinned !== undefined) note.pinned = args.pinned === true
    if (args.appearAt !== undefined) note.appearAt = isoOrNull(args.appearAt)
    note.updatedAt = nowIso
    return { changed: true, result: { ok: true, note: noteBrief(note, actorId, now) } }
  }
  if (operation === 'move') {
    if (!noteAppeared(note, now) && !mine) throw Error('找不到这张便签')
    if (!mine && actorId !== USER_ACTOR) throw Error('只能挪自己的便签')
    if (args.x !== undefined) note.x = clamp(num(args.x, note.x), 0, 92)
    if (args.y !== undefined) note.y = clamp(num(args.y, note.y), 0, 92)
    if (args.rotation !== undefined) note.rotation = clamp(num(args.rotation, note.rotation), -45, 45)
    if (args.width !== undefined) note.width = clamp(num(args.width, note.width), 70, 320)
    note.z = state.notes.reduce((top, row) => Math.max(top, row.z), 0) + 1
    note.updatedAt = nowIso
    return { changed: true, result: { ok: true, note: noteBrief(note, actorId, now) } }
  }
  if (operation === 'remove') {
    if (!noteAppeared(note, now) && !mine) throw Error('找不到这张便签')
    if (note.archivedAt) throw Error('这张便签已经揭下在抽屉里了')
    if (!mine && actorId !== USER_ACTOR) throw Error('不能揭另一位或用户的便签，只能在上面 append 追加')
    if (note.pinned && args.confirmPinned !== true) {
      throw Error('这是固定便签，揭下要多一步确认：带 confirmPinned=true 再揭（防手滑）')
    }
    note.archivedAt = nowIso
    note.removedBy = actorId
    note.removedByName = actorNameOf(actorId, assistants, userName)
    note.updatedAt = nowIso
    return {
      changed: true,
      result: {
        ok: true, note: noteBrief(note, actorId, now),
        message: mine ? '便签揭下来了，进了已揭下抽屉，没销毁，可随时贴回。'
          : '便签揭下来了，进了已揭下抽屉（留了是谁揭的痕），没销毁。',
      },
    }
  }
  if (operation === 'restore') {
    if (!noteAppeared(note, now) && !mine) throw Error('找不到这张便签')
    if (!mine && actorId !== USER_ACTOR) throw Error('只能恢复自己的便签')
    if (!note.trashedAt) throw Error('这张便签不在回收站里')
    note.trashedAt = null
    note.updatedAt = nowIso
    return { changed: true, result: { ok: true, note: noteBrief(note, actorId, now), message: '便签恢复回已揭下抽屉了' } }
  }
  if (operation === 'purge' || operation === 'trash') {
    // 永久删除先确认进回收站（可 restore），再彻底删留墓碑。只能
    // 从抽屉删：墙上的先揭下（固定便签那一步确认不能绕过）。
    if (!noteAppeared(note, now) && !mine) throw Error('找不到这张便签')
    if (!mine && actorId !== USER_ACTOR) throw Error('只能删自己的便签')
    if (args.confirm !== true) throw Error('永久删除要确认：带 confirm=true')
    if (!note.trashedAt) {
      if (!note.archivedAt) throw Error('墙上的便签先揭下进抽屉，再从抽屉删除')
      note.trashedAt = nowIso
      note.updatedAt = nowIso
      return { changed: true, result: { ok: true, message: '便签进了回收站，可恢复' } }
    }
    if (operation === 'trash') throw Error('这张便签已经在回收站里了')
    state.notes = state.notes.filter(row => row.id !== note.id)
    state.purgedIds = [...new Set([...state.purgedIds, note.id])]
    return { changed: true, result: { ok: true, message: '便签已彻底删掉' } }
  }
  throw Error('fridge_notes operation 无效')
}

function runPost(state, args, ctx) {
  const { actorId, assistants, userName, now } = ctx
  const nowIso = now.toISOString()
  const operation = String(args.operation || '')
  if (operation === 'list') {
    const rows = visibleLetters(state, actorId, now)
    const paged = page(rows, args)
    return {
      changed: false,
      result: {
        ok: true, letters: paged.rows, total: paged.total, nextOffset: paged.nextOffset,
        unread: postDotCount(state, actorId, now),
        note: rows.length
          ? 'draft=你未寄出的（只有你看得见），sealed=封存寄出未送达（只看信封面），delivered=已送达可 read。'
          : '邮局还是空的。compose 写第一封，写完 seal 封存寄出；不想写就先空着。',
      },
    }
  }
  if (operation === 'search') {
    const found = searchHomeLife(state, actorId, args.query, now)
    return { changed: false, result: { ok: true, letters: found.letters, total: found.letters.length } }
  }
  if (operation === 'album') {
    const stamps = {}
    for (const letter of state.letters) {
      if (letter.trashedAt || letter.status !== 'delivered' || letter.toId !== actorId) continue
      const stamp = letter.style.stamp
      stamps[stamp] = stamps[stamp] || { stamp, count: 0, firstAt: letter.deliveredAt, from: [] }
      stamps[stamp].count++
      if (!stamps[stamp].from.includes(letter.fromName)) stamps[stamp].from.push(letter.fromName)
      if (letter.deliveredAt < stamps[stamp].firstAt) stamps[stamp].firstAt = letter.deliveredAt
    }
    return {
      changed: false,
      result: {
        ok: true, stamps: Object.values(stamps),
        note: Object.keys(stamps).length ? '纪念邮册：你收到过的邮票都在这。' : '邮册还是空的，收到信后邮票会自动进册。',
      },
    }
  }
  if (operation === 'compose') {
    const kind = LETTER_KINDS.includes(args.kind) ? args.kind : 'letter'
    const to = resolvePerson(args.to, actorId, assistants, userName)
    if (to.id === actorId) throw Error('不能给自己寄信')
    const letter = cleanLetter({
      id: homeId('letter'), kind,
      fromId: actorId, fromName: actorNameOf(actorId, assistants, userName),
      toId: to.id, toName: to.name,
      title: args.title, body: args.body, image: args.image,
      style: args.style, status: 'draft',
      deliverAt: kind === 'future' && args.deliverAt !== undefined
        ? requireFutureDelivery(args.deliverAt, now) : null,
      writtenAt: nowIso, createdAt: nowIso, updatedAt: nowIso,
    })
    if (kind === 'parcel' && trimmed(args.itemName, 120)) {
      const item = cleanItem({
        id: homeId('item'), kind: 'parcel',
        name: args.itemName, description: '', image: args.itemImage,
        creatorId: actorId, creatorName: letter.fromName,
        holderId: actorId, holderName: letter.fromName,
        note: args.itemNote, sourceRef: 'letter:' + letter.id,
        provenance: [{
          at: nowIso, event: '装进包裹',
          fromId: actorId, fromName: letter.fromName,
          toId: to.id, toName: to.name, note: trimmed(args.itemNote, 2000),
        }],
        createdAt: nowIso, updatedAt: nowIso,
      })
      state.items.push(item)
      letter.itemId = item.id
    }
    state.letters.push(letter)
    return {
      changed: true,
      result: {
        ok: true, letter: { ...letter },
        message: '写好了，放在你自己的未寄出抽屉里（只有你看得见）。seal 封存寄出' +
          (kind === 'future' ? (letter.deliverAt ? '，已约定 ' + letter.deliverAt + ' 送达。' : '前请给 deliverAt 定具体送达时间。') : '。'),
      },
    }
  }
  const letter = state.letters.find(row => row.id === trimmed(args.id, 80) && !row.trashedAt)
  if (!letter) throw Error('找不到这封信（先用 post_office list 看自己的信）')
  if (operation === 'read') {
    const view = letterViewFor(letter, actorId, now)
    if (!view) throw Error('这封信你看不到（别人的未寄出抽屉和私信不互开）')
    if (view.sealed) {
      throw Error('这封信已封存、还没到送达日子（' + (letter.deliverAt || '') + '），谁都打不开，作者也一样')
    }
    return { changed: false, result: { ok: true, letter: view } }
  }
  if (operation === 'update') {
    if (letter.fromId !== actorId || letter.status !== 'draft') {
      throw Error(letter.status === 'sealed'
        ? '已封存的信改不了（作者也一样），内容就是封存当时写定的'
        : '只能改自己未寄出的信')
    }
    if (args.title !== undefined) letter.title = trimmed(args.title, 200)
    if (args.body !== undefined) letter.body = str(args.body)
    if (args.image !== undefined) letter.image = imageValue(args.image)
    if (args.style !== undefined) letter.style = cleanStyle({ ...letter.style, ...(args.style || {}) })
    if (letter.kind === 'future' && args.deliverAt !== undefined) letter.deliverAt = requireFutureDelivery(args.deliverAt, now)
    if (args.to !== undefined) {
      const to = resolvePerson(args.to, actorId, assistants, userName)
      if (to.id === actorId) throw Error('不能给自己寄信')
      letter.toId = to.id
      letter.toName = to.name
      const parcelItem = letter.itemId && state.items.find(row => row.id === letter.itemId)
      const packed = parcelItem?.provenance.filter(row => row.event === '装进包裹').at(-1)
      if (packed) { packed.toId = to.id; packed.toName = to.name }
    }
    letter.updatedAt = nowIso
    return { changed: true, result: { ok: true, letter: { ...letter } } }
  }
  if (operation === 'seal') {
    if (letter.fromId !== actorId || letter.status !== 'draft') throw Error('只能封存自己未寄出的信')
    if (!letter.body.trim() && !letter.image && letter.kind !== 'parcel') {
      throw Error('信还是空的，写点什么再封存')
    }
    if (letter.itemId) {
      const parcelItem = state.items.find(row => row.id === letter.itemId)
      if (!parcelItem || parcelItem.trashedAt || parcelItem.holderId !== actorId) {
        throw Error('包裹里的物品已不在你手里，封存不了；先确认物品去向')
      }
    }
    let deliverAt = nowIso
    if (letter.kind === 'future' || args.deliverAt !== undefined) {
      deliverAt = requireFutureDelivery(args.deliverAt === undefined ? letter.deliverAt : args.deliverAt, now)
    }
    letter.status = Date.parse(deliverAt) <= now.getTime() ? 'delivered' : 'sealed'
    letter.sealedAt = nowIso
    letter.deliverAt = deliverAt
    letter.deliveredAt = letter.status === 'delivered' ? deliverAt : null
    letter.updatedAt = nowIso
    settleHomeLife(state, now)
    const view = letterViewFor(letter, actorId, now)
    return {
      changed: true,
      result: {
        ok: true, letter: view,
        message: letter.status === 'delivered'
          ? '封存寄出了，已经送达' + letter.toName + '，对方邮局图标会亮小圆点。'
          : '封存好了，' + deliverAt + ' 送达' + letter.toName + '。送达前谁都打不开也改不了，你自己也一样。',
      },
    }
  }
  if (operation === 'mark_read') {
    if (letter.toId !== actorId || letter.status !== 'delivered') throw Error('只能标自己收到的已送达信')
    letter.readAt = letter.readAt || nowIso
    letter.updatedAt = nowIso
    return { changed: true, result: { ok: true, letter: { ...letter } } }
  }
  if (operation === 'collect') {
    if (letter.toId !== actorId || letter.status !== 'delivered') throw Error('只能收藏自己收到的已送达信')
    if (letter.collectedItemId) {
      const existing = state.items.find(row => row.id === letter.collectedItemId && !row.trashedAt)
      if (existing) return { changed: false, result: { ok: true, item: itemBrief(existing, actorId), message: '这张已经收进收藏柜了' } }
    }
    const item = cleanItem({
      id: homeId('item'),
      kind: letter.kind === 'postcard' ? 'postcard' : 'letter',
      name: letter.title || (LETTER_KIND_LABELS[letter.kind] + ' · ' + letter.fromName),
      description: letter.body.slice(0, 1000), image: letter.image,
      creatorId: letter.fromId, creatorName: letter.fromName,
      holderId: actorId, holderName: actorNameOf(actorId, assistants, userName),
      note: '', sourceRef: 'letter:' + letter.id,
      provenance: [{
        at: letter.deliveredAt || nowIso, event: '收到收藏',
        fromId: letter.fromId, fromName: letter.fromName,
        toId: actorId, toName: actorNameOf(actorId, assistants, userName),
        note: letter.writtenAt ? '写于 ' + letter.writtenAt.slice(0, 10) : '',
      }],
      createdAt: nowIso, updatedAt: nowIso,
    })
    state.items.push(item)
    letter.collectedItemId = item.id
    letter.updatedAt = nowIso
    return { changed: true, result: { ok: true, item: itemBrief(item, actorId), message: '收进收藏柜了，来历记着是谁寄的、哪天写的。' } }
  }
  if (operation === 'discard') {
    if (letter.fromId !== actorId || letter.status !== 'draft') {
      throw Error('只能丢弃自己未寄出的草稿；封存寄出的撤不回')
    }
    letter.trashedAt = nowIso
    letter.updatedAt = nowIso
    return { changed: true, result: { ok: true, message: '草稿丢弃了' } }
  }
  throw Error('post_office operation 无效')
}

function runCabinet(state, args, ctx) {
  const { actorId, assistants, userName, now } = ctx
  const nowIso = now.toISOString()
  const operation = String(args.operation || '')
  if (operation === 'list') {
    const rows = visibleItems(state, actorId)
    const paged = page(rows, args)
    return {
      changed: false,
      result: {
        ok: true, items: paged.rows.map(row => itemBrief(row, actorId)),
        total: paged.total, nextOffset: paged.nextOffset,
        note: rows.length ? 'mine=true 是你持有的；sharedWithMe 是别人分享给你看的（只读）。'
          : '柜子还是空的。create 做第一件，或等明信片/包裹送到收进来；不想放就先空着。',
      },
    }
  }
  if (operation === 'search') {
    const found = searchHomeLife(state, actorId, args.query, now)
    return { changed: false, result: { ok: true, items: found.items.map(row => itemBrief(row, actorId)), total: found.items.length } }
  }
  if (operation === 'create') {
    const name = trimmed(args.name, 120)
    if (!name) throw Error('新物品需要 name')
    const me = { id: actorId, name: actorNameOf(actorId, assistants, userName) }
    const holder = args.giveTo !== undefined && trimmed(args.giveTo, 80)
      ? resolvePerson(args.giveTo, actorId, assistants, userName) : me
    const item = cleanItem({
      id: homeId('item'),
      kind: ITEM_KINDS.includes(args.kind) ? args.kind : 'other',
      name, description: args.description, image: args.image,
      creatorId: actorId, creatorName: me.name,
      holderId: holder.id, holderName: holder.name,
      note: args.note, sourceRef: trimmed(args.sourceRef, 200),
      provenance: [{
        at: nowIso, event: holder.id === actorId ? '亲手做下' : '做好送出',
        fromId: actorId, fromName: me.name,
        toId: holder.id, toName: holder.name, note: trimmed(args.note, 2000),
      }],
      createdAt: nowIso, updatedAt: nowIso,
    })
    state.items.push(item)
    return {
      changed: true,
      result: {
        ok: true, item: itemBrief(item, actorId),
        message: holder.id === actorId ? '物品做好了，放进你的收藏柜。' : '物品做好了，已经送到' + holder.name + '手里。',
      },
    }
  }
  const item = state.items.find(row => row.id === trimmed(args.id, 80))
  if (!item) throw Error('找不到这件物品（先用 collection_cabinet list 看柜子）')
  const mine = item.holderId === actorId && !item.trashedAt
  const lockedLetter = parcelLockedLetter(state, item)
  const canSee = !item.trashedAt && (item.holderId === actorId ||
    (item.sharedTo.includes(actorId) && !lockedLetter))
  if (operation === 'get') {
    if (!canSee) throw Error('这件物品你看不到（私人物品隔离，分享单件才可见）')
    return { changed: false, result: { ok: true, item: itemBrief(item, actorId) } }
  }
  if (operation === 'restore') {
    if (item.holderId !== actorId || !item.trashedAt) throw Error('回收站里没有你持有的这件')
    item.trashedAt = null
    item.updatedAt = nowIso
    return { changed: true, result: { ok: true, item: itemBrief(item, actorId), message: '物品恢复回柜子了' } }
  }
  if (operation === 'purge') {
    if (item.holderId !== actorId || !item.trashedAt) throw Error('只能彻底删回收站里自己持有的物品')
    if (args.confirm !== true) throw Error('彻底删除要确认：带 confirm=true')
    state.items = state.items.filter(row => row.id !== item.id)
    state.purgedIds = [...new Set([...state.purgedIds, item.id])]
    return { changed: true, result: { ok: true, message: '物品已彻底删掉' } }
  }
  if (!mine) throw Error(canSee ? '这是别人分享给你看的（只读），改不了' : '这件物品不在你手里')
  if (lockedLetter) {
    throw Error('这是包裹里的东西，信还没送达，期间不能转手/分享/删除/改动；' +
      (lockedLetter.status === 'draft' ? '要改先丢弃未寄出的包裹草稿' : '封存后等送达自动转手'))
  }
  if (operation === 'gift') {
    const to = resolvePerson(args.to, actorId, assistants, userName)
    if (to.id === actorId) throw Error('不能送给自己')
    item.provenance.push({
      at: nowIso, event: '赠送',
      fromId: actorId, fromName: actorNameOf(actorId, assistants, userName),
      toId: to.id, toName: to.name, note: trimmed(args.note, 2000),
    })
    item.holderId = to.id
    item.holderName = to.name
    if (args.note !== undefined) item.note = str(args.note, 4000)
    item.displayed = false
    item.favorite = false
    item.sharedTo = []
    item.updatedAt = nowIso
    return { changed: true, result: { ok: true, item: itemBrief(item, actorId), message: '送出去了，现在在' + to.name + '手里，来历记了一笔。' } }
  }
  if (operation === 'favorite' || operation === 'display') {
    const field = operation === 'favorite' ? 'favorite' : 'displayed'
    item[field] = args.on !== undefined ? args.on === true : !item[field]
    item.updatedAt = nowIso
    return { changed: true, result: { ok: true, item: itemBrief(item, actorId) } }
  }
  if (operation === 'share' || operation === 'unshare') {
    const to = resolvePerson(args.to, actorId, assistants, userName)
    if (to.id === actorId) throw Error('不用分享给自己')
    item.sharedTo = operation === 'share'
      ? [...new Set([...item.sharedTo, to.id])].slice(0, 8)
      : item.sharedTo.filter(row => row !== to.id)
    item.updatedAt = nowIso
    return {
      changed: true,
      result: { ok: true, item: itemBrief(item, actorId), message: operation === 'share' ? '分享给' + to.name + '看了（只读）' : '取消分享了' },
    }
  }
  if (operation === 'update') {
    if (args.name !== undefined && trimmed(args.name, 120)) item.name = trimmed(args.name, 120)
    if (args.description !== undefined) item.description = str(args.description, 4000)
    if (args.image !== undefined) item.image = imageValue(args.image)
    if (args.note !== undefined) item.note = str(args.note, 4000)
    item.updatedAt = nowIso
    return { changed: true, result: { ok: true, item: itemBrief(item, actorId) } }
  }
  if (operation === 'trash') {
    item.trashedAt = nowIso
    item.updatedAt = nowIso
    return { changed: true, result: { ok: true, message: '物品进了回收站，可恢复' } }
  }
  throw Error('collection_cabinet operation 无效')
}

// 界面与工具共用同一入口：state 已 normalize/settle，返回 changed。
export function applyHomeOperation(state, name, args, ctx) {
  const input = args && typeof args === 'object' ? args : {}
  if (name === 'fridge_notes') return runFridge(state, input, ctx)
  if (name === 'post_office') return runPost(state, input, ctx)
  if (name === 'collection_cabinet') return runCabinet(state, input, ctx)
  throw Error('未知冰箱贴/邮局/收藏柜工具')
}

// 唯一写路径（审计高风险5）：UI（actor=user）、助手工具（私聊/
// 群聊/自主）、到期结算全部进同一条串行队列，每件都在队列里
// 「读最新 → 结算/变更 → 持久化」，绝不拿渲染快照或队列外读到的
// 旧状态整份覆盖——此前 UI 用 loaded.state 快照直写，与助手工具
// 并发时双方都报成功、后写者把先写者的便签整张吞掉。
// actorId 只认调用方绑定的身份（UI 固定 user、工具绑会话助手），
// 演员权限在 applyHomeOperation 内按 actorId 判，不因共用路径放宽。
// save 查返回值，不假成功；队列在 save 真落盘后才放行下一件。
let homeWriteTail = Promise.resolve()
function enqueueHomeWrite(job) {
  const run = homeWriteTail.then(job)
  homeWriteTail = run.catch(() => {})
  return run
}
async function mutateHomeLifeOnce({ load, save, now }, mutate) {
  const { state, broken } = normalizeHomeLifeState(load())
  if (broken) throw Error('冰箱贴/邮局/收藏柜数据损坏，原文已保留，暂停读写以免覆盖；请在小手机里查看提示')
  const at = now instanceof Date ? now : new Date()
  const settled = settleHomeLife(state, at)
  const outcome = mutate(state, at)
  if (outcome.changed || settled) {
    let status
    try { status = await save(JSON.stringify(state)) }
    catch (error) { throw Error('落盘失败，未保存：' + (error instanceof Error ? error.message : String(error))) }
    if (status === 'skipped-unwarmed' || status === 'superseded') {
      throw Error('落盘失败，未保存：数据未落盘（' + status + '），请重试')
    }
  }
  return { ...outcome, settled, state }
}
export function runHomeTool(name, args, options = {}) {
  return enqueueHomeWrite(async () => {
    const { actorId, assistants = [], userName = '' } = options
    if (!actorId) throw Error('冰箱贴/邮局/收藏柜工具需要当前身份')
    const outcome = await mutateHomeLifeOnce(options, (state, at) =>
      applyHomeOperation(state, name, args, { actorId, assistants, userName, now: at }))
    return outcome.result
  })
}
// 到期结算也走同一队列：与贴便签/寄信/送物品并发时按序读最新，
// 结算结果与并发变更都保留，不互相覆盖。返回 {settled,state}，
// 调用方据 settled 广播刷新；broken 时抛错、原文不动。
export function runHomeSettlement(options = {}) {
  return enqueueHomeWrite(async () => {
    const outcome = await mutateHomeLifeOnce(options, () => ({ changed: false }))
    return { settled: outcome.settled, state: outcome.state }
  })
}
