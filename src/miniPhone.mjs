// 小手机侧边纸质索引签多空间：1 个公共客厅 + 2 个私人房间。
// 私人房间按 stable assistantId 绑定（01/02 不显示名字），助手只能改
// 自己房间的桌面（壁纸/便签/文件夹/图标摆放），他只串门查看、不编辑。
// 公共页按顾惟 2026-12-17 范围裁剪只放现有日历与小游戏那排，不在此
// 数据里塞游戏卡片等新内容。状态经 idbStateStore 大镜像层落 IndexedDB
// （key ai-home.miniPhone.v1，强制 indexed），随整体备份导出/导入。
export const MINI_PHONE_KEY = 'ai-home.miniPhone.v1'
export const MINI_PHONE_UPDATED = 'qijian:mini-phone-updated'
export const SPACE_IDS = ['public', 'space_1', 'space_2']
const TAB_LABELS = { public: '○', space_1: '01', space_2: '02' }
const DEFAULT_BG = { public: '', space_1: '#f4ecdd', space_2: '#e6e9e2' }
const MAX_ITEMS = 60

const str = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const color = value => {
  const text = str(value, 32)
  return /^#[0-9a-f]{3,8}$/i.test(text) || /^rgba?\([\d\s.,%]+\)$/i.test(text) ? text : ''
}
// 侧签吸色后符号自动反色：按背景明度选深/浅字。
export function contrastText(bg) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(bg || ''))
  if (!match) return ''
  const n = parseInt(match[1], 16)
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return lum > 0.62 ? '#4a4238' : '#f7f2e7'
}
function cleanItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const kind = ['note', 'folder', 'widget'].includes(raw.kind) ? raw.kind : null
  const id = str(raw.id, 80)
  if (!kind || !id) return null
  const item = {
    id, kind,
    title: str(raw.title, 40),
    text: str(raw.text, 600),
    icon: str(raw.icon, 8),
    size: ['s', 'm', 'l'].includes(raw.size) ? raw.size : 'm',
    folderId: str(raw.folderId, 80) || null,
  }
  if (kind === 'widget') {
    item.refId = str(raw.refId, 80)
    if (!item.refId) return null
  }
  return item
}
function cleanSpace(id, raw) {
  const space = raw && typeof raw === 'object' ? raw : {}
  const items = (Array.isArray(space.items) ? space.items : []).map(cleanItem).filter(Boolean).slice(0, MAX_ITEMS)
  const folderIds = new Set(items.filter(item => item.kind === 'folder').map(item => item.id))
  for (const item of items) if (item.folderId && !folderIds.has(item.folderId)) item.folderId = null
  return {
    id, tabLabel: TAB_LABELS[id],
    assistantId: str(space.assistantId, 180),
    themeBgColor: color(space.themeBgColor) || DEFAULT_BG[id],
    themeTextColor: contrastText(color(space.themeBgColor) || DEFAULT_BG[id]),
    wallpaperText: str(space.wallpaperText, 24),
    note: str(space.note, 120),
    items,
    hasUnreadUpdate: space.hasUnreadUpdate === true,
    lastUpdatedAt: typeof space.lastUpdatedAt === 'string' ? space.lastUpdatedAt : null,
  }
}
// assistants: [{id}] 顺序即 01/02 初始绑定；已存绑定只要助手还在就保持，
// 助手增删时未绑定的房间按顺序补位，不串房。
export function normalizeMiniPhone(raw, assistants = []) {
  let data = raw
  if (typeof raw === 'string') { try { data = JSON.parse(raw) } catch { data = null } }
  const source = data && typeof data === 'object' && data.spaces && typeof data.spaces === 'object' ? data : {}
  const spaces = {}
  for (const id of SPACE_IDS) spaces[id] = cleanSpace(id, source.spaces?.[id])
  const ids = (assistants || []).map(row => String(row?.id || '')).filter(Boolean).slice(0, 2)
  const bound = new Set()
  for (const id of ['space_1', 'space_2']) {
    if (spaces[id].assistantId && ids.includes(spaces[id].assistantId) && !bound.has(spaces[id].assistantId)) {
      bound.add(spaces[id].assistantId)
    } else spaces[id].assistantId = ''
  }
  for (const id of ['space_1', 'space_2']) {
    if (!spaces[id].assistantId) {
      const next = ids.find(assistantId => !bound.has(assistantId))
      if (next) { spaces[id].assistantId = next; bound.add(next) }
    }
  }
  return {
    version: 1,
    activeSpaceId: SPACE_IDS.includes(source.activeSpaceId) ? source.activeSpaceId : 'public',
    openFolderId: str(source.openFolderId, 80) || null,
    spaces,
  }
}
export function spaceForAssistant(state, assistantId) {
  return ['space_1', 'space_2'].map(id => state.spaces[id]).find(space => space.assistantId === assistantId) || null
}
const newId = () => 'mp-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)

function ownSpace(state, assistantId, args) {
  if (args && (args.assistantId !== undefined && args.assistantId !== assistantId)) {
    throw Error('只能改自己房间的桌面，不能改另一位的')
  }
  const space = spaceForAssistant(state, assistantId)
  if (!space) throw Error('当前助手还没有自己的小手机房间')
  if (args && args.spaceId !== undefined && args.spaceId !== space.id) {
    throw Error('只能改自己房间的桌面，不能改另一位的')
  }
  return space
}
function touch(space, now) {
  space.hasUnreadUpdate = true
  space.lastUpdatedAt = now
  space.themeTextColor = contrastText(space.themeBgColor)
}
function viewOf(space, widgets) {
  return {
    spaceId: space.id, tabLabel: space.tabLabel, themeBgColor: space.themeBgColor,
    wallpaperText: space.wallpaperText, note: space.note,
    items: space.items.map(item => ({ ...item })),
    widgets: (widgets || []).map(row => ({ id: row.id, title: row.title })),
    lastUpdatedAt: space.lastUpdatedAt,
  }
}
// 助手工具执行：只动自己房间；view 只读。widgets 为自己现有自定义组件
// [{id,title}]，供 move_item 把应用收进文件夹。返回 {state,result,changed}。
export function applyMiniPhoneOperation(state, assistantId, args = {}, { widgets = [], now = new Date().toISOString() } = {}) {
  const next = normalizeMiniPhone(JSON.parse(JSON.stringify(state)), [
    { id: state.spaces.space_1.assistantId }, { id: state.spaces.space_2.assistantId },
  ].filter(row => row.id))
  const space = ownSpace(next, assistantId, args)
  const operation = str(args.operation, 32) || 'view'
  if (operation === 'view') return { state: next, result: { ok: true, ...viewOf(space, widgets) }, changed: false }
  const find = id => space.items.find(item => item.id === id)
  const requireTitle = (value, fallback) => {
    const title = str(value, 40) || fallback
    if (!title) throw Error('需要一个名称')
    return title
  }
  let result
  if (operation === 'set_wallpaper') {
    if (args.themeBgColor !== undefined) {
      const bg = color(args.themeBgColor)
      if (!bg) throw Error('壁纸底色需为 #hex 或 rgb() 颜色')
      space.themeBgColor = bg
    }
    if (args.wallpaperText !== undefined) space.wallpaperText = str(args.wallpaperText, 24)
    if (args.note !== undefined) space.note = str(args.note, 120)
    result = { ok: true, message: '自己房间的壁纸已更新', themeBgColor: space.themeBgColor }
  } else if (operation === 'add_note' || operation === 'create_folder') {
    if (space.items.length >= MAX_ITEMS) throw Error('桌面放满了，先删掉一些再放')
    const item = cleanItem({
      id: newId(), kind: operation === 'add_note' ? 'note' : 'folder',
      title: requireTitle(args.title, operation === 'add_note' ? '便签' : '文件夹'),
      text: args.text, icon: args.icon, size: args.size,
      folderId: operation === 'add_note' ? args.folderId : null,
    })
    if (item.folderId && find(item.folderId)?.kind !== 'folder') throw Error('目标文件夹不存在')
    space.items.push(item)
    result = { ok: true, id: item.id, message: operation === 'add_note' ? '便签已放到自己桌面' : '文件夹已建好' }
  } else if (operation === 'update_item') {
    const item = find(str(args.id, 80))
    if (!item) throw Error('桌面上没有这个东西')
    if (args.title !== undefined) item.title = requireTitle(args.title, item.title)
    if (args.text !== undefined) item.text = str(args.text, 600)
    if (args.icon !== undefined) item.icon = str(args.icon, 8)
    if (args.size !== undefined) item.size = ['s', 'm', 'l'].includes(args.size) ? args.size : item.size
    result = { ok: true, id: item.id, message: '已更新' }
  } else if (operation === 'remove_item') {
    const item = find(str(args.id, 80))
    if (!item) throw Error('桌面上没有这个东西')
    // 删文件夹不删里面的东西：子项回到桌面顶层。
    for (const child of space.items) if (child.folderId === item.id) child.folderId = null
    space.items = space.items.filter(row => row.id !== item.id)
    result = { ok: true, message: item.kind === 'widget' ? '应用已移回桌面' : '已移除' }
  } else if (operation === 'move_item') {
    const folderId = args.folderId === null || args.folderId === '' || args.folderId === undefined
      ? null : str(args.folderId, 80)
    if (folderId && find(folderId)?.kind !== 'folder') throw Error('目标文件夹不存在')
    let item = args.id ? find(str(args.id, 80)) : null
    if (!item && args.refId) {
      const refId = str(args.refId, 80)
      if (!(widgets || []).some(row => row.id === refId)) throw Error('这个应用不在你自己的桌面上')
      item = space.items.find(row => row.kind === 'widget' && row.refId === refId)
      if (!item) {
        if (!folderId) return { state: next, result: { ok: true, message: '它本来就在桌面顶层' }, changed: false }
        item = cleanItem({ id: newId(), kind: 'widget', refId, title: str(args.title, 40), icon: args.icon, folderId })
        space.items.push(item)
        touch(space, now)
        return { state: next, result: { ok: true, id: item.id, message: '应用已收进文件夹' }, changed: true }
      }
    }
    if (!item) throw Error('桌面上没有这个东西')
    if (item.kind === 'folder' && folderId) throw Error('文件夹不能再套进文件夹')
    if (item.kind === 'widget' && !folderId) {
      space.items = space.items.filter(row => row.id !== item.id)
      result = { ok: true, message: '应用已移回桌面顶层' }
    } else {
      item.folderId = folderId
      result = { ok: true, id: item.id, message: folderId ? '已收进文件夹' : '已移回桌面顶层' }
    }
  } else if (operation === 'reorder') {
    const ids = Array.isArray(args.ids) ? args.ids.map(id => str(id, 80)).filter(Boolean) : []
    const top = space.items.filter(item => !item.folderId)
    const rest = space.items.filter(item => item.folderId)
    const byId = new Map(top.map(item => [item.id, item]))
    const ordered = ids.map(id => byId.get(id)).filter(Boolean)
    for (const item of top) if (!ordered.includes(item)) ordered.push(item)
    space.items = [...ordered, ...rest]
    result = { ok: true, message: '桌面摆放顺序已更新' }
  } else {
    throw Error('不支持的桌面操作：' + operation)
  }
  touch(space, now)
  return { state: next, result, changed: true }
}
// 他进该空间后消除呼吸微光点；activeSpaceId 一并记录（下次打开停在哪）。
export function enterSpace(state, spaceId) {
  const next = normalizeMiniPhone(JSON.parse(JSON.stringify(state)), [
    { id: state.spaces.space_1.assistantId }, { id: state.spaces.space_2.assistantId },
  ].filter(row => row.id))
  if (!SPACE_IDS.includes(spaceId)) return next
  next.activeSpaceId = spaceId
  next.spaces[spaceId].hasUnreadUpdate = false
  if (next.openFolderId && !next.spaces[spaceId].items.some(item => item.id === next.openFolderId)) {
    next.openFolderId = null
  }
  return next
}
