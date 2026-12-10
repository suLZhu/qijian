import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeThemePack, parseThemePack, packCssVars, loadThemePacks, saveThemePacks, upsertThemePack, removeThemePack, getActivePackId, setActivePack } from '../src/themePack.mjs'

function mem() {
  const map = new Map()
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) }
}

const valid = {
  format: 'qijian-theme-pack',
  name: '海盐',
  author: 'tester',
  tokens: { accent: '#5b8fb9', surface: '#f4f8fb', ink: '#33414d' },
  bubble: { style: 'soft', radius: 18 },
  background: { color: '#eaf4fb' },
  icons: { world: '📚' },
}

test('解析合法美化包并生成 id', () => {
  const pack = normalizeThemePack(valid)
  assert.equal(pack.name, '海盐')
  assert.equal(pack.tokens.accent, '#5b8fb9')
  assert.equal(pack.bubble.style, 'soft')
  assert.ok(pack.id.startsWith('pack-'))
})

test('颜色不合法 / 缺名字会报错', () => {
  assert.throws(() => normalizeThemePack({ ...valid, tokens: { accent: 'not-a-color' } }))
  assert.throws(() => normalizeThemePack({ tokens: { accent: '#fff' } }))
})

test('parseThemePack 拒绝坏 JSON 和非栖间包', () => {
  assert.throws(() => parseThemePack('{bad'))
  assert.throws(() => parseThemePack(JSON.stringify({ format: 'other', name: 'x', tokens: { accent: '#fff' } })))
})

test('packCssVars 输出变量（含背景与气泡）', () => {
  const pack = normalizeThemePack({ ...valid, bubble: { style: 'soft', me: '#fff0f0', ai: '#f0fff0' }, background: { color: '#eaf4fb' } })
  const vars = packCssVars(pack)
  assert.equal(vars['--accent'], '#5b8fb9')
  assert.equal(vars['--pack-chat-bg'], '#eaf4fb')
  assert.equal(vars['--bubble-me-bg'], '#fff0f0')
})

test('多包存储可增删、active 记录独立', () => {
  const storage = mem()
  saveThemePacks([], storage)
  upsertThemePack(normalizeThemePack(valid), storage)
  const second = normalizeThemePack({ ...valid, name: '夜色', tokens: { accent: '#333344' } })
  upsertThemePack(second, storage)
  assert.equal(loadThemePacks(storage).length, 2)
  setActivePack(second.id, storage)
  assert.equal(getActivePackId(storage), second.id)
  removeThemePack(second.id, storage)
  assert.equal(loadThemePacks(storage).length, 1)
  assert.equal(getActivePackId(storage), '')
})

test('美化包支持字体与图标，未知项被丢弃', () => {
  const pack = normalizeThemePack({ ...valid, font: { family: 'Georgia', src: 'javascript:alert(1)' }, icons: { chat: '💬', world: '📚', hack: 'X' } })
  assert.equal(pack.font.family, 'Georgia')
  assert.equal(pack.font.src, undefined)
  assert.equal(pack.icons.chat, '💬')
  assert.equal(pack.icons.hack, undefined)
})

test('CSS 变量包含字体族', () => {
  const pack = normalizeThemePack({ ...valid, font: { family: 'Georgia' } })
  assert.equal(packCssVars(pack)['--pack-font-family'], 'Georgia')
})

test('图标支持 data:image，并限制在 400KB 内', () => {
  const png = 'data:image/png;base64,' + 'A'.repeat(40)
  const pack = normalizeThemePack({ ...valid, icons: { chat: png } })
  assert.equal(pack.icons.chat, png)
  const huge = 'data:image/png;base64,' + 'A'.repeat(400001)
  assert.equal(normalizeThemePack({ ...valid, icons: { chat: huge } }).icons, undefined)
})


test('主题包支持全部图标名称并忽略未知图标', () => {
  const pack = normalizeThemePack({ ...valid, icons: { home: 'data:image/png;base64,AAAA', 'chevron-right': 'data:image/png;base64,BBBB', unknown: 'X' } })
  assert.equal(pack.icons.home, 'data:image/png;base64,AAAA')
  assert.equal(pack.icons['chevron-right'], 'data:image/png;base64,BBBB')
  assert.equal(pack.icons.unknown, undefined)
})


test('主题包可设置控件圆角与交互时长并限制范围', () => {
  const p = normalizeThemePack({ ...valid, controls: { radius: 18, motionMs: 220 } })
  assert.equal(packCssVars(p)['--theme-control-radius'], '18px')
  assert.equal(packCssVars(p)['--interaction-duration'], '220ms')
  const clamped = normalizeThemePack({ ...valid, controls: { radius: -2, motionMs: 900 } })
  assert.equal(packCssVars(clamped)['--theme-control-radius'], '0px')
  assert.equal(packCssVars(clamped)['--interaction-duration'], '600ms')
})

test('新主题变量独立覆盖，旧 line 仍兼容',()=>{
 const vars=packCssVars(normalizeThemePack({name:'tokens',tokens:{line:'#111','--border-color':'#222','--divider-color':'#333','--radius-control':'8px'}}))
 assert.equal(vars['--border-color'],'#222')
 assert.equal(vars['--divider-color'],'#333')
 assert.equal(vars['--divider'],'#333')
 assert.equal(vars['--theme-control-radius'],'8px')
 const old=packCssVars(normalizeThemePack({name:'old',tokens:{line:'#abc'}}))
 assert.equal(old['--border-color'],'#abc')
 assert.equal(old['--divider-color'],'#abc')
 assert.deepEqual(packCssVars(null),{})
})

test('全部十五项变量解析、应用、清除与助手局部覆盖',()=>{
 const tokens={'bg-page':'#123','bg-surface':'#234','bg-subtle':'#345','bg-image-page':'none','border-color':'#456','border-width':'2px','border-style':'dashed','divider-color':'#567','text-primary':'#678','text-secondary':'#789','accent-color':'#89a','accent-text':'#9ab','radius-card':'3px','radius-control':'4px','shadow-card':'0 2px 3px #123'}
 const vars=packCssVars(normalizeThemePack({name:'all',tokens}))
 for(const [key,value] of Object.entries(tokens))assert.equal(vars['--'+key],value,key)
 const assistant=packCssVars(normalizeThemePack({name:'assistant',tokens:{'accent-color':'#abc'}}))
 assert.equal({...vars,...assistant}['--accent-color'],'#abc')
 assert.equal({...vars,...assistant}['--divider-color'],'#567')
 assert.equal(vars['--accent-color'],'#89a')
 assert.deepEqual({...vars,...packCssVars(null)},vars)
})
test('拒绝主题变量自引用与互相引用',()=>{
 assert.throws(()=>normalizeThemePack({name:'cycle',tokens:{'accent-color':'var(--accent-color)'}}),/循环/)
 assert.throws(()=>normalizeThemePack({name:'cycle',tokens:{'accent-color':'var(--text-primary)','text-primary':'var(--accent-color)'}}),/循环/)
})

test('主题密度只接受有界尺寸，不允许把控件挤出屏幕',()=>{
  const pack=normalizeThemePack({name:'紧凑主题',tokens:{'ui-row-height':'46px','--space-2':'9px','radius-sheet':'12px'}})
  const vars=packCssVars(pack)
  assert.equal(vars['--ui-row-height'],'46px')
  assert.equal(vars['--space-2'],'9px')
  assert.equal(vars['--radius-sheet'],'12px')
  assert.equal(vars['--bg-surface'],undefined)
  for(const [key,value] of [['ui-control-height','2px'],['space-2','400px'],['ui-content-gutter','90%']]){
    assert.throws(()=>normalizeThemePack({name:'尺寸不安全',tokens:{[key]:value}}),/主题变量格式不对/)
  }
})

test('助手局部色值会在同一作用域重绑控件别名，显式按钮颜色优先',()=>{
  const vars=packCssVars(normalizeThemePack({name:'局部主题',tokens:{
    'bg-subtle':'#253040','border-color':'#556278','accent-color':'#eaa545',buttonPrimary:'#192819',
  }}))
  assert.equal(vars['--control-bg'],'var(--bg-subtle)')
  assert.equal(vars['--control-border'],'var(--border-color)')
  assert.equal(vars['--button-secondary-bg'],'var(--bg-subtle)')
  assert.equal(vars['--button-primary-bg'],'#192819')
  assert.equal(vars['--text-primary'],undefined)
})

test('组件变量从旧版短名和显式名统一映射到实际 CSS 名称',()=>{
  const p=normalizeThemePack({name:'便签',tokens:{
    'pill-radius':'3px','--qj-panel-bg':'#fffdf3','--action-bg':'transparent',
    'action-fg':'var(--panel-bg)','range-track-size':'12px','row-divider-inset':'12px',
  }})
  const vars=packCssVars(p)
  assert.equal(vars['--qj-pill-radius'],'3px')
  assert.equal(vars['--qj-panel-bg'],'#fffdf3')
  assert.equal(vars['--qj-action-bg'],'transparent')
  assert.equal(vars['--qj-action-fg'],'var(--qj-panel-bg)')
  assert.equal(vars['--qj-range-track-size'],'12px')
  assert.equal(vars['--qj-row-divider-inset'],'12px')
  assert.throws(()=>normalizeThemePack({name:'循环',tokens:{'action-fg':'var(--pill-fg)','pill-fg':'var(--qj-action-fg)'}}),/循环/)
  assert.throws(()=>normalizeThemePack({name:'太小',tokens:{'action-height':'2px'}}),/主题变量格式不对/)
})


test('发送色值走组件层，主题边框色与分隔线单独覆盖',()=>{
  const vars=packCssVars(normalizeThemePack({name:'发送',tokens:{
    'send-bg':'#184851','--qj-send-fg':'#fff','border-color':'#db6334','divider-color':'#682ec0',
  }}))
  assert.equal(vars['--qj-send-bg'],'#184851')
  assert.equal(vars['--qj-send-fg'],'#fff')
  assert.equal(vars['--control-border'],'var(--border-color)')
  assert.equal(vars['--divider'],'#682ec0')
  const borderOnly=packCssVars(normalizeThemePack({name:'仅外框',tokens:{'border-color':'#db6334'}}))
  assert.equal(borderOnly['--divider-color'],undefined)
  assert.equal(packCssVars({tokens:{line:'#db6334','--border-color':'#db6334'}})['--divider-color'],undefined)
})

test('paper relief and utility glyph metrics are validated and themeable',()=>{
  const tile='url("https://example.test/relief.webp")'
  const vars=packCssVars(normalizeThemePack({name:'Relief',tokens:{'relief-image':tile,'relief-opacity':'0.4','relief-native':'1','utility-icon-size':'17px'}}))
  assert.equal(vars['--relief-image'],tile)
  assert.equal(vars['--relief-image-content'],'""')
  assert.equal(vars['--relief-opacity'],'0.4')
  assert.equal(vars['--relief-native'],'1')
  assert.equal(vars['--utility-icon-size'],'17px')
  const fallback=packCssVars(normalizeThemePack({name:'No relief',tokens:{'relief-image':'none'}}))
  assert.equal(fallback['--relief-image'],'none')
  assert.equal(fallback['--relief-image-content'],'none')
  assert.equal(packCssVars(normalizeThemePack({name:'未指定压纹',tokens:{accent:'#123'}}))['--relief-image-content'],undefined)
  for(const [name,value] of Object.entries({'relief-opacity':'3','relief-native':'yes','utility-icon-size':'600px'})){
    assert.throws(()=>normalizeThemePack({name:'Invalid',tokens:{accent:'#123',[name]:value}}),new RegExp(name))
  }
})

test('插画、邮票和缝线可以按主题导入并在切回时清除派生控制', async () => {
  const art='url(data:image/webp;base64,AAAA)'
  const pack=normalizeThemePack({name:'蜡笔',tokens:{
    'home-record-image':art,'home-flowers-image':art,'home-quick-art':art,
    'home-stamp-art-cats':art,'home-window-stitch':'dashed','bubble-stitch':'dashed','bubble-stitch-ai':'#345',
  },font:{src:'data:font/woff;base64,AAAA'}})
  const vars=packCssVars(pack)
  assert.equal(vars['--home-record-image'],art)
  assert.equal(vars['--home-record-art-blend'],'normal')
  assert.equal(vars['--home-stamp-original-cats'],'0')
  assert.equal(vars['--bubble-stitch'],'dashed')
  assert.match(vars['--font-family'],/var\(--theme-font-family\)/)
  assert.match(vars['--theme-font-family'],/system-ui/)
  const {PACK_VAR_NAMES}=await import('../src/themePack.mjs')
  for(const key of ['--home-record-art-blend','--home-stamp-original-cats','--bubble-stitch','--dream-journal-title-font'])
    assert(PACK_VAR_NAMES.includes(key),key+' 切回主题时未清理')
  assert.throws(()=>normalizeThemePack({name:'无效',tokens:{'home-record-image':'url(javascript:alert(1))'}}),/格式不对/)
})

test('分页面纸底与输入框样式作为可回退的主题变量',()=>{
  const art='url(data:image/webp;base64,AAAA)'
  const pack=normalizeThemePack({name:'每页一画',tokens:{
    'paper-home':art,'paper-chat':'none','paper-settings-middle':art,'paper-dialog':art,
    'chat-composer-bg':'#f9efdb','chat-composer-seam':'dashed','home-pocket-seam':'none',
  }})
  assert.equal(packCssVars(pack)['--paper-home'],art)
  assert.equal(packCssVars(pack)['--paper-chat'],'none')
  assert.equal(packCssVars(pack)['--chat-composer-seam'],'dashed')
  assert.equal(packCssVars(pack)['--chat-composer-bg'],'#f9efdb')
  assert.equal(packCssVars(pack)['--home-pocket-seam'],'none')
  assert.throws(()=>normalizeThemePack({name:'非法地址',tokens:{'paper-chat':'url(javascript:alert(1))'}}),/格式不对/)
})

test('scrapbook layout, corner stitches and dedicated settings artwork are opt-in theme tokens',async()=>{
  const {normalizeThemePack,packCssVars,SETTINGS_THEME_PAPER_SLOTS,SETTINGS_THEME_TAB_PAPER_SLOTS}=await import('../src/themePack.mjs')
  const p=normalizeThemePack({name:'Wax',tokens:{
    '--home-layout':'scrapbook','--bubble-stitch-layout':'corners',
    '--paper-models':'url(https://example.com/models.webp)','--paper-skill':'none',
  }})
  const vars=packCssVars(p)
  assert.equal(vars['--home-layout'],'scrapbook')
  assert.equal(vars['--bubble-stitch-layout'],'corners')
  assert.equal(vars['--paper-'+SETTINGS_THEME_PAPER_SLOTS['供应商与订阅']],'url(https://example.com/models.webp)')
  assert.equal(vars['--paper-'+SETTINGS_THEME_TAB_PAPER_SLOTS.SKILL],'none')
  assert.equal(packCssVars(normalizeThemePack({name:'Old',tokens:{accent:'#223344'}}))['--home-layout'],undefined)
  assert.throws(()=>normalizeThemePack({name:'Invalid',tokens:{'--home-layout':'unexpected'}}))
})
