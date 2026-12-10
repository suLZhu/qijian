import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { PACK_ICON_KEYS, THEME_PAPER_SLOTS, SETTINGS_THEME_PAPER_SLOTS, SETTINGS_THEME_TAB_PAPER_SLOTS, packCssVars, packFromZip, parseThemePack } from '../src/themePack.mjs'
import { SHARED_ICON_ALIASES, isEmbeddedIcon } from '../src/themeIconAssets.mjs'
import { isZip, readZip } from '../src/zip.mjs'

const UI_ICON_KEYS = Object.keys(JSON.parse(await readFile(new URL('./ui-icon-map.json',import.meta.url),'utf8')))
const isOnline = src => /^https?:/i.test(src ?? '')
const assetPath = src => /[\/\\]|\.(?:png|webp|jpe?g|gif|svg)$/i.test(src)
const color = (css, key) => !!css['--' + key]
const defaultChecks = [
  ['font-roles', '分角色字体', '现有主题包只载入单份字体，标题、夜梦封面和聊天长图仍需各自接管及中文回退。'],
  ['native-art', '原生来电与锁屏', '当前原生桥仅同步颜色、遮罩与压纹开关，不传入主题画、图标或字体。'],
]
export const ACCEPTANCE = [
  '花笺 → 新主题 → 花笺 → 重启；核对主题设置和素材持久化。',
  '双窗及全部邮票、第二屏与朋友圈、设置一级／二级、小手机及内页、记忆回廊与夜梦封面。',
  '单聊和群聊：长文、图片、语音、输入工具、选模、弹窗；检查窄屏、字号、选中及禁用态。',
  '中文常用与生僻字、数字和西文离线验证；独立助手外观继续优先，不影响头像、照片或用户自设封面。',
  'Android 真机核对系统栏可读性、原生锁屏与来电；系统权限框不算可换肤范围。',
]

export async function inspectThemeCoverage(bytes) {
  const zip = isZip(bytes)
  const serialized = zip ? null : new TextDecoder().decode(bytes)
  const pack = zip ? await packFromZip(bytes) : parseThemePack(serialized)
  const archive=zip?await readZip(bytes):null
  const names=[...(archive?.keys()||[])]
  const jsonName=names.find(name=>/(^|\/)pack\.json$/i.test(name))||names.find(name=>/\.json$/i.test(name))
  const base=jsonName?.slice(0,jsonName.lastIndexOf('/')+1)||''
  const raw=JSON.parse(zip?new TextDecoder().decode(archive.get(jsonName)):serialized)
  const css = packCssVars(pack)
  const rows = []
  const add = (id, name, status, detail) => rows.push({ id, name, status, detail })
  const slot = (id, name, value, whenMissing) => add(id, name,
    !value ? 'fallback' : isOnline(value) ? 'review' : 'covered',
    !value ? whenMissing : isOnline(value) ? '使用联网素材；断网和解码待验。' : '已读取包内配置；实际显示仍需验收。')
  const bg = pack.background?.image || css['--bg-image-page']?.replace(/^url\((['"]?)(.*?)\1\)$/, '$2')
  slot('wallpaper','共享壁纸',bg==='none'?null:bg,'未提供共用壁纸，使用底色／内置背景。')
  const texture=css['--relief-image']?.replace(/^url\((['"]?)(.*?)\1\)$/, '$2')
  slot('relief','压纹与装饰',texture==='none'||css['--relief-opacity']==='0'?null:texture,'未提供可见装饰图，或已主动关闭。')
  const tokens = [
    ['palette','基础配色',['bg-page','bg-surface','bg-subtle','text-primary','text-secondary','accent-color','border-color','divider-color']],
    ['home-palette','主页色板',['home-page-ground','home-letter-paper','home-window-border','home-ink','home-muted','home-dot-active']],
    ['controls','通用控件',['qj-pill-bg','qj-action-bg','qj-panel-bg','qj-range-track-bg','qj-range-thumb-bg','qj-send-bg','qj-check-bg','qj-check-fg']],
    ['bubble','两侧气泡颜色',['bubble-me-bg','bubble-ai-bg']],
  ]
  for (const [id,name,keys] of tokens) {
    const missing=keys.filter(key=>!color(css,key))
    add(id,name,missing.length?'fallback':'covered',missing.length?'沿用默认：'+missing.join('、'):'已配置样式变量。')
  }
  const missingIcons=[],textIcons=[],bitmapIcons=[],invalidIcons=[]
  const supportedIcons=new Set(PACK_ICON_KEYS)
  const registeredIcon=key=>{
    if(!supportedIcons.has(key))return undefined
    const authored=raw?.icons?.[key]
    if(typeof authored==='string'&&!isEmbeddedIcon(authored)&&assetPath(authored)&&
      (!zip||!(archive.has(base+authored)||archive.has(authored))||!isEmbeddedIcon(pack.icons?.[key]))){
      if(!invalidIcons.includes(key))invalidIcons.push(key)
      return undefined
    }
    return pack.icons?.[key]
  }
  for (const key of UI_ICON_KEYS) {
    const icon=registeredIcon(key)||registeredIcon(SHARED_ICON_ALIASES[key])
    const list=!icon?missingIcons:isEmbeddedIcon(icon)?bitmapIcons:textIcons
    list.push(key)
  }
  add('icons','通用图标',missingIcons.length?'fallback':'covered',
    `${UI_ICON_KEYS.length} 个入口：图片 ${bitmapIcons.length}，文字图形 ${textIcons.length}，默认兜底 ${missingIcons.length}。`)
  if(invalidIcons.length)add('icon-assets','图标文件','review','读取不到或格式不受支持：'+invalidIcons.join('、'))
  add('font','离线字体',pack.font?.src?'covered':'fallback',
    pack.font?.src?'已读取字体文件；字形、授权、显示及重启待验。':
      pack.font?.family?'只有字体名称，没有读取到字体文件；换设备可能回退。':'没有读取到字体文件，使用默认字体。')
  const isArt=key=>!!css['--'+key]&&css['--'+key]!=='none'
  for(const [id,name,keys] of [
    ['home-art','双窗画与快捷入口',['home-record-image','home-flowers-image','home-quick-art']],
    ['home-stamps','六款邮票画',['sprig','wildflower','record','airplane','cottage','cats'].map(motif=>'home-stamp-art-'+motif)],
  ]){
    const missing=keys.filter(key=>!isArt(key))
    add(id,name,missing.length?'fallback':'covered',missing.length?'沿用原画：'+missing.join('、'):'已提供独立素材，显示效果和日期保留待验。')
  }
  const missingPaper=THEME_PAPER_SLOTS.filter(slot=>!css['--paper-'+slot])
  add('page-backgrounds','页面专用底图',missingPaper.length?'fallback':'covered',
    missingPaper.length?'沿用共享底图：'+missingPaper.join('、'):'已提供 '+THEME_PAPER_SLOTS.length+' 个页面／场景底图或明确净色；显示效果需逐页验。')
  const settingsArt=[...Object.values(SETTINGS_THEME_PAPER_SLOTS),...Object.values(SETTINGS_THEME_TAB_PAPER_SLOTS)]
  const settingsCovered=settingsArt.filter(isSlot=>!!css['--paper-'+isSlot]).length
  add('settings-art','设置分区底图',settingsCovered===settingsArt.length?'covered':'fallback',`${settingsCovered}/${settingsArt.length} 个设置分区／子页独立底图，其余沿用主题位置底图。`)
  const headerSlots=[...THEME_PAPER_SLOTS.filter(slot=>slot!=='dialog'),...settingsArt]
  const hasHeader=parseFloat(css['--page-header-height']||'0')>0
  const headerCount=hasHeader?headerSlots.filter(slot=>isArt('page-header-art-'+slot)).length:0
  add('page-header-art','全站页眉插画',headerCount===headerSlots.length?'covered':'fallback',
    hasHeader?`${headerCount}/${headerSlots.length} 个页面或设置子页提供独立页眉。`:'未启用独立页眉插画。')
  const footerCount=headerSlots.filter(slot=>isArt('page-footer-art-'+slot)).length
  add('page-footer-art','全站页尾插画',footerCount===headerSlots.length?'covered':'fallback',
    `${footerCount}/${headerSlots.length} 个页面或设置子页提供独立页尾；未提供的按主题通用页尾回退。`)
  const settingsFinish=(hasHeader&&isArt('page-header-art-settings')?['select-paper-art']:['settings-banner-art','select-paper-art']).filter(key=>!isArt(key))
  add('settings-finish','设置横幅与下拉纸纹',settingsFinish.length?'fallback':'covered',
    settingsFinish.length?'沿用默认横幅或弹层纸纹：'+settingsFinish.join('、'):'专用横幅与下拉纸纹均已提供。')
  const stitch=css['--bubble-stitch']
  const cornerStitch=css['--bubble-stitch-layout']==='corners'
  const stitchOn=cornerStitch||Boolean(stitch&&stitch!=='none')
  add('bubble-stitch','聊天气泡缝线',stitchOn?'covered':'fallback',
    cornerStitch?'已配置为双侧对角短缝线。':stitchOn?'已配置整圈缝线。':'未启用独立缝线。')
  for (const [id,name,detail] of defaultChecks) add(id,name,'engine',detail)
  // The app stores normalized packs as JSON data URLs. Approximation only:
  // other installed packs and app storage use the same quota.
  const storedBytes = Buffer.byteLength(JSON.stringify(pack))
  return {name:pack.name,format:zip?'zip':'json',fileBytes:bytes.length,storedBytes,rows,missingIcons,invalidIcons,acceptance:ACCEPTANCE}
}

const labels={covered:'包已提供',fallback:'沿用默认／缺素材',review:'需验证',engine:'需补引擎'}
function output(report) {
  return [
    `${report.name}｜${report.format.toUpperCase()}｜解包保存约 ${Math.ceil(report.storedBytes/1024)} KB`,
    ...report.rows.map(row=>`[${labels[row.status]}] ${row.name}：${row.detail}`),
    ...(report.missingIcons.length?['缺主题图标：'+report.missingIcons.join('、')]:[]),
    '验收（静态扫描不能替代）：', ...report.acceptance.map((item,i)=>`${i+1}. ${item}`)
  ].join('\n')
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const args=process.argv.slice(2)
    const files=args.filter(arg=>!arg.startsWith('-'))
    if(files.length!==1||args.some(arg=>arg.startsWith('-')&&arg!=='--json'&&arg!=='--strict')){
      console.error('用法：npm run theme:check -- <主题包.zip 或 .json> [--json] [--strict]')
      process.exitCode=1
    }else{
      const report=await inspectThemeCoverage(await readFile(files[0]))
      console.log(args.includes('--json')?JSON.stringify(report,null,2):output(report))
      if(args.includes('--strict')&&report.rows.some(row=>row.status!=='covered'))process.exitCode=2
    }
  }catch(err){console.error('主题巡检失败：'+err.message);process.exitCode=1}
}
