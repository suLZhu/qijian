// 小手机侧边纸质索引签多空间：1 个公共客厅 + 2 个私人房间。
// 私人空间 100% 数据驱动（209）：前端只做画布渲染器，壁纸/图标/组件/
// 文案/排版全由 IDB 配置 JSON 决定，助手用 mini_phone_desktop 增删改排
// 自己房间。初始 items:[] 完全为空，不塞默认图标；空时才显示空态提示。
// 旧数据（206/207 的 note/folder/widget + folderId + wallpaperText）
// 在 normalize 时无损迁移到 v2 结构。状态经 idbStateStore 大镜像层落
// IndexedDB（key ai-home.miniPhone.v1，强制 indexed），随整体备份导出/导入。
export const MINI_PHONE_KEY = 'ai-home.miniPhone.v1'
export const MINI_PHONE_UPDATED = 'qijian:mini-phone-updated'
export const SPACE_IDS = ['public', 'space_1', 'space_2']
export const ITEM_TYPES = ['icon', 'folder', 'note', 'photo', 'widget']
export const ITEM_SIZES = ['1x1', '2x1', '2x2', '4x1', '4x2']
const TAB_LABELS = { public: '○', space_1: '01', space_2: '02' }
const DEFAULT_BG = { public: '', space_1: '#f4ecdd', space_2: '#e6e9e2' }
const MAX_ITEMS = 120
const BUILTIN_ACTIONS = ['messages', 'phone-call', 'memory', 'dream', 'album', 'sugar-jar', 'study', 'coread', 'candy']

const str = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const color = value => {
  const text = str(value, 32)
  return /^#[0-9a-f]{3,8}$/i.test(text) || /^rgba?\([\d\s.,%]+\)$/i.test(text) ? text : ''
}
const imageUrl = value => {
  const text = str(value, 2_000_000)
  return /^https?:\/\/\S+$/i.test(text) || /^data:image\/[a-z+.-]+(;[^,]*)?,/i.test(text) || /^blob:\S+$/i.test(text) ? text : ''
}
// 侧签吸色后符号自动反色：按背景明度选深/浅字。
export function contrastText(bg) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(bg || ''))
  if (!match) return ''
  const n = parseInt(match[1], 16)
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255
  return lum > 0.62 ? '#4a4238' : '#f7f2e7'
}
function cleanSize(raw, type) {
  const text = str(raw, 8).replace('×', 'x')
  if (ITEM_SIZES.includes(text)) return text
  // 旧 s/m/l 迁移
  if (text === 's') return '1x1'
  if (text === 'l') return type === 'note' ? '2x2' : '2x1'
  if (text === 'm') return type === 'note' ? '2x1' : '1x1'
  return type === 'note' || type === 'photo' ? '2x2' : '1x1'
}
function cleanAction(raw) {
  if (!raw || typeof raw !== 'object') return { kind: 'none', target: '' }
  const kind = ['builtin', 'app', 'url', 'none'].includes(raw.kind) ? raw.kind : 'none'
  let target = str(raw.target, 600)
  if (kind === 'builtin' && !BUILTIN_ACTIONS.includes(target)) return { kind: 'none', target: '' }
  if (kind === 'url' && !/^https?:\/\/\S+$/i.test(target)) return { kind: 'none', target: '' }
  if (kind === 'none') target = ''
  return { kind, target }
}
function cleanProps(type, rawProps, flat) {
  const p = { ...(flat || {}), ...(rawProps && typeof rawProps === 'object' ? rawProps : {}) }
  if (type === 'icon') return {
    label: str(p.label ?? p.title ?? p.name, 40),
    // 图标可选：不填自动用名称首字占位，不因缺图标整项被拒（219）。
    emoji: str(p.emoji ?? p.icon, 8) || [...str(p.label ?? p.title ?? p.name, 40)][0] || '✦',
    image: imageUrl(p.image),
    action: cleanAction(p.action),
  }
  if (type === 'folder') return {
    label: str(p.label ?? p.title ?? p.name, 40) || '文件夹',
    emoji: str(p.emoji ?? p.icon, 8) || '🗂',
    image: imageUrl(p.image),
    children: Array.isArray(p.children)
      ? p.children.map(child => cleanItem(child)).filter(Boolean) : [],
  }
  if (type === 'note') return {
    title: str(p.title ?? p.label, 40),
    text: str(p.text, 600),
    emoji: str(p.emoji ?? p.icon, 8),
    bg: color(p.bg),
    paper: ['plain', 'sticky', 'kraft', 'lined'].includes(p.paper) ? p.paper : 'plain',
  }
  if (type === 'photo') return {
    image: imageUrl(p.image ?? p.src),
    caption: str(p.caption ?? p.text ?? p.title, 120),
  }
  // widget：status 状态 / countdown 倒数日 / code 代码片段 / app 已有自定义应用
  // variant=app 但没给 refId（还没有现成应用/图标）时降级为状态小组件
  // 直接生成，不整项拒绝；之后可用 phone_widget_mount 建真应用再挂。
  const variant = ['status', 'countdown', 'code', 'app', 'candy'].includes(p.variant)
    ? p.variant : (p.refId ? 'app' : 'status')
  return {
    variant: variant === 'app' && !str(p.refId, 80) ? 'status' : variant,
    title: str(p.title ?? p.label, 40),
    text: str(p.text, 600),
    emoji: str(p.emoji ?? p.icon, 8) || (variant === 'candy' || (variant === 'app' && str(p.refId, 80)) ? '' : '🧩'),
    bg: color(p.bg),
    targetDate: str(p.targetDate ?? p.date, 32),
    code: str(p.code, 4000),
    refId: str(p.refId, 80),
  }
}
function cleanItem(raw) {
  if (!raw || typeof raw !== 'object') return null
  const type = ITEM_TYPES.includes(raw.type) ? raw.type
    : ITEM_TYPES.includes(raw.kind) ? raw.kind : null
  const id = str(raw.id, 80)
  if (!type || !id) return null
  const props = cleanProps(type, raw.props, raw)
  if (type === 'photo' && !props.image) return null
  return { id, type, size: cleanSize(raw.size, type), props, _folderId: str(raw.folderId, 80) || null }
}
function stripInternal(item) {
  const { _folderId, ...rest } = item
  if (rest.type === 'folder') rest.props = { ...rest.props, children: rest.props.children.map(stripInternal) }
  return rest
}
function cleanItems(rawItems) {
  const items = (Array.isArray(rawItems) ? rawItems : []).map(item => cleanItem(item)).filter(Boolean)
  // 旧 folderId 子项迁进文件夹 props.children，不丢。
  const folders = new Map(items.filter(item => item.type === 'folder').map(item => [item.id, item]))
  const top = []
  for (const item of items) {
    if (item._folderId && folders.has(item._folderId) && item.type !== 'folder') {
      folders.get(item._folderId).props.children.push(item)
    } else top.push(item)
  }
  const seen = new Set()
  const dedupe = list => list.filter(item => {
    if (seen.has(item.id)) return false
    seen.add(item.id)
    if (item.type === 'folder') item.props.children = dedupe(item.props.children)
    return true
  })
  // 旧迁移曾忽略 icon.action，自动再挂 app-<id>。只收掉这个可识别
  // 的自动重复图标；保留明确自定义的图标、应用定义及所有运行存档。
  const aliases=new Set()
  const collect=list=>list.forEach(row=>{
    if(row.type==='icon'&&row.props.action?.kind==='app')aliases.add(row.props.action.target)
    if(row.type==='folder')collect(row.props.children)
  })
  collect(top)
  const removeGenerated=list=>list.filter(row=>{
    if(row.type==='folder')row.props.children=removeGenerated(row.props.children)
    return !(row.type==='widget'&&row.props.variant==='app'&&row.id==='app-'+row.props.refId&&aliases.has(row.props.refId))
  })
  return dedupe(removeGenerated(top)).map(stripInternal)
}
function cleanWallpaper(id, space) {
  const raw = space.wallpaper && typeof space.wallpaper === 'object' ? space.wallpaper : {}
  const mode = ['color', 'gradient', 'image'].includes(raw.mode) ? raw.mode : 'color'
  const gradientRaw = raw.gradient && typeof raw.gradient === 'object' ? raw.gradient : {}
  const wallpaper = {
    mode,
    color: color(raw.color) || color(space.themeBgColor) || DEFAULT_BG[id],
    gradient: {
      from: color(gradientRaw.from) || color(raw.gradientFrom) || DEFAULT_BG[id] || '#f4ecdd',
      to: color(gradientRaw.to) || color(raw.gradientTo) || '#e6e9e2',
      angle: Number.isFinite(Number(gradientRaw.angle ?? raw.gradientAngle))
        ? Math.max(0, Math.min(360, Number(gradientRaw.angle ?? raw.gradientAngle))) : 160,
    },
    image: imageUrl(raw.image),
    text: str(raw.text ?? space.wallpaperText, 24),
    note: str(raw.note ?? space.note, 120),
  }
  if (wallpaper.mode === 'image' && !wallpaper.image) wallpaper.mode = 'color'
  // themeBgColor 供索引签吸色：纯色取色、渐变取起始色、图片取已提取主色。
  const themeBgColor = wallpaper.mode === 'gradient' ? wallpaper.gradient.from
    : wallpaper.mode === 'image' ? (color(raw.themeBgColor) || color(space.themeBgColor) || wallpaper.color)
    : wallpaper.color
  return { wallpaper, themeBgColor }
}
function cleanSpace(id, raw) {
  const space = raw && typeof raw === 'object' ? raw : {}
  const { wallpaper, themeBgColor } = cleanWallpaper(id, space)
  return {
    id, tabLabel: TAB_LABELS[id],
    assistantId: str(space.assistantId, 180),
    wallpaper,
    themeBgColor,
    themeTextColor: contrastText(themeBgColor),
    // 旧字段镜像保留，旧备份/旧代码读到不空。
    wallpaperText: wallpaper.text,
    note: wallpaper.note,
    items: cleanItems(space.items),
    appsMigrated: space.appsMigrated === true,
    hasUnreadUpdate: space.hasUnreadUpdate === true,
    lastUpdatedAt: typeof space.lastUpdatedAt === 'string' ? space.lastUpdatedAt : null,
  }
}
// assistants: [{id}] 顺序即 01/02 初始绑定；已存绑定只要助手还在就保持，
// 助手增删时未绑定的房间按顺序补位，不串房。初始 items 完全为空。
export function normalizeMiniPhone(raw, assistants = []) {
  let data = raw
  // 区分无数据与读坏：null/空串/空对象 = 无数据（空房间）；
  // 有内容但解析不出或形状不对 = broken，保留原文、禁止自动写回覆盖。
  let broken = false
  if (typeof raw === 'string') {
    if (!raw.trim()) data = null
    else { try { data = JSON.parse(raw) } catch { data = null; broken = true } }
  }
  if (data && typeof data === 'object' && data.broken === true) broken = true
  if (data != null && (typeof data !== 'object' || Array.isArray(data) ||
    (Object.keys(data).length && !(data.spaces && typeof data.spaces === 'object' && !Array.isArray(data.spaces))))) broken = true
  const source = data && typeof data === 'object' && data.spaces && typeof data.spaces === 'object' ? data : {}
  const spaces = {}
  for (const id of SPACE_IDS) spaces[id] = cleanSpace(id, source.spaces?.[id])
  const ids = (assistants || []).map(row => String(row?.id || '')).filter(Boolean).slice(0, 2)
  // 空房可补位；曾有主人的房间要按原身份保留，不能把旧主人的私人
  // 便签/照片/积木交给新主人。恢复旧助手时可重新领回自己的房间。
  const detachedSpaces = Object.create(null)
  for (const [owner, room] of Object.entries(source.detachedSpaces || {})) {
    if (owner && room?.assistantId === owner) detachedSpaces[owner] = cleanSpace('space_1', room)
  }
  const bound = new Set()
  for (const id of ['space_1', 'space_2']) {
    const owner = spaces[id].assistantId
    if (owner && ids.includes(owner) && !bound.has(owner)) {
      bound.add(owner); delete detachedSpaces[owner]
    } else if (owner) {
      if (!bound.has(owner)) detachedSpaces[owner] = spaces[id]
      spaces[id] = cleanSpace(id, null)
    }
  }
  for (const id of ['space_1', 'space_2']) {
    if (!spaces[id].assistantId) {
      const next = ids.find(assistantId => !bound.has(assistantId))
      if (next) {
        if (detachedSpaces[next]) { spaces[id] = cleanSpace(id, detachedSpaces[next]); delete detachedSpaces[next] }
        spaces[id].assistantId = next; bound.add(next)
      }
    }
  }
  return {
    version: 2,
    activeSpaceId: SPACE_IDS.includes(source.activeSpaceId) ? source.activeSpaceId : 'public',
    openFolderId: str(source.openFolderId, 80) || null,
    spaces,
    ...(Object.keys(detachedSpaces).length ? {detachedSpaces} : {}),
    ...(broken ? { broken: true, brokenRaw: typeof raw === 'string' ? raw : (data?.brokenRaw ?? null) } : {}),
  }
}
export function spaceForAssistant(state, assistantId) {
  return ['space_1', 'space_2'].map(id => state.spaces[id]).find(space => space.assistantId === assistantId) || null
}
const newId = () => 'mp-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4)
const cloneState = state => normalizeMiniPhone(JSON.parse(JSON.stringify(state)), [
  { id: state.spaces.space_1.assistantId }, { id: state.spaces.space_2.assistantId },
].filter(row => row.id))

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
  space.wallpaperText = space.wallpaper.text
  space.note = space.wallpaper.note
}
function viewOf(space, widgets) {
  return {
    spaceId: space.id, tabLabel: space.tabLabel,
    wallpaper: JSON.parse(JSON.stringify(space.wallpaper)),
    themeBgColor: space.themeBgColor,
    items: JSON.parse(JSON.stringify(space.items)),
    widgets: (widgets || []).map(row => ({ id: row.id, title: row.title })),
    lastUpdatedAt: space.lastUpdatedAt,
  }
}
// 递归找积木，返回 {item,parentList}；parentList 为所在数组（顶层或文件夹 children）。
function locate(space, id) {
  const walk = list => {
    for (const item of list) {
      if (item.id === id) return { item, parentList: list }
      if (item.type === 'folder') {
        const found = walk(item.props.children)
        if (found) return found
      }
    }
    return null
  }
  return walk(space.items)
}
function countItems(list) {
  return list.reduce((sum, item) => sum + 1 + (item.type === 'folder' ? countItems(item.props.children) : 0), 0)
}
// 已有自定义应用迁进 items（只迁一次，appsMigrated 标记）；新挂组件时
// ensureAppItem 把单个应用补进自己房间。返回是否改动。
export function appRefOf(item) {
  return item?.type==='widget'&&item.props?.variant==='app'?item.props.refId
    :item?.type==='icon'&&item.props?.action?.kind==='app'?item.props.action.target:null
}
function findAppItem(items, refId) {
  for (const item of items || []) {
    if (appRefOf(item) === refId) return item
    const nested = item?.props?.children
    if (Array.isArray(nested)) { const hit = findAppItem(nested, refId); if (hit) return hit }
  }
  return null
}
export function ensureAppItems(state, assistantId, widgets) {
  const space = spaceForAssistant(state, assistantId)
  if (!space) return false
  let changed = false
  const newRefs=new Set((widgets||[]).filter(row=>row?.id&&!findAppItem(space.items,row.id)).map(row=>row.id))
  if(countItems(space.items)+newRefs.size>MAX_ITEMS)throw Error('桌面放满了，应用尚未挂载')
  for (const row of widgets || []) {
    if (!row?.id) continue
    const existing = findAppItem(space.items, row.id)
    if (existing?.type==='widget') {
      // 已有积木同步真实标题/图标，ref 与标题不一致时不再挂错名。
      const title = str(row.title, 40), emoji = str(row.emoji, 8)
      if (title && existing.props.title !== title) { existing.props.title = title; changed = true }
      if (emoji && existing.props.emoji !== emoji) { existing.props.emoji = emoji; changed = true }
    }
    if (!existing) {
      if (countItems(space.items) >= MAX_ITEMS) throw Error('桌面放满了，应用尚未挂载')
      if(locate(space,'app-'+row.id))throw Error('应用图标编号已被占用，请先改名或移除冲突图标')
      space.items.push({
        id: 'app-' + row.id, type: 'widget', size: '1x1',
        props: { variant: 'app', title: str(row.title, 40), text: '', emoji: str(row.emoji, 8), bg: '', targetDate: '', code: '', refId: row.id },
      })
      changed = true
    }
  }
  if (!space.appsMigrated) { space.appsMigrated = true; changed = true }
  return changed
}
// 助手工具执行：只动自己房间；view 只读。widgets 为自己现有自定义组件
// [{id,title}]。新操作 set_wallpaper/upsert_item/remove_item/reorder_items，
// 旧 add_note/create_folder/update_item/move_item/reorder 兼容映射。
// 返回 {state,result,changed}。
export function applyMiniPhoneOperation(state, assistantId, args = {}, { widgets = [], now = new Date().toISOString() } = {}) {
  if (state?.broken) throw Error('小手机数据损坏，原文已保留，暂停改动桌面以免覆盖')
  const next = cloneState(state)
  const space = ownSpace(next, assistantId, args)
  const operation = str(args.operation, 32) || 'view'
  if (operation === 'view') return { state: next, result: { ok: true, ...viewOf(space, widgets) }, changed: false }
  let result
  if (operation === 'set_wallpaper') {
    const input = args.wallpaper && typeof args.wallpaper === 'object' ? args.wallpaper : args
    const merged = {
      ...space.wallpaper, ...input,
      gradient: { ...space.wallpaper.gradient, ...(input.gradient && typeof input.gradient === 'object' ? input.gradient : {}) },
      // 旧字段名兼容
      ...(args.themeBgColor !== undefined ? { color: args.themeBgColor, mode: input.mode || 'color' } : {}),
      ...(args.wallpaperText !== undefined ? { text: args.wallpaperText } : {}),
      ...(args.note !== undefined ? { note: args.note } : {}),
    }
    if (input.mode === 'image' && !imageUrl(input.image)) throw Error('图片壁纸需要 image（https 链接或 data:image）')
    if (input.mode === 'color' && input.color !== undefined && !color(input.color)) throw Error('壁纸底色需为 #hex 或 rgb() 颜色')
    const cleaned = cleanWallpaper(space.id, { wallpaper: merged, themeBgColor: input.themeBgColor })
    space.wallpaper = cleaned.wallpaper
    space.themeBgColor = cleaned.themeBgColor
    result = { ok: true, message: '自己房间的壁纸已更新', wallpaper: space.wallpaper, themeBgColor: space.themeBgColor }
  } else if (operation === 'upsert_item' || operation === 'add_note' || operation === 'create_folder' || operation === 'update_item') {
    const rawItem = args.item && typeof args.item === 'object' ? { ...args.item } : {}
    if (operation === 'add_note') Object.assign(rawItem, { type: 'note', props: { title: args.title || '便签', text: args.text, emoji: args.icon } })
    if (operation === 'create_folder') Object.assign(rawItem, { type: 'folder', props: { label: args.title || '文件夹', emoji: args.icon } })
    if (operation === 'update_item') {
      const found = locate(space, str(args.id, 80))
      if (!found) throw Error('桌面上没有这个东西')
      rawItem.id = found.item.id
      rawItem.type = args.type || found.item.type
      rawItem.size = args.size || found.item.size
      rawItem.props = {
        ...found.item.props,
        ...(args.title !== undefined ? { title: args.title, label: args.title } : {}),
        ...(args.text !== undefined ? { text: args.text } : {}),
        ...(args.icon !== undefined ? { emoji: args.icon } : {}),
        ...(args.props && typeof args.props === 'object' ? args.props : {}),
      }
    }
    if (!rawItem.id) rawItem.id = newId()
    if (args.size !== undefined && rawItem.size === undefined) rawItem.size = args.size
    const validateInput = (row,depth=0) => {
      const kind=row?.type??row?.kind
      const props={...row,...row?.props}
      if(depth>2)throw Error('文件夹层级过深，未改动桌面')
      if(kind==='icon'&&props.action&&props.action.kind!=='none'&&cleanAction(props.action).kind==='none')
        throw Error('不支持的图标路线，未改动桌面')
      if(kind==='folder'&&Array.isArray(props.children))for(const child of props.children){
        if(!cleanItem(child))throw Error('文件夹包含无效积木，未改动桌面')
        validateInput(child,depth+1)
      }
    }
    validateInput(rawItem)
    const item = cleanItem(rawItem)
    if (!item) throw Error(rawItem.type === 'photo'
      ? 'photo 需要 image（https 链接或 data:image）；没有图片可改用 note/widget，图标可选不填自动生成'
      : '积木无效：type 需为 icon/folder/note/photo/widget；图标 emoji 可选，不填自动生成')
    const clean = stripInternal(item)
    const validateRefs = row => {
      const ref = appRefOf(row)
      if (ref !== null && !(widgets || []).some(w => w.id === ref)) throw Error('这个应用不在你自己的桌面上，请先挂载有效组件')
      if (row.type === 'folder') row.props.children.forEach(validateRefs)
    }
    validateRefs(clean)
    const existing = locate(space, clean.id)
    const incomingIds=new Set(),incomingRefs=new Set()
    const visitIncoming=row=>{
      if(incomingIds.has(row.id))throw Error('积木编号重复，未改动桌面')
      incomingIds.add(row.id)
      const ref=appRefOf(row)
      if(ref!==null){
        if(incomingRefs.has(ref))throw Error('同一应用已有图标，请移动原图标')
        incomingRefs.add(ref)
      }
      if(row.type==='folder')row.props.children.forEach(visitIncoming)
    }
    visitIncoming(clean)
    const checkOutside=row=>{
      if(row===existing?.item)return
      if(incomingIds.has(row.id))throw Error('积木编号已存在，未改动桌面')
      if(incomingRefs.has(appRefOf(row)))throw Error('同一应用已有图标，请移动原图标')
      if(row.type==='folder')row.props.children.forEach(checkOutside)
    }
    space.items.forEach(checkOutside)
    if (existing) {
      if (countItems(space.items) - countItems([existing.item]) + countItems([clean]) > MAX_ITEMS) throw Error('桌面放满了，先删掉一些再放')
      existing.parentList[existing.parentList.indexOf(existing.item)] = clean
      result = { ok: true, id: clean.id, message: '已更新' }
    } else {
      if (countItems(space.items) + countItems([clean]) > MAX_ITEMS) throw Error('桌面放满了，先删掉一些再放')
      const folderId = str(args.folderId ?? rawItem.folderId, 80)
      if (folderId) {
        const folder = locate(space, folderId)?.item
        if (!folder || folder.type !== 'folder') throw Error('目标文件夹不存在')
        if(clean.type==='folder')throw Error('文件夹不能再套进文件夹')
        folder.props.children.push(clean)
      } else space.items.push(clean)
      result = { ok: true, id: clean.id, message: '已放到自己桌面' }
    }
  } else if (operation === 'remove_item') {
    const found = locate(space, str(args.id, 80))
    if (!found) throw Error('桌面上没有这个东西')
    found.parentList.splice(found.parentList.indexOf(found.item), 1)
    // 删文件夹不删里面的东西：子项回到桌面顶层。
    if (found.item.type === 'folder') space.items.push(...found.item.props.children)
    result = { ok: true, message: '已移除' }
  } else if (operation === 'move_item') {
    const folderId = args.folderId === null || args.folderId === '' || args.folderId === undefined
      ? null : str(args.folderId, 80)
    const folder = folderId ? locate(space, folderId)?.item : null
    if (folderId && (!folder || folder.type !== 'folder')) throw Error('目标文件夹不存在')
    let found = args.id ? locate(space, str(args.id, 80)) : null
    if (!found && args.refId) {
      const refId = str(args.refId, 80)
      if (!(widgets || []).some(row => row.id === refId)) throw Error('这个应用不在你自己的桌面上')
      const row=widgets.find(row=>row.id===refId)
      const item=findAppItem(space.items,refId)
      if(item)found=locate(space,item.id)
      else{
        ensureAppItems(next,assistantId,[{...row,title:row.title||args.title,emoji:row.emoji||args.emoji||args.icon}])
        found=locate(space,'app-'+refId)
      }
    }
    if (!found) throw Error('桌面上没有这个东西')
    if (found.item.type === 'folder' && folderId) throw Error('文件夹不能再套进文件夹')
    found.parentList.splice(found.parentList.indexOf(found.item), 1)
    if (folder) folder.props.children.push(found.item)
    else space.items.push(found.item)
    result = { ok: true, id: found.item.id, message: folder ? '已收进文件夹' : '已移回桌面顶层' }
  } else if (operation === 'reorder_items' || operation === 'reorder') {
    const ids = Array.isArray(args.ids) ? args.ids.map(id => str(id, 80)).filter(Boolean) : []
    const byId = new Map(space.items.map(item => [item.id, item]))
    const ordered = [...new Set(ids)].map(id => byId.get(id)).filter(Boolean)
    for (const item of space.items) if (!ordered.includes(item)) ordered.push(item)
    space.items = ordered
    result = { ok: true, message: '桌面摆放顺序已更新' }
  } else {
    throw Error('不支持的桌面操作：' + operation)
  }
  touch(space, now)
  return { state: next, result, changed: true }
}
// 他进该空间后消除呼吸微光点；activeSpaceId 一并记录（下次打开停在哪）。
export function enterSpace(state, spaceId) {
  const next = cloneState(state)
  if (!SPACE_IDS.includes(spaceId)) return next
  next.activeSpaceId = spaceId
  next.spaces[spaceId].hasUnreadUpdate = false
  if (next.openFolderId && !locate(next.spaces[spaceId], next.openFolderId)) {
    next.openFolderId = null
  }
  return next
}
