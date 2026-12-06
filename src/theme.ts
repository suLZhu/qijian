export type ThemeId='lavender'|'paper'|'forest'|'night'
export type ThemePrefs={theme:ThemeId;font:'serif'|'sans'|'custom';scale:number;radius:number;chatBackground:'theme'|'plain'|'custom1'|'custom2';chatBgOpacity:number;bubble:'soft'|'outlined'|'bare'|'letter'|'frame'|'vintage'|'nouveau'|'deco'|'cute'|'pixel'|'stamp'|'glass'|'comic'|'note'|'image'}
/** 本机自定义素材（字体/背景/气泡图，dataURL）。不进云端快照，只存浏览器。 */
export type CustomAssets={bg1:string;bg2:string;bubble:string;fontName:string;fontData:string}
export const EMPTY_ASSETS:CustomAssets={bg1:'',bg2:'',bubble:'',fontName:'',fontData:''}
/** 每位助手独立的聊天外观覆盖；'follow' 或缺省 = 跟随全局 */
export const BUBBLE_STYLES = [
  { id: 'soft', name: '柔和', desc: '默认填充' },
  { id: 'outlined', name: '线框', desc: '干净描边' },
  { id: 'bare', name: '无边框', desc: '透明，只留文字' },
  { id: 'letter', name: '旧信纸', desc: '泛黄横线信笺' },
  { id: 'frame', name: '复古花框', desc: '双线角花' },
  { id: 'vintage', name: '古典花框', desc: '雕版花纹' },
  { id: 'nouveau', name: '新艺术', desc: '藤蔓花边' },
  { id: 'deco', name: '小装饰', desc: '星点花边' },
  { id: 'cute', name: '可爱', desc: '奶油粉蝴蝶结' },
  { id: 'pixel', name: '彩色像素', desc: '8-bit 描边' },
  { id: 'stamp', name: '邮票', desc: '齿孔纸片' },
  { id: 'glass', name: '玻璃', desc: '半透明磨砂' },
  { id: 'comic', name: '漫画', desc: '粗描边投影' },
  { id: 'note', name: '便签', desc: '贴纸手写感' },
  { id: 'image', name: '自定义图', desc: '上传底图' },
] as const

export type PersonAppearancePref={chatBackground:string;bubble:string;themePackId?:string}
export const DEFAULT_THEME:ThemePrefs={theme:'lavender',font:'sans',scale:100,radius:16,chatBackground:'theme',chatBgOpacity:100,bubble:'soft'}
// Match the established home window paper. Page, raised paper and folded
// paper share the same undertone; user packs still replace the semantic tokens.
const FLOWER_PAPER={
  ground:'#f7f3ec', sheet:'#faf7f1', fold:'#f2ece1', shade:'#ebe2d6',
  line:'#dfd3c5', ink:'#34251d', muted:'#735b4c', pen:'#7d5940',
} as const
export const THEMES:{id:ThemeId;name:string;description:string;swatches:string[]}[]=[
 {id:'lavender',name:'花笺',description:'暖纸 · 花卉压纹 · 微彩图标',swatches:[FLOWER_PAPER.ground,FLOWER_PAPER.fold,FLOWER_PAPER.pen]},
 {id:'paper',name:'暖米白书页',description:'午后的旧书房',swatches:['#f5f0e6','#eee8dc','#9b7b64']},
 {id:'forest',name:'青绿茶室',description:'安静的山间茶香',swatches:['#eff4ef','#dce9df','#4e7863']},
 {id:'night',name:'深夜星河',description:'柔和的夜色',swatches:['#222735','#333a4e','#a8a3d9']}
]

/**
 * Typography tokens：以 Android Material 3 移动端阅读比例为视觉基准映射到 Web 层。
 * 这里**不**声称 px === sp：Android sp 会跟随系统字体缩放，Web 侧由两层共同承载——
 *  1. 原生 MainActivity 读取系统 fontScale 后设置 WebView.setTextZoom，整页文字等比缩放；
 *  2. App 内「字体大小」设置写成 --font-scale，只缩放这一组语义字号。
 * 在 390dp 视口 / 默认密度下，16sp 正文的视觉尺寸约等于 16px、行高 24px。
 * 组件只引用 --type-*，未来换主题或加字号档位不用逐页改 font-size。
 */
export const TYPOGRAPHY_TOKENS:Record<string,string>={
  '--type-display':'calc(21px * var(--font-scale,1))',   // 页面大标题 20–22sp
  '--type-title':'calc(16px * var(--font-scale,1))',     // 助手名 / 中型标题 16sp
  '--type-body':'calc(16px * var(--font-scale,1))',      // 聊天正文 16sp
  '--type-body-line':'1.5', // 聊天正文行高 = 1.5 × 字号（无单位，跟着任何缩放走，不会被固定 px 挤重叠）
  '--type-item':'calc(14.5px * var(--font-scale,1))',   // 普通设置项 14–15sp
  '--type-button':'calc(14px * var(--font-scale,1))',   // 普通按钮 14sp
  '--type-caption':'calc(12.5px * var(--font-scale,1))',// 次级信息 12–13sp
  '--type-meta':'calc(11px * var(--font-scale,1))',     // 时间 / token / latency / 状态 11–12sp
}
/** 与颜色无关的形与间距：Tokens → Components → Pages 的中间层。 */
export const SHAPE_TOKENS:Record<string,string>={
  '--radius-sm':'10px','--radius-md':'14px','--radius-lg':'20px','--radius-sheet':'24px','--radius-pill':'999px',
  '--shadow-sm':'0 2px 8px rgba(48,42,58,.06)','--shadow-md':'0 10px 28px rgba(48,42,58,.10)',
  '--space-1':'4px','--space-2':'8px','--space-3':'12px','--space-4':'16px','--space-5':'20px','--space-6':'24px',
}
export function themeStyle(p:ThemePrefs):Record<string,string>{
 // Shared semantic tokens. The three light themes intentionally reuse one purple /
 // green / red family so the sidebar, entertainment room, dashboard and chat never
 // drift into different purples. Night theme keeps the same meanings with lighter ink.
 const lightSemantics:Record<string,string>={
  '--accent-soft':p.theme==='lavender'?FLOWER_PAPER.shade:'#ede7f4',
  '--running':p.theme==='lavender'?'#333333':'#7a71b5','--running-soft':p.theme==='lavender'?'#f2f2f2':'#e8e3f6',
  '--ok':'#4f7d62','--ok-soft':'#dcecdf',
  '--danger':'#ac5f68','--danger-soft':'#f4dee1','--warning':'#a87935','--warning-soft':'#f4e8d2',
  '--shadow-card':'none',
  '--shadow-lift':'0 10px 28px rgba(64,50,74,.12)',
  // 默认控件色；主题包可覆盖对应变量。
  '--pixel-ink':'#2f2c33','--pixel-paper':'#f7f5f2',
  '--pixel-shadow':'rgba(47,44,51,.22)',
 }
 const nightSemantics:Record<string,string>={
  '--accent-soft':'#343049',
  '--running':'#b3aee0','--running-soft':'#3b3763',
  '--ok':'#86bd97','--ok-soft':'#2e4a39',
  '--danger':'#dd9ba1','--danger-soft':'#5c363c','--warning':'#e2bb72','--warning-soft':'#54452d',
  '--shadow-card':'0 5px 18px rgba(0,0,0,.28)',
  '--shadow-lift':'0 10px 28px rgba(0,0,0,.4)',
  '--pixel-ink':'#e8e6ee','--pixel-paper':'#262b3a',
  '--pixel-shadow':'rgba(0,0,0,.45)',
 }
 const moodPalette=p.theme==='night'?nightSemantics:lightSemantics
 const moods=Object.fromEntries(['danger','warning','ok'].map(name=>['--qj-mood-'+name,moodPalette['--'+name]]))
 const isDefault=p.theme==='lavender'
 const semantics=p.theme==='night'?nightSemantics:isDefault?{...lightSemantics,
  '--ok':'#444444','--warning':'#444444','--danger':'#444444',
  '--ok-soft':'#f4f4f4','--warning-soft':'#f4f4f4','--danger-soft':'#f4f4f4',
 }:lightSemantics
 // 全局 UI 语义层：页面只认这些 token，不再自己写一套颜色。
 // 美化包可以覆盖其中任意 token；未覆盖的值会继续从 accent / surface / field 等基础色派生。
 const uiSemantics:Record<string,string>={
  '--bg-page':'var(--page-bg)', '--bg-surface':'var(--surface)', '--bg-subtle':'var(--field)',
  '--border-color':'var(--line)', '--divider-color':'var(--divider)',
  '--accent-color':'var(--accent)', '--accent-text':'var(--accent-contrast)',
  '--radius-control':'var(--theme-control-radius,var(--radius-sm))',
  '--app-bg':'var(--page-bg)',
  '--wallpaper':'var(--page-bg)',
  '--wallpaper-opacity':'1',
  '--control-bg':'var(--field)',
  '--control-bg-hover':'var(--accent-soft)',
  '--control-bg-active':'var(--accent-soft)',
  '--control-border':'var(--line)',
  '--icon':'var(--ink)',
  '--icon-muted':'var(--muted)',
  '--icon-accent':'var(--accent)',
  '--icon-ok':'var(--ok)',
  '--icon-warning':'var(--warning)',
  '--icon-danger':'var(--danger)',
  '--button-primary-bg':isDefault?'var(--bg-surface)':'var(--accent)',
  '--button-primary-fg':isDefault?'var(--text-primary)':'var(--accent-contrast)',
  '--button-secondary-bg':isDefault?'var(--bg-surface)':'var(--field)',
  '--button-secondary-fg':'var(--ink)',
  '--button-secondary-border':'var(--line)',
  '--button-danger-bg':isDefault?'var(--bg-surface)':'var(--danger-soft)',
  '--button-danger-fg':isDefault?'var(--text-primary)':'var(--danger)',
  '--focus-ring':'var(--accent)',
  ...(p.theme==='night'?{'--scrim':'color-mix(in srgb,var(--bg-page) 56%,var(--transparent))'}:{}),
 }
 // 每套主题都给出完整语义色；新增 Liquid / Soft / Paper / Aurora / OLED 时只需替换这一层。
 const themes:Record<ThemeId,Record<string,string>>={
  // 花笺仍使用旧版默认主题 ID，已有偏好与自定义包不需要迁移。
  lavender:{
    '--qj-icon-blush':'#b77f6d','--qj-icon-straw':'#ad8540','--qj-icon-sage':'#758064',
    '--accent-contrast':'#ffffff','--page-bg':FLOWER_PAPER.ground,'--surface':FLOWER_PAPER.sheet,
    '--surface-elevated':FLOWER_PAPER.sheet,'--card':FLOWER_PAPER.sheet,'--field':FLOWER_PAPER.fold,
    '--line':FLOWER_PAPER.line,'--divider':FLOWER_PAPER.line,'--border-subtle':FLOWER_PAPER.line,
    '--muted':FLOWER_PAPER.muted,'--ink':FLOWER_PAPER.ink,'--text-primary':FLOWER_PAPER.ink,'--text-secondary':FLOWER_PAPER.muted,
    '--accent':FLOWER_PAPER.pen,'--primary':FLOWER_PAPER.pen,'--primary-soft':FLOWER_PAPER.shade,
    '--user-bubble':FLOWER_PAPER.shade,'--assistant-bubble':FLOWER_PAPER.sheet,'--bubble-user':FLOWER_PAPER.shade,'--bubble-assistant':FLOWER_PAPER.sheet,
  },
  paper:{'--accent-contrast':'#ffffff','--page-bg':'#ded6c9','--surface':'#f5f0e6','--surface-elevated':'#fffdf9','--card':'#eee8dc','--field':'#faf6ef','--line':'#ddd5c7','--divider':'#e6ded1','--border-subtle':'#e6ded1','--muted':'#81786d','--ink':'#403b35','--text-primary':'#403b35','--text-secondary':'#81786d','--accent':'#9b7b64','--primary':'#9b7b64','--primary-soft':'#ede3d5','--user-bubble':'#e7dfd1','--assistant-bubble':'#f6f1e7','--bubble-user':'#e7dfd1','--bubble-assistant':'#f6f1e7'},
  forest:{'--accent-contrast':'#ffffff','--page-bg':'#dbe5dd','--surface':'#f0f5ef','--surface-elevated':'#ffffff','--card':'#dce9df','--field':'#f9fcf9','--line':'#d3e2d6','--divider':'#e0ebe2','--border-subtle':'#e0ebe2','--muted':'#667a6a','--ink':'#334a3a','--text-primary':'#334a3a','--text-secondary':'#667a6a','--accent':'#4e7863','--primary':'#4e7863','--primary-soft':'#dcecdf','--user-bubble':'#d4e8d9','--assistant-bubble':'#f1f7f2','--bubble-user':'#d4e8d9','--bubble-assistant':'#f1f7f2'},
  night:{'--accent-contrast':'#1b1a25','--page-bg':'#171b27','--surface':'#222735','--surface-elevated':'#2b3142','--card':'#333a4e','--field':'#2c3344','--line':'#414a61','--divider':'#3a4358','--border-subtle':'#3a4358','--muted':'#b6b6c9','--ink':'#f0eef7','--text-primary':'#f0eef7','--text-secondary':'#b6b6c9','--accent':'#a8a3d9','--primary':'#a8a3d9','--primary-soft':'#343049','--user-bubble':'#444668','--assistant-bubble':'#2c3344','--bubble-user':'#444668','--bubble-assistant':'#2c3344'}
 }
 return {
  ...themes[p.theme], ...semantics,...moods, ...uiSemantics, ...TYPOGRAPHY_TOKENS, ...SHAPE_TOKENS,
  // Legacy saved font choices remain readable; only active theme packs override the system face.
  '--font-family':'system-ui,"Noto Sans SC",sans-serif',
  '--font-scale':String(p.scale/100),'--radius':p.radius+'px',
 }
}
