import { readStoredThemePacks, updateStoredThemePacks } from './assetStore.mjs'
import { readStoredJsonGuarded } from './corruptBackup.mjs'
import { readZip, bytesToDataUrl } from './zip.mjs'
import { setThemeIcons } from './themeIconStore.mjs'
import { themeIconCandidate } from './themeIconAssets.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover} from './centralWriteGate.mjs'
// 美化包（Theme Pack）格式 v1（向后兼容，现已升级为全局主题）。
// 一个包可统一控制整 App 壁纸 / 页面背景 / surface / 控件 / 按钮 / 图标语义色 / 字体 / 聊天气泡。
// 旧包仍可继续导入；未提供的新 token 会从 accent / surface / field 等基础色自动继承。
//
// 示例：
// {
//   "format": "qijian-theme-pack",
//   "version": 1,
//   "name": "海盐",
//   "author": "you",
//   "tokens": { "accent": "#5b8fb9", "pageBg": "#edf3f6", "surface": "#f8fbfc",
//               "field": "#eef4f7", "ink": "#33414d", "line": "#dbe6ee",
//               "iconAccent": "#5b8fb9", "buttonPrimary": "#5b8fb9" },
//   "background": { "image": "https://…/bg.jpg", "opacity": 0.9 },
//   "font": { "family": "system-ui, sans-serif" },
//   "bubble": { "style": "soft", "radius": 16 }
// }

export const PACK_FORMAT = 'qijian-theme-pack'
export const PACK_VERSION = 1
export const PACKS_KEY = 'ai-home.themePacks'
export const ACTIVE_PACK_KEY = 'ai-home.themePackActive'

// Bounded layout tokens keep imported packs from collapsing touch targets or
// pushing actions out of a narrow viewport. These are shared across all depths.
const densityRanges={
  'ui-control-height':[30,60], 'ui-row-height':[34,76], 'ui-section-gap':[0,24], 'ui-content-gutter':[4,28],
  'utility-icon-size':[12,24], 'page-header-height':[0,144], 'space-1':[2,8], 'space-2':[4,16], 'space-3':[6,20],
  'space-4':[8,24], 'space-5':[10,28], 'space-6':[12,36],
  'pill-height':[26,64], 'action-height':[30,64], 'range-track-size':[3,24], 'range-thumb-size':[8,32],
}
/* 组件统一层（src/uiTokens.css 的 --qj-*）。美化包覆盖这些 token 即可全局更换
   胶囊 / 面板的颜色、圆角、阴影甚至形状（clip / mask，如撕裂便签纸）。 */
export const COMPONENT_TOKEN_KEYS = ['pill-height','pill-padding','pill-radius','pill-bg','pill-fg','pill-border','pill-shadow','pill-mask','pill-clip','pill-primary-bg','pill-primary-fg','pill-soft-bg','pill-soft-fg','panel-radius','panel-bg','panel-border','panel-shadow','row-divider-inset','action-height','action-padding','action-radius','action-bg','action-fg','action-border','action-active-fg','action-shadow','action-mask','action-clip','range-track-size','range-track-bg','range-tick-color','range-thumb-size','range-thumb-radius','range-thumb-bg','range-thumb-border','send-bg','send-fg','mood-danger','mood-warning','mood-ok','danger-action-fg','check-bg','check-fg']
const homeColorTokens=['home-page-ground','home-letter-paper','home-window-border','home-ink','home-muted','home-dot-active','home-scene-sky','home-scene-horizon','home-scene-shade','home-silhouette','home-silhouette-rim','home-window-light','home-stamp-paper','home-stamp-ink','home-stamp-olive','home-stamp-olive-ink','home-stamp-honey','home-stamp-clay','home-stamp-sepia','home-stamp-petal']
const stampMotifs=['sprig','wildflower','record','airplane','cottage','cats']
export const THEME_PAPER_SLOTS=['home','chat','circle','circle-chat','moments','settings','settings-top','settings-middle','settings-bottom','phone','phone-app','phone-call','phone-mood','album','memory','dream','profile','dialog']
export const SETTINGS_THEME_PAPER_SLOTS={
  '外观与主题':'appearance','聊天与消息':'chat-settings','供应商与订阅':'models','模型功能':'features','AI 用量账本':'usage',
  '世界书与 MCP':'world','记忆管理':'memory-settings','工作流':'workflow','安卓原生设置':'android','备份、诊断、说明':'maintenance','工具箱':'maintenance',
}
export const SETTINGS_THEME_TAB_PAPER_SLOTS={
  '全局主题':'appearance-global','助手主题':'appearance-assistant',
  '聊天展示':'chat-display','信息注入':'context','表情包管理':'stickers','工具调用':'tools',
  '生图':'image-gen','语音':'tts','听觉':'asr','Token 金额':'usage-cost','Token 使用明细':'usage-detail',
  '世界书':'worldbook','MCP':'mcp','SKILL':'skill','自主生活':'autonomy',
  '备份与恢复':'backup','备份':'backup','问题诊断':'diagnostics','工具看板':'tool-board','使用说明':'manual','权限':'android','诊断':'diagnostics','工具':'tool-board','说明':'manual','关于栖间':'about',
  '订阅账号':'subscriptions','聚合线路':'aggregates',
}
const pageArtSlots=[...THEME_PAPER_SLOTS,...Object.values(SETTINGS_THEME_PAPER_SLOTS),...Object.values(SETTINGS_THEME_TAB_PAPER_SLOTS)]
export const PAGE_HEADER_ART_KEYS=['page-header-art',...pageArtSlots.map(slot=>'page-header-art-'+slot)]
export const PAGE_FOOTER_ART_KEYS=['page-footer-art',...pageArtSlots.map(slot=>'page-footer-art-'+slot)]
const artTokens=['bg-image-page','relief-image',...pageArtSlots.map(slot=>'paper-'+slot),...PAGE_HEADER_ART_KEYS,...PAGE_FOOTER_ART_KEYS,'home-record-image','home-flowers-image','home-quick-art','home-wordmark-art','dream-cover-art','home-corner-head','home-corner-foot','home-torn-main','home-torn-secondary','settings-banner-art','select-paper-art','chat-paper-trim','gingerbread-garland','gingerbread-door','gingerbread-plaque','gingerbread-side-left','gingerbread-side-right','settings-foot-art','claw-doll-image','claw-bonus-image','memory-scene-image',...stampMotifs.map(motif=>'home-stamp-art-'+motif)]
export const DESIGN_TOKEN_KEYS = ['bg-page','bg-surface','bg-subtle','bg-image-page','relief-image','relief-opacity','relief-native','utility-icon-size','border-color','border-width','border-style','divider-color','text-primary','text-secondary','accent-color','accent-text','radius-card','radius-control','radius-sheet','shadow-card','scrim',...homeColorTokens,...artTokens.filter(key=>key!=='bg-image-page'&&key!=='relief-image'),'home-layout','home-binding-ink','home-window-stitch','home-window-stitch-color','bubble-stitch','bubble-stitch-layout','bubble-stitch-me','bubble-stitch-ai','home-card-bg','home-pocket-bg','home-pocket-shadow','home-info-bg','settings-row-bg','settings-group-bg','settings-content-bg','settings-field-bg','settings-rule-style','settings-rule-color','home-pocket-seam','home-pane-seam','home-info-seam','home-state-seam','chat-paper-ground','chat-topbar-bg','chat-topbar-divider','chat-composer-bg','chat-composer-chrome','chat-composer-seam','chat-compose-model-bg','circle-game-bg',...Object.keys(densityRanges),...COMPONENT_TOKEN_KEYS]
const designAliases = {'bg-page':'pageBg','bg-surface':'surface','bg-subtle':'field','border-color':'line','text-primary':'ink','text-secondary':'muted','accent-color':'accent','accent-text':'accentContrast'}
function validDesignToken(key,value){
  if(typeof value!=='string')return false
  if(artTokens.includes(key)||key==='pill-mask'||key==='action-mask'){
    const art=value.trim()
    return art==='none'||/^url\((['"]?)(https?:\/\/[^"'()\s;{}]+|data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+)\1\)$/i.test(art)
  }
  if(/[;{}]/.test(value))return false
  if(key==='relief-opacity')return /^(?:0(?:\.[0-9]+)?|1(?:\.0+)?)$/.test(value.trim())
  if(key==='home-layout')return /^(windows|scrapbook|radio|gingerbread|night-white|pig-claw)$/.test(value)
  if(key==='bubble-stitch-layout')return /^(outline|corners|signal)$/.test(value)
  if(key==='relief-native')return /^[01]$/.test(value.trim())
  if(Object.hasOwn(densityRanges,key)){
    const match=/^(0|[0-9]+(?:\.[0-9]+)?px)$/.exec(value.trim())
    const [min,max]=densityRanges[key]
    const number=match?Number.parseFloat(match[1]):NaN
    return number>=min&&number<=max
  }
  if(key==='pill-clip'||key==='action-clip')return value==='none'||/^(polygon|path|circle|ellipse|inset)\(/.test(value)
  if(['home-window-stitch','bubble-stitch','home-pocket-seam','home-pane-seam','home-info-seam','home-state-seam','chat-composer-seam'].includes(key))return /^(none|solid|dashed|dotted)$/.test(value.trim())
  if(key==='border-style'||key==='settings-rule-style')return /^(none|solid|dashed|dotted|double)$/.test(value)
  if(key==='border-width'||key.startsWith('radius-')||/-radius$|-inset$/.test(key))return /^(0|[0-9]+(?:\.[0-9]+)?(?:px|rem|em|%))$/.test(value)
  if(key==='pill-padding'||key==='action-padding')return /^(0|[0-9]+(?:\.[0-9]+)?(?:px|rem|em|%))( (0|[0-9]+(?:\.[0-9]+)?(?:px|rem|em|%)))?$/.test(value)
  if(['pill-border','panel-border','action-border','range-thumb-border'].includes(key))return value==='none'||/^var\(--[\w-]+\)$/.test(value)||/^(0|[0-9]+(?:\.[0-9]+)?(?:px|rem|em)) (solid|dashed|dotted|double) /.test(value)
  if(key==='home-pocket-shadow'||key==='shadow-card'||key==='pill-shadow'||key==='panel-shadow'||key==='action-shadow')return value==='none'||/^[#(),.% a-z0-9-]+$/i.test(value)&&!/(url|expression)\(/i.test(value)
  return isColor(value)||value==='transparent'
}
export const PACK_TOKEN_KEYS = [
  'accent','accentSoft','accentContrast','pageBg','surface','surfaceElevated','card','field','ink','muted','line',
  'ok','warning','danger','control','controlHover','controlBorder',
  'icon','iconMuted','iconAccent','iconOk','iconWarning','iconDanger',
  'buttonPrimary','buttonPrimaryText','buttonSecondary','buttonSecondaryText','buttonSecondaryBorder','buttonDanger','buttonDangerText',
]
export const MOOD_POSE_ICON_KEYS = Object.freeze(["mood-quiet", "mood-bright", "mood-warm", "mood-sly", "mood-tucked", "mood-tired", "mood-sharp", "mood-thinking"])
export const PACK_ICON_KEYS = [...MOOD_POSE_ICON_KEYS, "home", "chat", "user", "settings", "gear", "clock", "memory", "grid", "calendar", "coffee", "photo", "music", "ledger", "book", "plus", "sun", "star", "heart", "flower", "list", "palette", "plug", "chart", "sparkles", "folder", "shield", "info", "back", "chevron-right", "chevron-down", "chevron-up", "close", "edit", "trash", "pin", "pin-off", "archive", "volume", "eye", "eye-off", "arrow-up", "arrow-down", "arrow-bottom", "switch", "share", "test", "search", "minus", "file", "warning", "mail", "lock", "check", "more", "video", "camera", "copy", "refresh", "emoji", "menu", "mic", "stop", "send", "world", "mcp", "skill", "assistant", "models", "appearance", "workspace", "system", "phone", "translate", "gamepad", "database", "smartphone", "moon", "activity", "check-check", "expand", "circle-chat", "moments", "workflow", "quote"]
export const PACK_BUBBLE_STYLES = ['soft', 'outlined', 'bare', 'letter', 'frame', 'glass', 'comic', 'note', 'quill', 'pixel']

const isColor = (v) => typeof v === 'string' && /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\(|var\()/i.test(v.trim())

export const AVATAR_FRAME_KEYS = ['guwei', 'yan', 'shuo', 'guweiRound', 'yanRound', 'shuoRound']
export const PACK_CSS_LIMIT = 512 * 1024
export function sanitizePackCss(css) {
  const text = String(css || '')
  if (text.length > PACK_CSS_LIMIT) throw new Error('主题包 CSS 太大（超过 512KB），未导入。')
  return text
    .replace(/@import\b[^;{]*(;|(?=\{))/gi, '')
    .replace(/expression\s*\(/gi, 'invalid(')
    .replace(/-moz-binding\s*:[^;}]*/gi, '')
    .replace(/behavior\s*:[^;}]*/gi, '')
    .replace(/url\(\s*(['"]?)\s*javascript:[^)]*\)/gi, 'none')
    .replace(/<\/style/gi, '<\\/style')
}

export function normalizeThemePack(input) {
  if (!input || typeof input !== 'object') throw new Error('美化包必须是 JSON 对象。')
  if (input.format && input.format !== PACK_FORMAT) throw new Error('不是栖间美化包（format 不匹配）。')
  const name = String(input.name || '').trim()
  if (!name) throw new Error('美化包缺少名字（name）。')
  const tokens = {}
  for (const key of PACK_TOKEN_KEYS) {
    const value = input.tokens?.[key]
    if (value == null) continue
    if (!isColor(value)) throw new Error(`颜色 ${key} 格式不对：${value}`)
    tokens[key] = String(value).trim()
  }
  for(const key of DESIGN_TOKEN_KEYS){
    const value=input.tokens?.['--'+key]??input.tokens?.[key]??(COMPONENT_TOKEN_KEYS.includes(key)?input.tokens?.['--qj-'+key]:undefined)
    if(value==null)continue
    if(!validDesignToken(key,value))throw new Error('主题变量格式不对：'+key)
    tokens['--'+key]=value.trim()
    if(designAliases[key]&&key!=='border-color')tokens[designAliases[key]]=value.trim()
  }
  const edges=Object.fromEntries(Object.entries(packCssVars({tokens})).map(([key,value])=>[key,[...value.matchAll(/var\(\s*(--[\w-]+)/g)].map(m=>m[1])]))
  const visiting=new Set(),done=new Set()
  function visit(key){if(visiting.has(key))throw new Error('主题变量循环引用：'+key);if(done.has(key)||!edges[key])return;visiting.add(key);edges[key].forEach(visit);visiting.delete(key);done.add(key)}
  Object.keys(edges).forEach(visit)
  if (!Object.keys(tokens).length) throw new Error('美化包至少要有一个主题变量。')
  const bubble = input.bubble && typeof input.bubble === 'object' ? {
    style: PACK_BUBBLE_STYLES.includes(input.bubble.style) ? input.bubble.style : undefined,
    radius: Number.isFinite(Number(input.bubble.radius)) ? Math.min(28, Math.max(4, Number(input.bubble.radius))) : undefined,
    me: isColor(input.bubble.me) ? String(input.bubble.me).trim() : undefined,
    ai: isColor(input.bubble.ai) ? String(input.bubble.ai).trim() : undefined,
  } : undefined
  const background = input.background && typeof input.background === 'object' ? {
    image: typeof input.background.image === 'string' && /^(https?:|data:image\/)/.test(input.background.image) ? input.background.image : undefined,
    color: isColor(input.background.color) ? String(input.background.color).trim() : undefined,
    opacity: Number.isFinite(Number(input.background.opacity)) ? Math.min(1, Math.max(0.1, Number(input.background.opacity))) : undefined,
  } : undefined
  const font = input.font && typeof input.font === 'object' ? {
    scope: input.font.scope==='headings'?'headings':undefined,
    family: typeof input.font.family === 'string' ? input.font.family.trim().slice(0, 60) : undefined,
    src: typeof input.font.src === 'string' && /^data:font\//.test(input.font.src) && input.font.src.length < 2_000_000 ? input.font.src : undefined,
  } : undefined
  const controls = input.controls && typeof input.controls === 'object' ? {
    radius: input.controls.radius != null && Number.isFinite(Number(input.controls.radius)) ? Math.min(32, Math.max(0, Number(input.controls.radius))) : undefined,
    motionMs: input.controls.motionMs != null && Number.isFinite(Number(input.controls.motionMs)) ? Math.min(600, Math.max(0, Number(input.controls.motionMs))) : undefined,
  } : undefined
  // CSS 是未信任的文件内容；注入前走 CSSOM 白名单。只有本仓库
  // 发出的、精确匹配签名摘要的独立包保留原有场景排版规则。
  const css = typeof input.css === 'string' && input.css.trim() ? sanitizePackCss(input.css) : undefined
  const avatarFrames = {}
  if (input.avatarFrames && typeof input.avatarFrames === 'object') {
    for (const key of AVATAR_FRAME_KEYS) {
      const value = input.avatarFrames[key]
      if (typeof value === 'string' && /^(data:image\/|https:\/\/)/.test(value) && value.length < 400000) {
        avatarFrames[key] = value
      }
    }
  }
  const icons = {}
  if (input.icons && typeof input.icons === 'object') {
    for (const [key, value] of Object.entries(input.icons)) {
      if (!PACK_ICON_KEYS.includes(String(key))) continue
      const glyph=themeIconCandidate(value)
      if(glyph)icons[String(key)]=glyph
    }
  }
  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    id: String(input.id || 'pack-' + hash(name + JSON.stringify(tokens))),
    name,
    author: String(input.author || '').slice(0, 40),
    description: String(input.description || '').slice(0, 120),
    tokens, bubble, background, controls,
    font: font && (font.family || font.src) ? font : undefined,
    icons: Object.keys(icons).length ? icons : undefined,
    css,
    avatarFrames: Object.keys(avatarFrames).length ? avatarFrames : undefined,
  }
}

function hash(text) {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return Math.abs(h).toString(36)
}

export function parseThemePack(text) {
  let data
  try { data = JSON.parse(String(text || '')) } catch { throw new Error('不是合法的 JSON 文件。') }
  return normalizeThemePack(data)
}

let packsCacheRaw, packsCacheList, durablePacks=null, hydratePromise=null
let operations=Promise.resolve()
export function loadThemePacks(storage = globalThis.localStorage) {
  if(storage===globalThis.localStorage && durablePacks!==null)return durablePacks
  const raw = (() => { try { return storage?.getItem(PACKS_KEY) ?? null } catch { return null } })()
  if (storage === globalThis.localStorage && raw === packsCacheRaw && packsCacheList) return packsCacheList
  // 形状/解析损坏保留原文（rescan P1-1），不再静默回空被首写抹掉。
  const list = readStoredJsonGuarded(storage, PACKS_KEY, [], Array.isArray).value
  const packs = list.map((p) => { try { return normalizeThemePack(p) } catch { return null } }).filter(Boolean)
  if (storage === globalThis.localStorage) { packsCacheRaw = raw; packsCacheList = packs }
  return packs
}

// Isolated legacy-storage tests only. Browser writes must use the durable path;
// permitting a synchronous localStorage save would fork the authoritative list.
function assertLegacyTestStorage(storage){
  if(!storage || storage===globalThis.localStorage)throw new Error('浏览器主题包必须通过异步持久化接口写入。')
}
export function saveThemePacks(list, storage, { explicitDelete = false } = {}) {
  assertLegacyTestStorage(storage)
  const clean = (Array.isArray(list) ? list : []).map((p) => normalizeThemePack(p)).slice(0, 24)
  const rawText = JSON.stringify(clean)
  // explicitDelete（用户主动删包腾配额，rescan P2）：损坏原文保留
  // 失败也不锁死删除——删包正是腾空间的修复动作；普通空保存仍拦。
  try { centralSet(storage,PACKS_KEY, rawText,{validate:Array.isArray,
    guardValue:explicitDelete && clean.length === 0 ? [{ id: '__explicit-delete__' }] : clean}) }
  catch (error) {
    if (error?.code === 'CORRUPT_OVERWRITE_BLOCKED') throw new Error('已导入主题包数据损坏且原文无法保留，已拒绝覆盖。')
    if (typeof error?.code === 'string' && error.code.startsWith('RESTORE_')) throw error
    throw new Error('主题包太大，存不下，未导入。先删几个旧包再试。')
  }
  // 回读校验，防假成功（写了但重启即丢）。32：只比对回读原文，
  // 不再把数 MB 的包全量 JSON.parse+normalize 一遍（导入大包时
  // 这一步和写盘叠在一起冻主线程）；校验通过顺手刷新缓存，
  // 后续 loadThemePacks 直接命中。
  if (storage && storage.getItem(PACKS_KEY) !== rawText) throw new Error('主题包保存校验失败，未导入。')
  if (storage === globalThis.localStorage) { packsCacheRaw = rawText; packsCacheList = clean }
  return clean
}

export function upsertThemePack(pack, storage) {
  assertLegacyTestStorage(storage)
  const list = loadThemePacks(storage).filter((p) => p.id !== pack.id)
  return saveThemePacks([pack, ...list], storage)
}

export function removeThemePack(id, storage) {
  assertLegacyTestStorage(storage)
  const list = loadThemePacks(storage).filter((p) => p.id !== id)
  if (getActivePackId(storage) === id) setActivePack('', storage)
  return saveThemePacks(list, storage, { explicitDelete: true })
}

// IndexedDB is authoritative only after a strict read. Legacy keys remain untouched
// until their migration commits and an independent read verifies the exact payload.
function strictPacks(raw){
  if(!Array.isArray(raw))throw new Error('主题包数据损坏，已保留原数据，拒绝覆盖。')
  return raw.map(normalizeThemePack)
}
function publishPacks(packs){
  durablePacks=packs
  globalThis.window?.dispatchEvent(new Event('aihome:theme-pack'))
  return packs
}
export function hydrateThemePacks(){
  if(hydratePromise)return hydratePromise
  hydratePromise=(async()=>{
    const storage=globalThis.localStorage
    const legacy=storage.getItem(PACKS_KEY)
    let stored=await readStoredThemePacks()
    if(stored===null&&legacy!==null){
      const migrated=strictPacks(JSON.parse(legacy))
      stored=await updateStoredThemePacks(old=>old===null?migrated:strictPacks(old))
      const verified=await readStoredThemePacks()
      if(JSON.stringify(verified)!==JSON.stringify(stored))throw new Error('主题包迁移回读校验失败，旧包仍保留。')
      // Only remove the exact old snapshot that has been copied, not a new write.
      if(JSON.stringify(stored)===JSON.stringify(migrated)&&storage.getItem(PACKS_KEY)===legacy){
        try{centralRemove(storage,PACKS_KEY)}catch{/* 已验证的副本仍在，旧源也仍在 */}
      }
    }
    return publishPacks(stored===null?[]:strictPacks(stored))
  })().catch(error=>{hydratePromise=null;throw error})
  return hydratePromise
}
function modifyDurablePacks(change){
  const operation=operations.then(async()=>{
    await hydrateThemePacks()
    const next=await updateStoredThemePacks(old=>change(old===null?[]:strictPacks(old)))
    const verified=await readStoredThemePacks()
    if(JSON.stringify(next)!==JSON.stringify(verified))throw new Error('主题包保存回读校验失败，请重新打开检查。')
    return publishPacks(strictPacks(verified))
  })
  operations=operation.catch(()=>{})
  return operation
}
export async function upsertThemePackDurable(pack){
  const clean=normalizeThemePack(pack)
  return modifyDurablePacks(old=>{
    const next=[clean,...old.filter(p=>p.id!==clean.id)]
    if(next.length>24)throw new Error('主题包已达24份，请先手动删除不需要的主题。')
    return next
  })
}
export async function removeThemePackDurable(id){
  const next=await modifyDurablePacks(old=>old.filter(p=>p.id!==id))
  if(getActivePackId()===id)setActivePack('')
  return next
}

export function getActivePackId(storage = globalThis.localStorage) {
  try { return storage?.getItem(ACTIVE_PACK_KEY) || '' } catch { return '' }
}

export function setActivePack(id, storage = globalThis.localStorage) {
  centralAssertNoLeftover(storage, '主题选择保存')
  try { if (id) centralSet(storage,ACTIVE_PACK_KEY, id); else centralRemove(storage,ACTIVE_PACK_KEY) } catch { throw new Error('主题选择保存失败。') }
}

// Old built-in selections stored only their ID. Clear that reference, but
// never remove or overwrite a real user-imported pack, even with a matching ID.
export function retireBuiltInThemeSelection(storage = globalThis.localStorage) {
  if(storage===globalThis.localStorage && durablePacks===null)return false
  const retiredId=getActivePackId(storage)
  if (!['qijian-gingerbread-christmas','qijian-night-white'].includes(retiredId) || loadThemePacks(storage).some(pack => pack.id === retiredId)) return false
  try{setActivePack('', storage)}catch{return false}
  return true
}

function clearlyTransparentIconPaint(value){
  const token=value.trim()
  if(/^#[\da-f]{3}0$|^#[\da-f]{6}0[0-6]$/i.test(token))return true
  const alpha=token.match(/^(?:rgba?|hsla?)\([^)]*(?:,|\/)\s*(0(?:\.\d+)?%?)\s*\)$/i)?.[1]
  // Only explicit opacity is inspected; legacy rgb()/hsl() third channels
  // are not alpha, even if their value happens to be zero.
  return !!alpha&&(token.includes('/')||token.split(',').length===4)&&parseFloat(alpha)<(alpha.endsWith('%')?3:.03)
}

export function themeWindowArt(pack) {
  const result={}
  for (const slot of ['record','flowers']){
    const key='home-'+slot+'-image'
    const value=pack?.tokens?.['--'+key]
    if(typeof value!=='string'||!validDesignToken(key,value)||value==='none')continue
    const path=value.trim().slice(4,-1).replace(/^["']|["']$/g,'')
    if(path)result[slot]=path
  }
  return result
}

// 包美术槽位取图：token 值是 url(...)，渲染组件要裸 URL。
export function themePackArt(pack, key) {
  const value = pack?.tokens?.['--' + key]
  if (typeof value !== 'string' || !validDesignToken(key, value) || value === 'none') return undefined
  const path = value.trim().slice(4, -1).replace(/^["']|["']$/g, '')
  return path || undefined
}

export function packCssVars(pack) {
  if (!pack) return {}
  const vars = {}
  const map = {
    accent:'--accent', accentSoft:'--accent-soft', accentContrast:'--accent-contrast',
    pageBg:'--page-bg', surface:'--surface', surfaceElevated:'--surface-elevated', card:'--card', field:'--field',
    ink:'--ink', muted:'--muted', line:'--line', ok:'--ok', warning:'--warning', danger:'--danger',
    control:'--control-bg', controlHover:'--control-bg-hover', controlBorder:'--control-border',
    icon:'--icon', iconMuted:'--icon-muted', iconAccent:'--icon-accent', iconOk:'--icon-ok', iconWarning:'--icon-warning', iconDanger:'--icon-danger',
    buttonPrimary:'--button-primary-bg', buttonPrimaryText:'--button-primary-fg',
    buttonSecondary:'--button-secondary-bg', buttonSecondaryText:'--button-secondary-fg', buttonSecondaryBorder:'--button-secondary-border',
    buttonDanger:'--button-danger-bg', buttonDangerText:'--button-danger-fg',
  }
  for (const [key, cssVar] of Object.entries(map)) if (pack.tokens[key]) vars[cssVar] = pack.tokens[key]
  for(const [key,legacy] of Object.entries(designAliases))if(pack.tokens[legacy])vars['--'+key]=pack.tokens[legacy]
  // Old packs use line for both meanings. Older normalizers also copied an
  // explicit border-color into line; don't let that synthetic alias retint dividers.
  const legacyLine=pack.tokens.line!==pack.tokens['--border-color']?pack.tokens.line:undefined
  if(legacyLine)vars['--divider-color']=legacyLine
  if(pack.controls?.radius!=null)vars['--radius-control']=pack.controls.radius+'px'
  if (pack.tokens.ink) vars['--text-primary'] = pack.tokens.ink
  if (pack.tokens.muted) vars['--text-secondary'] = pack.tokens.muted
  if (legacyLine) vars['--divider'] = legacyLine
  if (pack.background?.image) vars['--bg-image-page'] = `url(${pack.background.image})`
  if (pack.tokens.icon&&!clearlyTransparentIconPaint(pack.tokens.icon)){
    const value=pack.tokens.icon
    if(!globalThis.CSS?.supports||globalThis.CSS.supports('color',value))vars['--theme-icon-color']=value
  }
  if (pack.controls?.radius != null) vars['--theme-control-radius'] = pack.controls.radius + 'px'
  if (pack.controls?.motionMs != null) vars['--interaction-duration'] = pack.controls.motionMs + 'ms'
  if (pack.tokens.accent) vars['--accent-ink'] = pack.tokens.accent
  if (pack.tokens.pageBg) vars['--app-bg'] = pack.tokens.pageBg
  if (pack.background?.image) {
    vars['--wallpaper'] = `url(${pack.background.image})`
    vars['--pack-chat-bg'] = `url(${pack.background.image})`
  } else if (pack.background?.color) {
    vars['--wallpaper'] = pack.background.color
    vars['--pack-chat-bg'] = pack.background.color
  }
  if (pack.background?.opacity) {
    vars['--wallpaper-opacity'] = String(pack.background.opacity)
    vars['--pack-bg-opacity'] = String(pack.background.opacity)
  }
  if (pack.font?.family || pack.font?.src) {
    const family = pack.font.src ? packedFontFamily(pack)+', "Noto Sans CJK SC", "Noto Sans SC", system-ui, sans-serif' : pack.font.family
    if(pack.font.scope==='headings'){
      vars['--theme-heading-font']=family
      vars['--dream-journal-title-font']=family
    }else{
      vars['--theme-font-family'] = family
      vars['--pack-font-family'] = family
    }
  }
  if (pack.bubble?.me) vars['--bubble-me-bg'] = pack.bubble.me
  if (pack.bubble?.ai) vars['--bubble-ai-bg'] = pack.bubble.ai
  const componentNames=new Set(COMPONENT_TOKEN_KEYS)
  const wireName=key=>componentNames.has(key)?'--qj-'+key:'--'+key
  for(const key of DESIGN_TOKEN_KEYS){
    const value=pack.tokens['--'+key]
    if(value)vars[wireName(key)]=value.replace(/var\(\s*--([\w-]+)/g,(reference,target)=>componentNames.has(target)?'var('+wireName(target):reference)
  }
  for(const family of ['action','pill']){
    const prefix='--qj-'+family+'-'
    const mask=vars[prefix+'mask'],clip=vars[prefix+'clip']
    if(mask||clip){
      const shaped=(mask&&mask!=='none')||(clip&&clip!=='none')
      vars[prefix+'skin-content']=shaped?'""':'none'
      vars[prefix+'skin-host-bg']=shaped?'var(--transparent)':'initial'
      vars[prefix+'skin-host-border']=shaped?(family==='action'?'0':'var(--border-width) var(--border-style) transparent'):'initial'
      vars[prefix+'skin-host-shadow']=shaped?'var(--shadow-none)':'initial'
    }
  }
  for(const slot of ['record','flowers']){
    const art=vars['--home-'+slot+'-image']
    if(art&&art!=='none')vars['--home-'+slot+'-art-blend']='normal'
  }
  for(const motif of stampMotifs){
    const art=vars['--home-stamp-art-'+motif]
    if(art&&art!=='none')vars['--home-stamp-original-'+motif]='0'
  }
  if(vars['--theme-font-family'])vars['--dream-journal-title-font']=vars['--theme-font-family']
  if(vars['--relief-image'])vars['--relief-image-content']=vars['--relief-image']==='none'?'none':'""'
  if(pack.tokens['--divider-color'])vars['--divider']=pack.tokens['--divider-color']
  if(pack.tokens['--radius-control'])vars['--theme-control-radius']=pack.tokens['--radius-control']
  // CSS aliases resolve on the scope where they are declared. Rebind the
  // dependent controls at a scope with local source tokens (assistant packs).
  const linked={
    '--control-bg':'--bg-subtle','--control-bg-hover':'--accent-soft','--control-bg-active':'--accent-soft',
    '--control-border':'--border-color','--icon':'--text-primary','--icon-muted':'--text-secondary','--icon-accent':'--accent-color',
    '--button-primary-bg':'--accent-color','--button-primary-fg':'--accent-text',
    '--button-secondary-bg':'--bg-subtle','--button-secondary-fg':'--text-primary','--button-secondary-border':'--border-color',
    '--focus-ring':'--accent-color',
  }
  for(const [target,source] of Object.entries(linked))if(!(target in vars)&&source in vars)vars[target]='var('+source+')'
  if(vars['--theme-font-family'])vars['--font-family']='var(--theme-font-family)'
  return vars
}

export const PACK_VAR_NAMES=[
  ...DESIGN_TOKEN_KEYS.map(key=>'--'+key),
  ...COMPONENT_TOKEN_KEYS.map(key=>'--qj-'+key),
  ...['action','pill'].flatMap(kind=>['content','host-bg','host-border','host-shadow'].map(key=>'--qj-'+kind+'-skin-'+key)),
  '--accent','--accent-soft','--accent-contrast','--accent-ink','--page-bg','--app-bg','--surface','--surface-elevated','--card','--field',
  '--ink','--muted','--text-primary','--text-secondary','--divider','--bg-image-page','--line','--ok','--warning','--danger',
  '--control-bg','--control-bg-hover','--control-bg-active','--control-border','--focus-ring','--font-family',
  '--icon','--icon-muted','--icon-accent','--icon-ok','--icon-warning','--icon-danger',
  '--button-primary-bg','--button-primary-fg','--button-secondary-bg','--button-secondary-fg','--button-secondary-border','--button-danger-bg','--button-danger-fg',
  '--theme-control-radius','--interaction-duration','--theme-icon-color',
  '--home-record-art-blend','--home-flowers-art-blend',...stampMotifs.map(motif=>'--home-stamp-original-'+motif),'--dream-journal-title-font',
  '--relief-image-content','--wallpaper','--wallpaper-opacity','--theme-font-family','--pack-chat-bg','--pack-bg-opacity','--pack-font-family','--bubble-me-bg','--bubble-ai-bg',
]
// Base/Skin 接口：骨架定几何。主题/美化包只给颜色、字体、图标、背景、
// 气泡、头像框与装饰位；几何变量在注入层统一锁回骨架值（包数据不动，
// 已导入包不会因白名单收紧被整包丢弃）。气泡圆角不在此列。
const SKELETON_GEOMETRY_VARS={
  '--radius':'2px','--radius-sm':'2px','--radius-md':'2px','--radius-lg':'4px',
  '--radius-sheet':'4px','--radius-card':'2px','--radius-control':'2px','--theme-control-radius':'2px',
  '--border-width':'1px',
  '--space-1':'4px','--space-2':'8px','--space-3':'12px','--space-4':'16px','--space-5':'20px','--space-6':'24px',
  '--qj-pill-height':'32px','--qj-pill-padding':'0 10px','--qj-pill-radius':'2px',
  '--qj-pill-mask':'none','--qj-pill-clip':'none',
  '--qj-panel-radius':'2px',
  '--qj-action-height':'32px','--qj-action-padding':'0 10px','--qj-action-radius':'2px',
  '--qj-action-mask':'none','--qj-action-clip':'none',
  '--qj-row-divider-inset':'0px',
  '--qj-range-track-size':'3px','--qj-range-thumb-size':'16px','--qj-range-thumb-radius':'50%',
}
// 包可写但骨架 CSS 已有默认值：删掉包值即回骨架。
// --page-header-height 不在此列：它是顶栏内装饰画的槽高（蜡笔 114/晴空 0），
// CSS 已按顶栏实际高封顶，不改变骨架几何；丢弃会让蜡笔大图消失、晴空误显。
const SKELETON_GEOMETRY_DROP=['--ui-control-height','--ui-row-height','--ui-section-gap','--ui-content-gutter','--utility-icon-size']
// --skin-* 桥接：骨架层只读 skin 插槽，主题 token 经此派生（素胚已自带
// skin 值时不覆盖）。值用 var() 引用，包色变化自动跟随。
const SKIN_BRIDGE_VARS={
  '--skin-canvas-bg':'var(--page-bg)','--skin-bg-page':'var(--page-bg)',
  '--skin-bg-surface':'var(--surface)','--skin-bg-control':'var(--field)',
  '--skin-bg-overlay':'var(--surface-elevated,var(--surface))','--skin-bg-subtle':'var(--field)',
  '--skin-text-primary':'var(--ink)','--skin-text-secondary':'var(--muted)','--skin-text-muted':'var(--muted)',
  '--skin-accent':'var(--accent)','--skin-accent-text':'var(--accent-contrast)',
  '--skin-success':'var(--ok)','--skin-danger':'var(--danger)',
  '--skin-switch-off-bg':'var(--field)','--skin-switch-off-border':'var(--line)',
  '--skin-switch-on-bg':'var(--accent)','--skin-switch-thumb-on':'var(--accent-contrast)',
  '--skin-switch-thumb-off':'var(--muted)','--skin-switch-thumb':'var(--accent-contrast)',
  '--skin-slider-track':'var(--line)',
  '--skin-line-color':'var(--line)','--skin-line-active':'var(--accent)','--skin-line-divider':'var(--divider)',
}
let baseThemeVars={}
let appliedThemeKeys=new Set()
const PACK_CSS_STYLE_ID='qijian-pack-css'
// 只信任仓库发出的四套独立主题的完整 CSS 字节（含 ZIP 内图案展开的
// data URL）。主题 ID/作者可伪造，绝不能据它们放行布局规则。更新这些
// 官方主题时用 build-theme-packs 生成包，更新摘要并通过往返测试。
const shippedCssDigests={
  'qijian-night-white':'4f6642e156f3e17cdd3fbca9599119171d43b05ab55bddb77a1bc78f679cce49',
  'qijian-pig-claw':'bfbb3c5fffe89fc75b9a9ac79759e0efad4bff4198ff5eb535545a6e78798dc2',
  'qijian-crayon-childbook':'706bbdf4f946f92e301117293fc2ffa7ef492e2c89ee979f6ff1fc4f7d0f7353',
  'qijian-rain-radio':'b5bb496493c816037c830dae607a9773e66acccb94a313842d78b26581c7a32f',
}
const trustedCss=new Map()
async function verifyShippedCss(pack){
  const expected=shippedCssDigests[pack?.id]
  if(!expected||!pack.css||!globalThis.crypto?.subtle)return false
  try{
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(pack.css))
    const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('')
    if(digest!==expected)return false
    trustedCss.set(pack.id,pack.css)
    return true
  }catch{return false}
}
// 任意来源的 CSS 仅允许绘制：CSSOM 先解析，逐声明明确白名单。
// 不接受第三方规则的变量覆盖、尺寸/位置、显示/遮罩、伪元素内容、
// 点击热区、层级、动效、远程请求或嵌套 @ 规则。无需手写 CSS 解析器。
const paintProperties=new Set(['color','background-color','background-image','border-color','border-top-color','border-right-color','border-bottom-color','border-left-color','outline-color','text-decoration-color','text-decoration-style','font-style','font-weight','fill','stroke'])
function paintOnlyCss(css){
  if(typeof globalThis.CSSStyleSheet!=='function')return ''
  try{
    const sheet=new CSSStyleSheet()
    sheet.replaceSync(css)
    const output=[]
    for(const rule of sheet.cssRules){
      if(rule.type!==1||!rule.style||!rule.selectorText)continue
      const declarations=[]
      for(const key of Array.from(rule.style)){
        if(!paintProperties.has(key))continue
        const value=rule.style.getPropertyValue(key)
        // 只支持纯色、渐变、已有 token；图案请通过主题 art token
        // 接入，拒绝 CSS URL 及其它间接资源表达式。
        if(/\\|url\s*\(|image-set\s*\(|cross-fade\s*\(|element\s*\(|attr\s*\(|expression\s*\(/i.test(value))continue
        declarations.push(key+':'+value)
      }
      if(declarations.length)output.push(rule.selectorText+'{'+declarations.join(';')+'}')
    }
    return output.join('\n')
  }catch{return ''}
}
let currentCssPackId='',currentCssSource='',cssRevision=0
export function applyPackCss(pack){
  const doc=globalThis.document
  if(!doc)return
  const id=pack?.id||'',css=pack?.css||''
  if(id===currentCssPackId&&css===currentCssSource)return
  currentCssPackId=id;currentCssSource=css
  const revision=++cssRevision
  const install=(text)=>{
    if(cssRevision!==revision)return
    let el=doc.getElementById(PACK_CSS_STYLE_ID)
    if(text){
      if(!el){el=doc.createElement('style');el.id=PACK_CSS_STYLE_ID;doc.head.appendChild(el)}
      if(el.textContent!==text)el.textContent=text
    }else if(el){el.remove()}
  }
  if(!css){install('');return}
  if(trustedCss.get(id)===css){install(css);return}
  install(paintOnlyCss(css))
  if(shippedCssDigests[id])void verifyShippedCss(pack).then(ok=>{if(ok)install(css)})
}
export function applyPackVars(pack, fallback){
  if(fallback!==undefined)baseThemeVars={...fallback}
  const root=globalThis.document?.documentElement
  setThemeIcons(pack?.icons)
  applyPackCss(pack)
  if(!root)return
  root.toggleAttribute?.('data-radio-theme',pack?.tokens['--home-layout']==='radio')
  root.toggleAttribute?.('data-gingerbread-theme',pack?.tokens['--home-layout']==='gingerbread')
  const vars={...baseThemeVars,...packCssVars(pack)}
  for(const key of SKELETON_GEOMETRY_DROP)delete vars[key]
  Object.assign(vars,SKELETON_GEOMETRY_VARS)
  for(const [key,value] of Object.entries(SKIN_BRIDGE_VARS))if(!(key in vars))vars[key]=value
  for(const key of new Set([...PACK_VAR_NAMES,...appliedThemeKeys]))if(!(key in vars)&&root.style.getPropertyValue?.(key))root.style.removeProperty(key)
  appliedThemeKeys=new Set(Object.keys(vars))
  applyPackFont(pack)
  // The document scope covers page shells and body-level dialogs alike. A
  // partial pack overrides its own values, not the active built-in fallback.
  // 224 差分写入：一次切换会 apply 两次（设置页即时 + App effect），
  // 值没变的变量不重写，第二次近乎零成本，也少触发样式失效。
  for(const [key,value] of Object.entries(vars))if(root.style.getPropertyValue?.(key)!==String(value))root.style.setProperty(key,value)
  globalThis.document.body?.classList.toggle('has-pack',!!pack)
  void applyDerivedPalette(pack)
}

const FONT_STYLE_ID='qijian-pack-font'
const ASSISTANT_FONT_STYLE_ID='qijian-assistant-pack-font'
const packedFontFamily=pack=>'qijian-font-'+hash(pack.id+':'+pack.font.src.length+':'+pack.font.src.slice(-64))
function applyPackFont(pack,id=FONT_STYLE_ID){
  const doc=globalThis.document
  if(!doc)return
  let el=doc.getElementById(id)
  if(pack?.font?.src){
    if(!el){el=doc.createElement('style');el.id=id;doc.head.appendChild(el)}
    // JSON quoting keeps the supplied data URL one CSS string.
    const css='@font-face{font-family:'+packedFontFamily(pack)+';src:url('+JSON.stringify(pack.font.src)+');font-display:swap}'
    if(el.textContent!==css)el.textContent=css
  }else if(el){el.remove()}
}
export function applyAssistantPackFont(pack){applyPackFont(pack,ASSISTANT_FONT_STYLE_ID)}

// ── ZIP 美化包：pack.json + 同目录资源（图片 / 字体）──
const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf' }
function mimeOf(name) { const ext = String(name).split('.').pop()?.toLowerCase() || ''; return MIME_BY_EXT[ext] || 'application/octet-stream' }

export async function packFromZip(buffer) {
  const files = await readZip(buffer)
  const names = [...files.keys()]
  const jsonName = names.find((n) => /(^|\/)pack\.json$/i.test(n)) || names.find((n) => /\.json$/i.test(n))
  if (!jsonName) throw new Error('ZIP 里缺少 pack.json。')
  const base = jsonName.includes('/') ? jsonName.slice(0, jsonName.lastIndexOf('/') + 1) : ''
  let raw
  try { raw = JSON.parse(new TextDecoder().decode(files.get(jsonName))) } catch { throw new Error('pack.json 不是合法 JSON。') }
  const resolve = (ref) => {
    if (typeof ref !== 'string' || !ref || /^(data:|https?:)/i.test(ref)) return ref
    const bytes = files.get(base + ref) || files.get(ref)
    return bytes ? bytesToDataUrl(bytes, mimeOf(ref)) : ref
  }
  if (raw.background && typeof raw.background === 'object') raw.background.image = resolve(raw.background.image)
  if (raw.tokens && typeof raw.tokens === 'object') for (const key of artTokens.flatMap(name=>[name,'--'+name])) {
    const value=raw.tokens[key]
    const match=typeof value==='string'&&/^url\((['"]?)([^"'()]+)\1\)$/i.exec(value.trim())
    if(match){
      const resolved=resolve(match[2])
      if(resolved!==match[2])raw.tokens[key]='url("'+resolved+'")'
    }
  }
  if (raw.icons && typeof raw.icons === 'object') for (const key of Object.keys(raw.icons)) raw.icons[key] = resolve(raw.icons[key])
  if (raw.font && typeof raw.font === 'object') raw.font.src = resolve(raw.font.src)
  if (raw.avatarFrames && typeof raw.avatarFrames === 'object') {
    for (const key of Object.keys(raw.avatarFrames)) raw.avatarFrames[key] = resolve(raw.avatarFrames[key])
  }
  // 226：包内 theme.css 是主题专属规则本体，url() 相对引用在导入时
  // 就地换成 data URL，之后整包只存一份 JSON，不依赖外部文件。
  const cssName = names.find((n) => n === base + 'theme.css') || names.find((n) => /(^|\/)theme\.css$/i.test(n))
  if (cssName && typeof raw.css !== 'string') {
    const cssBase = cssName.includes('/') ? cssName.slice(0, cssName.lastIndexOf('/') + 1) : ''
    raw.css = new TextDecoder().decode(files.get(cssName)).replace(
      /url\(\s*(['"]?)([^"')]+)\1\s*\)/gi,
      (whole, quote, ref) => {
        const clean = ref.trim()
        if (/^(data:|https?:|#)/i.test(clean)) return whole
        const bytes = files.get(cssBase + clean) || files.get(base + clean) || files.get(clean)
        return bytes ? 'url("' + bytesToDataUrl(bytes, mimeOf(clean)) + '")' : whole
      })
  }
  const pack=normalizeThemePack(raw)
  await verifyShippedCss(pack)
  return pack
}

// ── 从背景取色：手机主题那种「跟着壁纸走」的配色 ─────────────────────
// 背景是纯色就直接转 HSL；是图片就缩到 24×24 取平均色。再按明暗推导一整套 token。
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  let h = 0, s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  return [h * 360, s, l]
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))
const hsl = (h, s, l) => 'hsl(' + Math.round(h) + ' ' + Math.round(clamp(s, 0, 1) * 100) + '% ' + Math.round(clamp(l, 0, 1) * 100) + '%)'

export function paletteFromRgb(r, g, b) {
  const [h, s, l] = rgbToHsl(r, g, b)
  if (l < 0.48) {
    return {
      mode: 'dark',
      '--accent': hsl(h, s * 1.1 + 0.18, 0.62),
      '--accent-soft': hsl(h, 0.32, 0.26),
      '--accent-contrast': hsl(h, 0.12, 0.12),
      '--page-bg': hsl(h, 0.14, 0.10),
      '--app-bg': hsl(h, 0.14, 0.10),
      '--surface': hsl(h, 0.16, 0.14),
      '--surface-elevated': hsl(h, 0.16, 0.18),
      '--card': hsl(h, 0.15, 0.16),
      '--field': hsl(h, 0.14, 0.2),
      '--ink': hsl(h, 0.1, 0.93),
      '--muted': hsl(h, 0.08, 0.68),
      '--line': hsl(h, 0.12, 0.34),
    }
  }
  return {
    mode: 'light',
    '--accent': hsl(h, s * 1.1 + 0.18, 0.4),
    '--accent-soft': hsl(h, s * 0.8, 0.9),
    '--accent-contrast': '#ffffff',
    '--page-bg': hsl(h, s * 0.22, 0.94),
    '--app-bg': hsl(h, s * 0.22, 0.94),
    '--surface': hsl(h, s * 0.35, 0.97),
    '--surface-elevated': hsl(h, s * 0.28, 0.99),
    '--card': hsl(h, s * 0.28, 0.96),
    '--field': hsl(h, s * 0.3, 0.93),
    '--ink': hsl(h, s * 0.25, 0.2),
    '--muted': hsl(h, s * 0.18, 0.45),
    '--line': hsl(h, s * 0.3, 0.8),
  }
}

function colorToRgb(color) {
  const doc = globalThis.document
  if (!doc) return null
  const probe = doc.createElement('div')
  probe.style.color = color
  doc.body.appendChild(probe)
  const computed = getComputedStyle(probe).color
  probe.remove()
  const m = computed.match(/\d+/g)
  return m ? [+m[0], +m[1], +m[2]] : null
}

async function imageAverageRgb(src) {
  const doc = globalThis.document
  if (!doc || typeof Image === 'undefined') return null
  try {
    const img = new Image()
    img.src = src
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject })
    const canvas = doc.createElement('canvas')
    canvas.width = 24; canvas.height = 24
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0, 24, 24)
    const { data } = ctx.getImageData(0, 0, 24, 24)
    let r = 0, g = 0, b = 0, n = 0
    for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++ }
    return n ? [r / n, g / n, b / n] : null
  } catch { return null } // 跨域图片会画不进去，退回包里的 token
}

let paletteSeq = 0
let paletteCache
export async function applyDerivedPalette(pack) {
  const cacheKey=pack?(pack.id||'')+'|'+(pack.background?.color||'')+'|'+(pack.background?.image?pack.background.image.length+':'+pack.background.image.slice(-64):''):''
  // 同包重 apply 时 applyPackVars 已把派生变量摘掉，缓存命中也要差分写回，
  // 只是省掉图片取色解码。
  if(paletteCache?.key===cacheKey){
    const root=globalThis.document?.documentElement
    if(root)for(const [k,v] of paletteCache.entries)if(root.style.getPropertyValue?.(k)!==String(v))root.style.setProperty(k,v)
    globalThis.document?.body?.classList.toggle('pack-dark',paletteCache.dark)
    return paletteCache.palette
  }
  const seq = ++paletteSeq
  const bg = pack?.background
  if (!bg) { globalThis.document?.body?.classList.remove('pack-dark'); return null }
  let rgb = null
  if (bg.color) rgb = colorToRgb(bg.color)
  else if (bg.image) rgb = await imageAverageRgb(bg.image)
  if (seq !== paletteSeq) return null
  if (!rgb) { globalThis.document?.body?.classList.remove('pack-dark'); return null }
  const palette = paletteFromRgb(rgb[0], rgb[1], rgb[2])
  const root = globalThis.document?.documentElement
  if (!root) return null
  const explicit = packCssVars(pack)
  const derived=packCssVars({tokens:Object.fromEntries(Object.entries(designAliases).map(([key,legacy])=>[legacy,palette['--'+key]||palette[({pageBg:'--page-bg',accentContrast:'--accent-contrast'})[legacy]||'--'+legacy]]).filter(([,v])=>v))})
  const entries=Object.entries({...palette,...derived}).filter(([k])=>k!=='mode'&&!(k in explicit))
  for (const [k, v] of entries) if (root.style.getPropertyValue?.(k)!==String(v)) root.style.setProperty(k, v)
  globalThis.document.body?.classList.toggle('pack-dark', palette.mode === 'dark')
  paletteCache={key:cacheKey,entries,dark:palette.mode==='dark',palette}
  return palette
}
