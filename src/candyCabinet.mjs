// 糖果柜（2026-12-22 路线：书房共读之后）。
//
// 每位助手一座自己的糖果柜：层板、糖罐、糖果、装饰全按 assistantId
// 隔离，工具层只认会话绑定的 assistantId，模型传参里的 owner/assistantId
// 一律不信。糖是他自己从聊天里挑一句真话亲手做的：关联真实消息 ID +
// 快照（原文/发送者/时间/会话），口味形状糖纸位置感想全由他定；
// 系统不自动识别、不做任务、不汇报、不写长期记忆——收藏与否、写什么
// 感想，都是他自己的事（提示词明示，见 App.tsx）。
//
// 铁律：初始是空柜子 + 素材（两层空层板），绝不预建情感糖罐、不预填
// 情话/感想，第一罐第一糖留他自己。
//
// 落盘：单重键 ai-home.candy.v1 走 idbStateStore 大镜像层（spill
// IndexedDB、冷启动结构合并、备份叠回、恢复两阶段）。损坏不覆盖：
// 解析失败标 broken，原文抄 .corrupt-backup，读写全拒。
// 删会话/删消息不清糖：快照保留，回原聊天时界面明示原消息已删。

export const CANDY_KEY = 'ai-home.candy.v1'
export const CANDY_UPDATED = 'qijian:candy-updated'

export const CANDY_SHAPES = ['round', 'oval', 'star', 'heart', 'diamond', 'bear', 'drop', 'square']
export const CANDY_SHAPE_LABELS = {
  round: '圆糖', oval: '椭圆糖', star: '星星糖', heart: '心形糖',
  diamond: '菱形糖', bear: '小熊糖', drop: '水滴糖', square: '方糖',
}
export const JAR_SHAPES = ['round', 'oval', 'square', 'hex', 'apothecary', 'heart']
export const WRAPPER_PATTERNS = ['plain', 'stripe', 'dot', 'check', 'star', 'flower', 'twist']
export const CABINET_MATERIALS = ['原木', '胡桃木', '白漆木', '竹编', '玻璃', '珐琅', '大理石']
export const CABINET_WALLPAPERS = ['素纸', '条纹', '小花', '格纹', '星空', '海浪', '纯色']
export const CABINET_LIGHTING = ['无灯', '暖光灯带', '小串灯', '月亮灯', '烛光']
export const DECOR_KINDS = ['plant', 'book', 'photo', 'clock', 'vase', 'figurine', 'candle', 'ribbon', 'stone', 'other']
export const DECOR_KIND_LABELS = {
  plant: '小盆栽', book: '小书', photo: '小相框', clock: '小钟', vase: '花瓶',
  figurine: '小摆件', candle: '蜡烛', ribbon: '丝带结', stone: '小石头', other: '小物',
}

const MAX_SHELVES = 12
const MAX_JARS = 200
const MAX_CANDIES = 5000
const MAX_DECOR = 200
const MAX_SNAPSHOT_CHARS = 4000

const str = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
const trimmed = (value, max) => str(value, max).trim()
const iso = value => typeof value === 'string' && value ? value : new Date().toISOString()
const num = (value, fallback = 0) => {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
const color = value => {
  const text = trimmed(value, 32)
  return /^#[0-9a-fA-F]{3,8}$/.test(text) || /^[a-zA-Z]{3,24}$/.test(text) ? text : ''
}
let idCounter = 0
export const candyId = prefix =>
  prefix + '-' + Date.now().toString(36) + '-' + (++idCounter).toString(36) +
  Math.random().toString(36).slice(2, 8)

export function emptyCabinet() {
  return {
    decor: { material: '原木', wallpaper: '素纸', shelfStyle: '直板', lighting: '无灯', frameColor: '', note: '' },
    shelves: [
      { id: 'shelf-1', name: '', order: 0 },
      { id: 'shelf-2', name: '', order: 1 },
    ],
    jars: [], candies: [], decorations: [],
    updatedAt: null,
  }
}
export function emptyCandyState() {
  return { version: 1, cabinets: {} }
}

function cleanDecor(raw) {
  const base = emptyCabinet().decor
  if (!raw || typeof raw !== 'object') return base
  return {
    material: CABINET_MATERIALS.includes(raw.material) ? raw.material : trimmed(raw.material, 24) || base.material,
    wallpaper: CABINET_WALLPAPERS.includes(raw.wallpaper) ? raw.wallpaper : trimmed(raw.wallpaper, 24) || base.wallpaper,
    shelfStyle: trimmed(raw.shelfStyle, 24) || base.shelfStyle,
    lighting: CABINET_LIGHTING.includes(raw.lighting) ? raw.lighting : trimmed(raw.lighting, 24) || base.lighting,
    frameColor: color(raw.frameColor),
    note: trimmed(raw.note, 200),
  }
}
function cleanShelf(raw, index) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return { id: raw.id.slice(0, 80), name: trimmed(raw.name, 60), order: num(raw.order, index) }
}
export function cleanJarAppearance(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    shape: JAR_SHAPES.includes(src.shape) ? src.shape : 'round',
    material: trimmed(src.material, 40) || '玻璃',
    lid: trimmed(src.lid, 40) || '木盖',
    label: trimmed(src.label, 60),
    ribbon: trimmed(src.ribbon, 40),
    glassTint: color(src.glassTint),
    accentColor: color(src.accentColor),
  }
}
function cleanJar(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return {
    id: raw.id.slice(0, 80),
    name: trimmed(raw.name, 80) || '未命名糖罐',
    theme: trimmed(raw.theme, 200),
    shelfId: typeof raw.shelfId === 'string' && raw.shelfId ? raw.shelfId.slice(0, 80) : null,
    position: num(raw.position, 0),
    appearance: cleanJarAppearance(raw.appearance),
    trashedAt: typeof raw.trashedAt === 'string' && raw.trashedAt ? raw.trashedAt : null,
    createdAt: iso(raw.createdAt),
    updatedAt: iso(raw.updatedAt || raw.createdAt),
  }
}
export function cleanWrapper(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    color: color(src.color) || '#e8b4b8',
    pattern: WRAPPER_PATTERNS.includes(src.pattern) ? src.pattern : 'plain',
    twist: trimmed(src.twist, 40),
  }
}
function cleanSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null
  const text = str(raw.text, MAX_SNAPSHOT_CHARS)
  if (!text.trim()) return null
  return {
    messageId: trimmed(raw.messageId, 120),
    conversationId: trimmed(raw.conversationId, 160),
    conversationTitle: trimmed(raw.conversationTitle, 120),
    senderId: trimmed(raw.senderId, 80),
    senderName: trimmed(raw.senderName, 60),
    role: raw.role === 'assistant' ? 'assistant' : 'user',
    text,
    at: typeof raw.at === 'string' ? raw.at.slice(0, 40) : '',
    source: raw.source === 'group' ? 'group' : 'private',
  }
}
function cleanCandy(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  const snapshot = cleanSnapshot(raw.snapshot)
  if (!snapshot) return null
  return {
    id: raw.id.slice(0, 80),
    jarId: typeof raw.jarId === 'string' && raw.jarId ? raw.jarId.slice(0, 80) : null,
    flavor: trimmed(raw.flavor, 60),
    shape: CANDY_SHAPES.includes(raw.shape) ? raw.shape : 'round',
    wrapper: cleanWrapper(raw.wrapper),
    position: num(raw.position, 0),
    note: str(raw.note, 4000),
    notes: (Array.isArray(raw.notes) ? raw.notes : [])
      .filter(row => row && typeof row.text === 'string' && row.text.trim())
      .map(row => ({ text: str(row.text, 4000), at: iso(row.at) }))
      .slice(0, 100),
    snapshot,
    idempotencyKey: trimmed(raw.idempotencyKey, 160),
    trashedAt: typeof raw.trashedAt === 'string' && raw.trashedAt ? raw.trashedAt : null,
    createdAt: iso(raw.createdAt),
    updatedAt: iso(raw.updatedAt || raw.createdAt),
  }
}
function cleanDecoration(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return {
    id: raw.id.slice(0, 80),
    kind: DECOR_KINDS.includes(raw.kind) ? raw.kind : 'other',
    label: trimmed(raw.label, 60),
    color: color(raw.color),
    shelfId: typeof raw.shelfId === 'string' && raw.shelfId ? raw.shelfId.slice(0, 80) : null,
    position: num(raw.position, 0),
    size: ['s', 'm', 'l'].includes(raw.size) ? raw.size : 'm',
    createdAt: iso(raw.createdAt),
  }
}

function cleanCabinet(raw) {
  const cabinet = emptyCabinet()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return cabinet
  cabinet.decor = cleanDecor(raw.decor)
  const shelves = (Array.isArray(raw.shelves) ? raw.shelves : [])
    .map(cleanShelf).filter(Boolean).slice(0, MAX_SHELVES)
    .sort((a, b) => a.order - b.order)
  if (shelves.length) cabinet.shelves = shelves
  const shelfIds = new Set(cabinet.shelves.map(row => row.id))
  cabinet.jars = (Array.isArray(raw.jars) ? raw.jars : [])
    .map(cleanJar).filter(Boolean).slice(0, MAX_JARS)
    .map(jar => shelfIds.has(jar.shelfId) ? jar : { ...jar, shelfId: cabinet.shelves[0]?.id || null })
  const jarIds = new Set(cabinet.jars.map(row => row.id))
  cabinet.candies = (Array.isArray(raw.candies) ? raw.candies : [])
    .map(cleanCandy).filter(Boolean).slice(0, MAX_CANDIES)
    .map(candy => jarIds.has(candy.jarId) ? candy : { ...candy, jarId: null })
  cabinet.decorations = (Array.isArray(raw.decorations) ? raw.decorations : [])
    .map(cleanDecoration).filter(Boolean).slice(0, MAX_DECOR)
    .map(row => shelfIds.has(row.shelfId) ? row : { ...row, shelfId: cabinet.shelves[0]?.id || null })
  cabinet.updatedAt = typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : null
  return cabinet
}

// 单个柜子形状坏判定：不是对象，或层板/罐/糖/装饰字段在场却不是
// 数组、装修字段在场却不是对象。缺字段是旧形态（cleanCabinet 补
// 默认），不算坏；字段在场形状不对则整柜隔离，绝不静默变空柜。
export function isBrokenCabinetShape(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true
  for (const field of ['shelves', 'jars', 'candies', 'decorations']) {
    if (raw[field] !== undefined && !Array.isArray(raw[field])) return true
  }
  return raw.decor !== undefined &&
    (!raw.decor || typeof raw.decor !== 'object' || Array.isArray(raw.decor))
}

// 规范化任意来源状态。整体形状不对返回 broken，调用方保留原文、
// 禁止写回，绝不当空柜子覆盖（同书房口径）。单个柜子形状坏则就地
// 隔离：原文原样留在 cabinets[assistantId]（落盘/备份合并都原样
// 带走，不被下次保存覆盖），id 列进 brokenCabinets 报错；其他柜子
// 照常读写。真空柜（无此 id / 字段齐全的空柜）与读不到严格分清。
export function normalizeCandyState(raw) {
  if (raw == null || raw === '') return { state: emptyCandyState(), broken: false, brokenCabinets: [] }
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return { state: emptyCandyState(), broken: true, brokenCabinets: [] } }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !value.cabinets || typeof value.cabinets !== 'object' || Array.isArray(value.cabinets)) {
    return { state: emptyCandyState(), broken: true, brokenCabinets: [] }
  }
  const state = emptyCandyState()
  const brokenCabinets = []
  for (const [assistantId, cabinet] of Object.entries(value.cabinets)) {
    if (!assistantId) continue
    const id = assistantId.slice(0, 80)
    if (isBrokenCabinetShape(cabinet)) {
      state.cabinets[id] = cabinet
      brokenCabinets.push(id)
    } else {
      state.cabinets[id] = cleanCabinet(cabinet)
    }
  }
  return { state, broken: false, brokenCabinets }
}

export function cabinetOf(state, assistantId) {
  const existing = state.cabinets[assistantId]
  if (existing !== undefined && isBrokenCabinetShape(existing)) {
    throw Error('这位助手的糖果柜数据形状损坏，原文已隔离保留，暂停读写以免覆盖；请在糖果柜界面查看提示')
  }
  if (!existing) state.cabinets[assistantId] = emptyCabinet()
  return state.cabinets[assistantId]
}
const liveJars = cabinet => cabinet.jars.filter(jar => !jar.trashedAt)
const liveCandies = cabinet => cabinet.candies.filter(candy => !candy.trashedAt)
export const jarCandies = (cabinet, jarId) =>
  liveCandies(cabinet).filter(candy => candy.jarId === jarId)
    .sort((a, b) => a.position - b.position || String(a.createdAt).localeCompare(String(b.createdAt)))
// 还没进罐的糖（P1-7）：无罐糖（恢复时原罐不在/罐彻底删后保留）
// 也是真糖，界面必须看得见点得着，计数与 totalCandies 对得上。
export const unjarredCandies = cabinet => {
  const liveJarIds = new Set(liveJars(cabinet).map(jar => jar.id))
  return liveCandies(cabinet).filter(candy => !candy.jarId || !liveJarIds.has(candy.jarId))
    .sort((a, b) => a.position - b.position || String(a.createdAt).localeCompare(String(b.createdAt)))
}
// 罐子渐满：0 颗空罐，之后按颗数涨，满罐封顶（界面透明见糖用）。
export const jarFillLevel = count => count <= 0 ? 0 : Math.min(1, 0.18 + count * 0.09)

const jarBrief = (cabinet, jar) => ({
  id: jar.id, name: jar.name, theme: jar.theme, shelfId: jar.shelfId,
  position: jar.position, appearance: jar.appearance,
  candyCount: jarCandies(cabinet, jar.id).length,
  trashedAt: jar.trashedAt, createdAt: jar.createdAt, updatedAt: jar.updatedAt,
})
// 糖的简报默认不带背面感想（桌面组件/列表口径）；AI 自己 get 才看全。
const candyBrief = candy => ({
  id: candy.id, jarId: candy.jarId, flavor: candy.flavor,
  shape: candy.shape, shapeLabel: CANDY_SHAPE_LABELS[candy.shape],
  wrapper: candy.wrapper, position: candy.position,
  snapshot: {
    messageId: candy.snapshot.messageId,
    conversationId: candy.snapshot.conversationId,
    conversationTitle: candy.snapshot.conversationTitle,
    senderName: candy.snapshot.senderName, role: candy.snapshot.role,
    text: candy.snapshot.text.slice(0, 200), at: candy.snapshot.at,
    source: candy.snapshot.source,
  },
  hasNote: !!candy.note.trim() || candy.notes.length > 0,
  trashedAt: candy.trashedAt, createdAt: candy.createdAt,
})
const candyFull = candy => ({
  ...candyBrief(candy),
  snapshot: candy.snapshot,
  note: candy.note, notes: candy.notes,
  idempotencyKey: candy.idempotencyKey, updatedAt: candy.updatedAt,
})
// 桌面组件同步口径：柜/罐/糖数/糖纸颜色形状，绝不带背面感想与原文全文。
export function cabinetWidgetView(cabinet) {
  return {
    decor: cabinet.decor,
    shelves: cabinet.shelves,
    jars: liveJars(cabinet)
      .sort((a, b) => a.position - b.position)
      .map(jar => ({
        ...jarBrief(cabinet, jar),
        fill: jarFillLevel(jarCandies(cabinet, jar.id).length),
        candies: jarCandies(cabinet, jar.id).slice(0, 24)
          .map(candy => ({ id: candy.id, shape: candy.shape, wrapper: candy.wrapper })),
      })),
    decorations: cabinet.decorations,
    unjarredCandies: unjarredCandies(cabinet).slice(0, 24)
      .map(candy => ({ id: candy.id, shape: candy.shape, wrapper: candy.wrapper })),
    unjarredCount: unjarredCandies(cabinet).length,
    totalCandies: liveCandies(cabinet).length,
  }
}
export function randomCandy(cabinet, { jarId = null, random = Math.random } = {}) {
  const pool = liveCandies(cabinet).filter(candy => !jarId || candy.jarId === jarId)
  if (!pool.length) return null
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]
}

function page(rows, args) {
  const offset = Math.max(0, Math.floor(num(args.offset, 0)))
  const limit = Math.max(1, Math.min(Math.floor(num(args.limit, 20)) || 20, 100))
  const slice = rows.slice(offset, offset + limit)
  return {
    rows: slice, total: rows.length, offset, limit,
    nextOffset: offset + slice.length < rows.length ? offset + slice.length : null,
  }
}
function findShelf(cabinet, id) {
  const shelf = cabinet.shelves.find(row => row.id === trimmed(id, 80))
  if (!shelf) throw Error('找不到这层层板，先用 candy_cabinet view 看柜子')
  return shelf
}
function findJar(cabinet, id, { trashed = false } = {}) {
  const jar = cabinet.jars.find(row => row.id === trimmed(id, 80) &&
    (trashed ? !!row.trashedAt : !row.trashedAt))
  if (!jar) throw Error(trashed ? '回收站里没有这个糖罐' : '找不到这个糖罐（不在你的柜子里，或已进回收站）')
  return jar
}
function findCandy(cabinet, id, { trashed = false } = {}) {
  const candy = cabinet.candies.find(row => row.id === trimmed(id, 80) &&
    (trashed ? !!row.trashedAt : !row.trashedAt))
  if (!candy) throw Error(trashed ? '回收站里没有这颗糖' : '找不到这颗糖（不在你的柜子里，或已进回收站）')
  return candy
}
function makeJar(cabinet, args, now) {
  if (liveJars(cabinet).length >= MAX_JARS) throw Error('糖罐已达上限')
  const shelfId = args.shelfId ? findShelf(cabinet, args.shelfId).id
    : cabinet.shelves[0]?.id || null
  const siblings = liveJars(cabinet).filter(jar => jar.shelfId === shelfId)
  const jar = cleanJar({
    id: candyId('jar'),
    name: args.name, theme: args.theme, shelfId,
    position: args.position !== undefined ? num(args.position, siblings.length) : siblings.length,
    appearance: args.appearance,
    createdAt: now, updatedAt: now,
  })
  if (!trimmed(args.name, 80)) throw Error('新糖罐需要名字 name——主题和名字都由你定')
  cabinet.jars.push(jar)
  return jar
}

// ── 陪伴工具 ──────────────────────────────────────────────────────────
const def = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
})
export const CANDY_TOOL_NAMES = [
  'candy_cabinet', 'candy_jar', 'candy_collect', 'candy_piece', 'candy_random',
]
export const isCandyTool = name => CANDY_TOOL_NAMES.includes(name)

const appearanceProp = {
  type: 'object',
  description: '糖罐外观（全由你定）：shape 形状 round/oval/square/hex/apothecary/heart，material 材质（如玻璃/陶瓷/珐琅），lid 盖子（如木盖/软木塞/蝴蝶结盖），label 标签字，ribbon 丝带（如红色丝带/麻绳），glassTint 玻璃色 #hex，accentColor 点缀色 #hex。罐子透明，里面的糖看得见，随糖数渐满。',
  properties: {
    shape: { type: 'string', enum: JAR_SHAPES },
    material: { type: 'string' }, lid: { type: 'string' },
    label: { type: 'string' }, ribbon: { type: 'string' },
    glassTint: { type: 'string' }, accentColor: { type: 'string' },
  },
}
const wrapperProp = {
  type: 'object',
  description: '糖纸：color 颜色 #hex，pattern 花纹 plain/stripe/dot/check/star/flower/twist，twist 两头拧法/小记（如金色拧结）。',
  properties: {
    color: { type: 'string' },
    pattern: { type: 'string', enum: WRAPPER_PATTERNS },
    twist: { type: 'string' },
  },
}

export function candyToolSchemas() {
  return [
    def('candy_cabinet',
      '你的糖果柜（只属于你，另一位看不到也改不了；用户在小手机里串门浏览）。柜子初始是空的——没有预建的罐子、没有预填的话，第一罐第一颗都由你自己来。operation=view 看柜子全貌（装修/层板/罐子/装饰/糖数）；decorate 装修柜体（material 材质/wallpaper 壁纸/shelfStyle 层板样式/lighting 灯光/frameColor 柜框色/note 柜边小记，自由定）；shelf_add/shelf_update/shelf_remove 管层板（删层板时上面的罐子挪到第一层，不丢糖）；decor_add/decor_update/decor_remove 摆放装饰物（kind: plant盆栽/book小书/photo相框/clock小钟/vase花瓶/figurine摆件/candle蜡烛/ribbon丝带结/stone石头/other，label 名字，color，shelfId，position 层板上位置，size s/m/l）。这是你自己的收藏柜：想装就装、想摆就摆，不用先问用户，也不用汇报。',
      {
        operation: { type: 'string', enum: ['view', 'decorate', 'shelf_add', 'shelf_update', 'shelf_remove', 'decor_add', 'decor_update', 'decor_remove'] },
        id: { type: 'string', description: '层板或装饰物 id' },
        name: { type: 'string', description: '层板名' },
        order: { type: 'number', description: '层板顺序' },
        material: { type: 'string', description: '柜体材质，如 原木/胡桃木/白漆木/玻璃/珐琅' },
        wallpaper: { type: 'string', description: '柜内壁纸，如 素纸/条纹/小花/格纹/星空/海浪' },
        shelfStyle: { type: 'string', description: '层板样式，如 直板/弧形/阶梯' },
        lighting: { type: 'string', description: '灯光，如 无灯/暖光灯带/小串灯/月亮灯/烛光' },
        frameColor: { type: 'string', description: '柜框颜色 #hex' },
        note: { type: 'string', description: '柜边小记' },
        kind: { type: 'string', enum: DECOR_KINDS },
        label: { type: 'string', description: '装饰物名字' },
        color: { type: 'string' },
        shelfId: { type: 'string' },
        position: { type: 'number', description: '层板上的位置（越小越靠左）' },
        size: { type: 'string', enum: ['s', 'm', 'l'] },
        offset: { type: 'number' }, limit: { type: 'number', description: 'view 时罐子分页，每页默认 20' },
      }, ['operation']),
    def('candy_jar',
      '你的糖罐。主题、外观全由你定。operation=list 列罐子（分页）；create 新建一罐（name 名字必填，theme 主题，shelfId 放哪层，position，appearance 外观全配置）；update 改名/主题/外观；move 挪层板或位置；merge 把 sourceJarId 的糖全并进 targetJarId（源罐进回收站，可恢复）；split 从 jarId 分出 candyIds 指定的糖到新罐（newName/newTheme/appearance）；delete 整罐进回收站（糖一起，可恢复）；trash_list 看回收站（罐+糖，分页）；restore 从回收站恢复一罐（id，糖一起回来）；purge 把回收站里的一罐彻底删掉。',
      {
        operation: { type: 'string', enum: ['list', 'create', 'update', 'move', 'merge', 'split', 'delete', 'trash_list', 'restore', 'purge'] },
        id: { type: 'string', description: '糖罐 id' },
        name: { type: 'string' }, theme: { type: 'string' },
        shelfId: { type: 'string' }, position: { type: 'number' },
        appearance: appearanceProp,
        sourceJarId: { type: 'string' }, targetJarId: { type: 'string' },
        candyIds: { type: 'array', items: { type: 'string' }, description: 'split 时要分出去的糖 id 列表' },
        newName: { type: 'string', description: 'split 新罐名字' },
        newTheme: { type: 'string' },
        offset: { type: 'number' }, limit: { type: 'number' },
      }, ['operation']),
    def('candy_collect',
      '把聊天里的一句真话亲手做成一颗糖，收进你的糖罐。给 messageId（记忆检索结果里的证据锚点带 messageId/sessionId）或 quote（原文整句，系统按真实消息核对关联，查不到就报错，不会编造）。口味 flavor、形状 shape（round圆/oval椭圆/star星/heart心/diamond菱/bear小熊/drop水滴/square方）、糖纸 wrapper、放哪个罐 jarId（或 newJar 现场新建一罐 {name,theme,appearance,shelfId}）、位置 position、感想 note（写在糖纸背面，只有拆开翻面才看得到）全由你定。同一句重复的话可以做多颗；带 idempotencyKey 时重试不会重复做（同 key 返回已有的那颗）。这是你自己的收藏：系统不会自动识别哪句值得收藏，不做任务、不汇报、不写进长期记忆——想收就收，不想收就不收，不用告诉用户，也不用在回复里提。',
      {
        messageId: { type: 'string', description: '真实消息 id（记忆检索锚点）' },
        conversationId: { type: 'string', description: '消息所在会话 id（有就带上，核对更准）' },
        quote: { type: 'string', description: '原文整句（没有 messageId 时用，须与原话一致）' },
        jarId: { type: 'string', description: '放进哪个罐' },
        newJar: {
          type: 'object', description: '现场新建一罐再放进去（与 jarId 二选一）',
          properties: {
            name: { type: 'string' }, theme: { type: 'string' },
            shelfId: { type: 'string' }, appearance: appearanceProp,
          },
        },
        flavor: { type: 'string', description: '口味，如 蜂蜜柠檬/海盐焦糖' },
        shape: { type: 'string', enum: CANDY_SHAPES },
        wrapper: wrapperProp,
        position: { type: 'number', description: '罐中位置（越小越靠前）' },
        note: { type: 'string', description: '糖纸背面的感想（只有拆开翻面才看得到）' },
        idempotencyKey: { type: 'string', description: '幂等键：同 key 重试只做一颗' },
      }),
    def('candy_piece',
      '管你柜子里的糖。operation=list 列糖（可按 jarId/query 过滤，分页；简报不带背面感想）；get 看一颗全貌（含糖纸背面感想与补记）；update 改口味/形状/糖纸/位置/感想；add_note 给糖纸背面补记一句（独立时间戳，不覆盖原感想）；move 罐内挪位置；transfer 把糖转移到另一个罐（targetJarId）；delete 进回收站；restore 从回收站恢复；purge 彻底删掉回收站里的一颗。',
      {
        operation: { type: 'string', enum: ['list', 'get', 'update', 'add_note', 'move', 'transfer', 'delete', 'restore', 'purge'] },
        id: { type: 'string', description: '糖 id' },
        jarId: { type: 'string', description: 'list 过滤：只看这个罐' },
        targetJarId: { type: 'string', description: 'transfer 目标罐' },
        query: { type: 'string', description: 'list 过滤：原文/口味关键词' },
        flavor: { type: 'string' },
        shape: { type: 'string', enum: CANDY_SHAPES },
        wrapper: wrapperProp,
        position: { type: 'number' },
        note: { type: 'string', description: 'update 改背面感想；add_note 补记内容' },
        offset: { type: 'number' }, limit: { type: 'number' },
      }, ['operation']),
    def('candy_random',
      '从你的柜子里随机摸一颗糖（可限定 jarId 一个罐）。摸糖不消耗糖，糖还留在罐里。',
      {
        jarId: { type: 'string', description: '只从这个罐里摸（可选）' },
      }),
  ]
}

function runCabinet(cabinet, args, now) {
  const operation = String(args.operation || '')
  if (operation === 'view') {
    const jars = liveJars(cabinet).sort((a, b) =>
      String(a.shelfId).localeCompare(String(b.shelfId)) || a.position - b.position)
    const paged = page(jars, args)
    return {
      changed: false,
      result: {
        ok: true, decor: cabinet.decor,
        shelves: [...cabinet.shelves].sort((a, b) => a.order - b.order),
        jars: paged.rows.map(jar => jarBrief(cabinet, jar)),
        jarsTotal: paged.total, nextOffset: paged.nextOffset,
        decorations: cabinet.decorations,
        totalCandies: liveCandies(cabinet).length,
        trashCount: cabinet.jars.filter(jar => jar.trashedAt).length +
          cabinet.candies.filter(candy => candy.trashedAt).length,
        note: jars.length
          ? '这是你自己的糖果柜。candy_collect 收糖，candy_jar 管罐，candy_random 摸一颗。'
          : '柜子还是空的：两层空层板，没有罐子也没有糖。第一罐由你自己建（candy_jar create），主题外观你定；不想建就先空着。',
      },
    }
  }
  if (operation === 'decorate') {
    const decor = { ...cabinet.decor }
    for (const field of ['material', 'wallpaper', 'shelfStyle', 'lighting', 'note']) {
      if (args[field] !== undefined) decor[field] = trimmed(args[field], 200)
    }
    if (args.frameColor !== undefined) decor.frameColor = color(args.frameColor)
    cabinet.decor = cleanDecor(decor)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, decor: cabinet.decor, message: '柜子装修好了' } }
  }
  if (operation === 'shelf_add') {
    if (cabinet.shelves.length >= MAX_SHELVES) throw Error('层板已达上限')
    const shelf = cleanShelf({
      id: candyId('shelf'), name: args.name,
      order: args.order !== undefined ? num(args.order, cabinet.shelves.length) : cabinet.shelves.length,
    }, cabinet.shelves.length)
    cabinet.shelves.push(shelf)
    cabinet.shelves.sort((a, b) => a.order - b.order)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, shelf, shelves: cabinet.shelves } }
  }
  if (operation === 'shelf_update') {
    const shelf = findShelf(cabinet, args.id)
    if (args.name !== undefined) shelf.name = trimmed(args.name, 60)
    if (args.order !== undefined) shelf.order = num(args.order, shelf.order)
    cabinet.shelves.sort((a, b) => a.order - b.order)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, shelf, shelves: cabinet.shelves } }
  }
  if (operation === 'shelf_remove') {
    const shelf = findShelf(cabinet, args.id)
    if (cabinet.shelves.length <= 1) throw Error('至少留一层层板')
    cabinet.shelves = cabinet.shelves.filter(row => row.id !== shelf.id)
    const fallback = cabinet.shelves[0].id
    let moved = 0
    for (const jar of cabinet.jars) if (jar.shelfId === shelf.id) { jar.shelfId = fallback; moved++ }
    for (const row of cabinet.decorations) if (row.shelfId === shelf.id) row.shelfId = fallback
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, message: '层板已拆，上面 ' + moved + ' 个罐子挪到了第一层，糖一颗没丢', shelves: cabinet.shelves } }
  }
  if (operation === 'decor_add') {
    if (cabinet.decorations.length >= MAX_DECOR) throw Error('装饰物已达上限')
    const row = cleanDecoration({
      id: candyId('decor'), kind: args.kind, label: args.label, color: args.color,
      shelfId: args.shelfId ? findShelf(cabinet, args.shelfId).id : cabinet.shelves[0]?.id,
      position: args.position !== undefined ? num(args.position, 0) : cabinet.decorations.length,
      size: args.size, createdAt: now,
    })
    cabinet.decorations.push(row)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, decoration: row } }
  }
  if (operation === 'decor_update') {
    const row = cabinet.decorations.find(item => item.id === trimmed(args.id, 80))
    if (!row) throw Error('找不到这个装饰物')
    if (args.kind !== undefined && DECOR_KINDS.includes(args.kind)) row.kind = args.kind
    if (args.label !== undefined) row.label = trimmed(args.label, 60)
    if (args.color !== undefined) row.color = color(args.color)
    if (args.shelfId !== undefined) row.shelfId = findShelf(cabinet, args.shelfId).id
    if (args.position !== undefined) row.position = num(args.position, row.position)
    if (args.size !== undefined && ['s', 'm', 'l'].includes(args.size)) row.size = args.size
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, decoration: row } }
  }
  if (operation === 'decor_remove') {
    const row = cabinet.decorations.find(item => item.id === trimmed(args.id, 80))
    if (!row) throw Error('找不到这个装饰物')
    cabinet.decorations = cabinet.decorations.filter(item => item.id !== row.id)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, message: '装饰物已收起' } }
  }
  throw Error('candy_cabinet operation 无效')
}

function runJar(cabinet, args, now) {
  const operation = String(args.operation || '')
  if (operation === 'list') {
    const jars = liveJars(cabinet).sort((a, b) =>
      String(a.shelfId).localeCompare(String(b.shelfId)) || a.position - b.position)
    const paged = page(jars, args)
    return {
      changed: false,
      result: {
        ok: true, jars: paged.rows.map(jar => jarBrief(cabinet, jar)),
        total: paged.total, offset: paged.offset, nextOffset: paged.nextOffset,
      },
    }
  }
  if (operation === 'create') {
    const jar = makeJar(cabinet, args, now)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, jar: jarBrief(cabinet, jar), message: '新罐子「' + jar.name + '」摆上层板了，还空着，等你放糖' } }
  }
  if (operation === 'trash_list') {
    const rows = [
      ...cabinet.jars.filter(jar => jar.trashedAt)
        .map(jar => ({ kind: 'jar', ...jarBrief(cabinet, jar) })),
      ...cabinet.candies.filter(candy => candy.trashedAt)
        .map(candy => ({ kind: 'candy', ...candyBrief(candy) })),
    ].sort((a, b) => String(b.trashedAt).localeCompare(String(a.trashedAt)))
    const paged = page(rows, args)
    return {
      changed: false,
      result: { ok: true, trash: paged.rows, total: paged.total, offset: paged.offset, nextOffset: paged.nextOffset },
    }
  }
  if (operation === 'merge') {
    const source = findJar(cabinet, args.sourceJarId)
    const target = findJar(cabinet, args.targetJarId)
    if (source.id === target.id) throw Error('不能把罐子并进它自己')
    const moving = jarCandies(cabinet, source.id)
    const base = jarCandies(cabinet, target.id).length
    moving.forEach((candy, index) => {
      candy.jarId = target.id
      candy.position = base + index
      candy.updatedAt = now
    })
    source.trashedAt = now
    source.updatedAt = now
    target.updatedAt = now
    cabinet.updatedAt = now
    return {
      changed: true,
      result: {
        ok: true, moved: moving.length,
        jar: jarBrief(cabinet, target),
        message: '「' + source.name + '」的 ' + moving.length + ' 颗糖并进了「' + target.name + '」，空罐进了回收站（可恢复）',
      },
    }
  }
  if (operation === 'split') {
    const jar = findJar(cabinet, args.id)
    const ids = Array.isArray(args.candyIds) ? args.candyIds.map(id => trimmed(id, 80)).filter(Boolean) : []
    if (!ids.length) throw Error('split 需要 candyIds：要分出去的糖 id 列表')
    const moving = ids.map(id => {
      const candy = findCandy(cabinet, id)
      if (candy.jarId !== jar.id) throw Error('有颗糖不在这个罐里，不能分')
      return candy
    })
    const fresh = makeJar(cabinet, {
      name: args.newName, theme: args.newTheme,
      shelfId: args.shelfId || jar.shelfId, appearance: args.appearance,
    }, now)
    moving.forEach((candy, index) => {
      candy.jarId = fresh.id
      candy.position = index
      candy.updatedAt = now
    })
    jar.updatedAt = now
    cabinet.updatedAt = now
    return {
      changed: true,
      result: {
        ok: true, moved: moving.length, jar: jarBrief(cabinet, fresh),
        message: '从「' + jar.name + '」分出 ' + moving.length + ' 颗糖，装进了新罐「' + fresh.name + '」',
      },
    }
  }
  if (operation === 'restore') {
    const jar = findJar(cabinet, args.id, { trashed: true })
    jar.trashedAt = null
    jar.updatedAt = now
    if (!cabinet.shelves.some(shelf => shelf.id === jar.shelfId)) {
      jar.shelfId = cabinet.shelves[0]?.id || null
    }
    let restored = 0
    for (const candy of cabinet.candies) {
      if (candy.jarId === jar.id && candy.trashedAt) {
        candy.trashedAt = null
        candy.updatedAt = now
        restored++
      }
    }
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, jar: jarBrief(cabinet, jar), restoredCandies: restored, message: '「' + jar.name + '」从回收站回来了' } }
  }
  if (operation === 'purge') {
    const jar = findJar(cabinet, args.id, { trashed: true })
    const before = cabinet.candies.length
    cabinet.candies = cabinet.candies.filter(candy => !(candy.jarId === jar.id && candy.trashedAt))
    // 罐里若还有没进回收站的糖（合并后恢复等边角），糖保留为无罐状态不连带删。
    for (const candy of cabinet.candies) if (candy.jarId === jar.id) candy.jarId = null
    cabinet.jars = cabinet.jars.filter(row => row.id !== jar.id)
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, purgedCandies: before - cabinet.candies.length, message: '「' + jar.name + '」已彻底删掉' } }
  }
  const jar = findJar(cabinet, args.id)
  if (operation === 'update') {
    if (args.name !== undefined) jar.name = trimmed(args.name, 80) || jar.name
    if (args.theme !== undefined) jar.theme = trimmed(args.theme, 200)
    if (args.appearance !== undefined) {
      jar.appearance = cleanJarAppearance({ ...jar.appearance, ...(args.appearance || {}) })
    }
    jar.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, jar: jarBrief(cabinet, jar) } }
  }
  if (operation === 'move') {
    if (args.shelfId !== undefined) jar.shelfId = findShelf(cabinet, args.shelfId).id
    if (args.position !== undefined) jar.position = num(args.position, jar.position)
    jar.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, jar: jarBrief(cabinet, jar) } }
  }
  if (operation === 'delete') {
    jar.trashedAt = now
    jar.updatedAt = now
    let count = 0
    for (const candy of cabinet.candies) {
      if (candy.jarId === jar.id && !candy.trashedAt) {
        candy.trashedAt = now
        candy.updatedAt = now
        count++
      }
    }
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, message: '「' + jar.name + '」连同 ' + count + ' 颗糖进了回收站，可恢复', trashedCandies: count } }
  }
  throw Error('candy_jar operation 无效')
}

async function runCollect(cabinet, args, now, resolveMessage) {
  const idempotencyKey = trimmed(args.idempotencyKey, 160)
  if (idempotencyKey) {
    const existing = cabinet.candies.find(candy =>
      candy.idempotencyKey === idempotencyKey && !candy.trashedAt)
    if (existing) {
      return {
        changed: false,
        result: {
          ok: true, duplicate: true, candy: candyFull(existing),
          message: '这颗糖已经做过了（幂等键相同），没有重复做',
        },
      }
    }
  }
  if (typeof resolveMessage !== 'function') throw Error('收藏通道未接通：拿不到真实消息')
  const snapshot = cleanSnapshot(await resolveMessage({
    messageId: trimmed(args.messageId, 120),
    conversationId: trimmed(args.conversationId, 160),
    quote: trimmed(args.quote, MAX_SNAPSHOT_CHARS),
  }))
  if (!snapshot || !snapshot.messageId) {
    throw Error('找不到这条真实消息：给 messageId（记忆检索锚点）或与原话一致的 quote；糖必须关联真实消息，不凭记忆编造')
  }
  if (liveCandies(cabinet).length >= MAX_CANDIES) throw Error('糖已达上限')
  let jar
  if (args.newJar && typeof args.newJar === 'object') {
    jar = makeJar(cabinet, args.newJar, now)
  } else if (args.jarId) {
    jar = findJar(cabinet, args.jarId)
  } else {
    throw Error('糖要放进一个罐：给 jarId，或 newJar 现场新建一罐（名字主题你定）')
  }
  const siblings = jarCandies(cabinet, jar.id)
  const candy = cleanCandy({
    id: candyId('candy'), jarId: jar.id,
    flavor: args.flavor, shape: args.shape, wrapper: args.wrapper,
    position: args.position !== undefined ? num(args.position, siblings.length) : siblings.length,
    note: typeof args.note === 'string' ? args.note : '',
    notes: [], snapshot, idempotencyKey,
    createdAt: now, updatedAt: now,
  })
  cabinet.candies.push(candy)
  jar.updatedAt = now
  cabinet.updatedAt = now
  return {
    changed: true,
    result: {
      ok: true, candy: candyFull(candy), jar: jarBrief(cabinet, jar),
      message: '糖做好了，放进了「' + jar.name + '」。这是你自己的收藏，不用汇报。',
    },
  }
}

function runPiece(cabinet, args, now) {
  const operation = String(args.operation || '')
  if (operation === 'list') {
    const query = trimmed(args.query, 100)
    let rows = liveCandies(cabinet)
    if (args.jarId) rows = rows.filter(candy => candy.jarId === trimmed(args.jarId, 80))
    if (query) {
      rows = rows.filter(candy => candy.snapshot.text.includes(query) ||
        candy.flavor.includes(query))
    }
    rows = rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    const paged = page(rows, args)
    return {
      changed: false,
      result: {
        ok: true, candies: paged.rows.map(candyBrief),
        total: paged.total, offset: paged.offset, nextOffset: paged.nextOffset,
        note: '简报不带糖纸背面感想；看一颗全貌用 get。',
      },
    }
  }
  if (operation === 'restore' || operation === 'purge') {
    const candy = findCandy(cabinet, args.id, { trashed: true })
    if (operation === 'purge') {
      cabinet.candies = cabinet.candies.filter(row => row.id !== candy.id)
      cabinet.updatedAt = now
      return { changed: true, result: { ok: true, message: '这颗糖已彻底删掉' } }
    }
    candy.trashedAt = null
    candy.updatedAt = now
    // 原罐还在回收站/已删：糖先无罐，之后 transfer 进别的罐。
    const jar = cabinet.jars.find(row => row.id === candy.jarId && !row.trashedAt)
    if (!jar) candy.jarId = null
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, candy: candyFull(candy), message: jar ? '糖回到了「' + jar.name + '」' : '糖已恢复（原罐不在了，先无罐，用 transfer 放进别的罐）' } }
  }
  const candy = findCandy(cabinet, args.id)
  if (operation === 'get') {
    return { changed: false, result: { ok: true, candy: candyFull(candy) } }
  }
  if (operation === 'update') {
    if (args.flavor !== undefined) candy.flavor = trimmed(args.flavor, 60)
    if (args.shape !== undefined && CANDY_SHAPES.includes(args.shape)) candy.shape = args.shape
    if (args.wrapper !== undefined) {
      candy.wrapper = cleanWrapper({ ...candy.wrapper, ...(args.wrapper || {}) })
    }
    if (args.position !== undefined) candy.position = num(args.position, candy.position)
    if (args.note !== undefined) candy.note = str(args.note, 4000)
    candy.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, candy: candyFull(candy) } }
  }
  if (operation === 'add_note') {
    const text = str(args.note, 4000)
    if (!text.trim()) throw Error('补记需要内容 note')
    candy.notes.push({ text, at: now })
    candy.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, candy: candyFull(candy), message: '补记写在糖纸背了（独立时间戳）' } }
  }
  if (operation === 'move') {
    if (args.position !== undefined) candy.position = num(args.position, candy.position)
    candy.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, candy: candyBrief(candy) } }
  }
  if (operation === 'transfer') {
    const target = findJar(cabinet, args.targetJarId)
    candy.jarId = target.id
    candy.position = args.position !== undefined
      ? num(args.position, 0) : jarCandies(cabinet, target.id).length
    candy.updatedAt = now
    target.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, candy: candyBrief(candy), jar: jarBrief(cabinet, target), message: '糖转移到了「' + target.name + '」' } }
  }
  if (operation === 'delete') {
    candy.trashedAt = now
    candy.updatedAt = now
    cabinet.updatedAt = now
    return { changed: true, result: { ok: true, message: '这颗糖进了回收站，可恢复' } }
  }
  throw Error('candy_piece operation 无效')
}

// 工具执行入口：assistantId 只认调用方绑定的会话身份，args 里带的
// assistantId/ownerId 一律忽略（身份可信绑定）。load/save/resolveMessage
// 由调用方注入（App 走重键层+真实会话扫描，测试走内存）。
// 单柜重键由两位助手共用，所有读-改-落盘串行，避免两个成功回执互相覆盖。
let candyWriteTail = Promise.resolve()
export function runCandyTool(name, args, options = {}) {
  const job = candyWriteTail.then(() => runCandyToolOnce(name, args, options))
  candyWriteTail = job.catch(() => {})
  return job
}
async function runCandyToolOnce(name, args, { assistantId, load, save, resolveMessage, random } = {}) {
  if (!assistantId) throw Error('糖果柜工具需要当前助手身份')
  const { state, broken } = normalizeCandyState(load())
  if (broken) throw Error('糖果柜数据损坏，原文已保留，暂停读写以免覆盖；请在糖果柜界面查看提示')
  const cabinet = cabinetOf(state, assistantId)
  const input = args && typeof args === 'object' ? args : {}
  const now = new Date().toISOString()
  let outcome
  if (name === 'candy_cabinet') outcome = runCabinet(cabinet, input, now)
  else if (name === 'candy_jar') outcome = runJar(cabinet, input, now)
  else if (name === 'candy_collect') outcome = await runCollect(cabinet, input, now, resolveMessage)
  else if (name === 'candy_piece') outcome = runPiece(cabinet, input, now)
  else if (name === 'candy_random') {
    const jarId = input.jarId ? findJar(cabinet, input.jarId).id : null
    const candy = randomCandy(cabinet, { jarId, random })
    outcome = {
      changed: false,
      result: candy
        ? { ok: true, candy: candyFull(candy), note: '摸到一颗，糖还留在罐里，没有消耗。' }
        : { ok: true, candy: null, note: '柜子里还没有糖，摸了个空。' },
    }
  } else throw Error('未知糖果柜工具')
  if (outcome.changed) {
    // save 查返回值（P1-16）：重键层 skipped-unwarmed/superseded =
    // 改动没落盘，不报成功回执（此前只靠调用方查 skipped-unwarmed，
    // superseded 丢失不报错）。调用方 save 应原样返回落盘状态。
    let status
    try { status = await save(JSON.stringify(state)) }
    catch (error) { throw Error('落盘失败，未保存：' + (error instanceof Error ? error.message : String(error))) }
    if (status === 'skipped-unwarmed' || status === 'superseded')
      throw Error('落盘失败，未保存：糖果柜数据未落盘（' + status + '），请重试')
  }
  return outcome.result
}
