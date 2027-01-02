import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(path, 'utf8')

test('211 Base/Skin 分离：皮肤冻结开关与素胚变量', () => {
  const plain = read('src/plainBase.ts')
  assert.match(plain, /export const ENABLE_THEME_SKINS = true/)
  for (const hex of ['#FFFFFF', '#1F1F1F', '#595959', '#8C8C8C', '#D4D4D0', '#EAEAE6', '#B8B8B2'])
    assert.ok(plain.includes(hex), 'plainBase 缺少素胚色 ' + hex)
  const skin = read('src/skin-plain.css')
  for (const token of ['--skin-canvas-bg:#FFFFFF', '--skin-bg-page:#FFFFFF', '--skin-bg-surface:transparent',
    '--skin-bg-control:transparent', '--skin-bg-overlay:#FFFFFF', '--skin-text-primary:#1F1F1F',
    '--skin-accent:#1F1F1F', '--skin-switch-off-bg:transparent', '--skin-switch-off-border:#B8B8B2',
    '--skin-switch-on-bg:#1F1F1F', '--skin-slider-track:#D4D4D0',
    '--skin-line-color:#D4D4D0', '--skin-line-active:#1F1F1F', '--skin-line-divider:#EAEAE6',
    '--skin-line-width:1px', '--skin-corner-gap:10px', '--skin-border-image:none'])
    assert.ok(skin.includes(token), 'skin-plain 缺少插槽 ' + token)
  const app = read('src/App.tsx')
  assert.match(app, /ENABLE_THEME_SKINS\?activePack:null/)
  assert.match(app, /applyPackVars\(null,\{\.\.\.plainBaseStyle\(themePrefs\.scale\)/)
  assert.match(app, /classList\.toggle\('plain-base', !ENABLE_THEME_SKINS\)/)
  // 主题选择只记录不注入，导入逻辑保留
  const themeSettings = read('src/ThemeSettings.tsx')
  assert.match(themeSettings, /if\(ENABLE_THEME_SKINS\)applyPackVars\(pack\)/)
  assert.match(themeSettings, /当前为素胚调试模式，皮肤层已暂存/)
})

test('211 骨架语义类收口与材质插槽', () => {
  const css = read('src/base-layout.css')
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'base-layout 不得写死 hex')
  for (const cls of ['.qj-card', '.qj-broken-box', '.qj-input', '.qj-select', '.qj-textarea',
    '.qj-btn-primary', '.qj-btn-secondary', '.qj-btn-ghost', '.qj-switch', '.qj-stepper',
    '.qj-chip', '.qj-tab-bar', '.qj-sheet', '.qj-modal', '.qj-popover', '.qj-switch-row'])
    assert.ok(css.includes(cls), '缺少语义类 ' + cls)
  assert.match(css, /border-image-source:var\(--skin-border-image\)/)
  assert.match(css, /--bc-gap:var\(--skin-corner-gap,10px\)/)
  assert.match(css, /background:var\(--skin-switch-off-bg\)/)
  assert.match(css, /background:var\(--skin-switch-on-bg\)/)
})

test('211 已知 bug：双关闭键/把手/时区/工作流表单/备份全部', () => {
  const composer = read('src/ChatComposer.tsx')
  assert.match(composer, /aria-expanded=\{props\.toolsOpen\}/)
  assert.doesNotMatch(composer, /quickPanelOpen/)
  const layout = read('src/AppLayout.tsx')
  assert.match(layout, /openChatPanel\(toolsOpen\?null:'tools'\)/)
  assert.match(layout, /shadePosition\.y<62/)
  assert.match(read('src/HomeShade.css'), /--qj-rail-default-y:calc\(82% - 24px\)/)
  const css = read('src/base-layout.css')
  assert.match(css, /\.chat-display-selects>\.chat-display-zone\{grid-column:1\/-1\}/)
  assert.match(css, /\.workflow-days\{display:grid;grid-template-columns:repeat\(7,1fr\)/)
  assert.match(css, /\.workflow-editor \.workflow-field>:is\(input,\.soft-select\)\{\s*inline-size:100%/)
  const panel = read('src/WorkflowPanel.tsx')
  assert.match(panel, /\{!form&&<button type="button" className="qj-btn-primary workflow-create"/)
  assert.match(panel, /workflow-day-chip/)
  assert.match(read('src/BackupCenter.css'), /\.backup-table-all\{color:var\(--skin-accent\)/)
  assert.doesNotMatch(read('src/BackupCenter.tsx'), /自动备份开着/)
  assert.match(read('src/WorldbookEditor.tsx'), /className="world-switch-row"><b>启用条目<\/b><input type="checkbox"/)
})

test('212 全白通透+紧致瘦身+装饰槽+单箭头', () => {
  const skin = read('src/skin-plain.css')
  for (const token of ['--skin-canvas-bg:#FFFFFF','--skin-bg-overlay:#FFFFFF','--skin-switch-thumb-on:#FFFFFF','--skin-switch-thumb-off:#B8B8B2'])
    assert.ok(skin.includes(token), 'skin 缺少 ' + token)
  const css = read('src/base-layout.css')
  for (const token of ['--ui-control-height:32px','--ui-switch-w:40px','--ui-switch-h:22px','.qj-deco-header','.qj-deco-bottom','.qj-deco-edge-left','.qj-deco-edge-right','::-webkit-slider-runnable-track','details[open]>summary>.qj-chevron'])
    assert.ok(css.includes(token), 'base 缺少 ' + token)
  const layout = read('src/AppLayout.tsx')
  for (const cls of ['qj-deco-header','qj-deco-bottom','qj-deco-edge-left','qj-deco-edge-right'])
    assert.ok(layout.includes(cls), '外壳缺少装饰槽 ' + cls)
  assert.match(read('src/icons.tsx'), /export function QjChevron/)
})

test('213 四层间距+箭头恢复+细线外框', () => {
  const css = read('src/base-layout.css')
  for (const token of ['--ui-header-height:44px','--ui-tab-primary-height:35px','--ui-tab-secondary-height:31px','--ui-group-title-top:17px','--ui-group-title-bottom:6px','--ui-switch-row-height:35px','--ui-field-height:30px','--ui-row-height:37px','details>summary>.qj-chevron','max-block-size:34vh'])
    assert.ok(css.includes(token), 'base 缺少 ' + token)
  assert.doesNotMatch(css, /\.qj-window-stamp\{display:none/)
  assert.doesNotMatch(read('src/UiControls.tsx'), /uiSystem\.css/)
  assert.match(read('android/app/build.gradle'), /versionCode [1-9]\d+/)
  assert.match(read('android/app/build.gradle'), /versionName "\d+\.\d+-test"/)
})

test('214 源码级手术:图标走IconImage/无order/无逐段气泡框', () => {
  const icons = read('src/icons.tsx')
  const chevron = icons.slice(icons.indexOf('export function QjChevron'), icons.indexOf('export const IconClose'))
  assert.doesNotMatch(chevron, /<svg/)
  assert.match(chevron, /IconChevronDown size=\{15\}/)
  assert.match(chevron, /IconPlus size=\{size\}/)
  const css = read('src/base-layout.css')
  assert.doesNotMatch(css, /details>summary>\.qj-(chevron|disclosure-label)\{[^}]*order:/)
  assert.doesNotMatch(css, /\.qj-message-content>p/)
  assert.doesNotMatch(read('src/ChatQuickPanels.css'), /data-current-assistant\]>h4\{display:none\}/)
})

test('215 设置15格十字细线+子页单行顶栏+应用锁去重', () => {
  const sections = read('src/layout/sections.ts')
  const grid = sections.slice(sections.indexOf('settingsGridItems'), sections.indexOf('] as const'))
  assert.deepEqual([...grid.matchAll(/'([^']+)'/g)].map(m => m[1]),
    ['全局主题','聊天展示','表情包','Token量','模型管理','世界书','MCP','SKILL','记忆','生活日常','权限','备份','诊断','工具看板','说明'])
  assert.match(sections, /'模型管理':\['供应商','生图','语音','听觉'\]/)
  assert.match(sections, /'生活日常':\['工作流','自主生活'\]/)
  const layout = read('src/AppLayout.tsx')
  assert.match(layout, /qj-settings-grid/)
  assert.doesNotMatch(layout, /qj-row-group|workflow-assistant-strip/)
  const css = read('src/base-layout.css')
  assert.match(css, /\.qj-settings-cell\{[^}]*border-block-end:1px solid var\(--skin-line-divider\)/)
  assert.match(css, /\.qj-settings-cell:nth-child\(odd\)\{[^}]*border-inline-end:1px solid/)
  assert.match(css, /\.qj-settings-cell:last-child\{[^}]*border-block-end:none/)
  assert.match(css, /\.qj-topbar\.qj-settings-aggregate\{border-block-end:none\}/)
  // 应用锁：勾选只在权限页，自主生活只剩轻量开关
  assert.match(read('src/AndroidSystemSettings.tsx'), /<AutonomyAppLockSelection/)
  const autonomy = read('src/AutonomyAppLockSettings.tsx')
  const light = autonomy.slice(autonomy.indexOf('export function AutonomyAppLockSettings'), autonomy.indexOf('export function AutonomyAppLockSelection'))
  assert.doesNotMatch(light, /可授权应用|搜索可选应用|同意并开启|停用规则/)
  assert.match(light, /ui-switch/)
  assert.match(autonomy.slice(autonomy.indexOf('export function AutonomyAppLockSelection')), /可授权应用/)
})

test('215 追加：表单收紧+MCP文案+顶栏瘦身+小人小卡', () => {
  assert.doesNotMatch(read('src/App.tsx'), />连接 (Notion|Gmail|Latent)|>连接抖音/)
  assert.match(read('src/SettingsForm.css'), /\.settings-form\{display:flex;flex-direction:column;gap:6px;/)
  assert.match(read('src/MediaSpeechSettings.css'), /--settings-row-height:36px/)
  assert.match(read('src/MediaSpeechSettings.css'), /\.hearing-actions-row\{display:flex/)
  const top = read('src/AppTopBar.tsx')
  assert.doesNotMatch(top, /情绪看板|onOpenMood.*button|aria-label="自主生活"/)
  assert.match(top, /aria-label="打开小手机"/)
  assert.match(top, /aria-label="切换助手"/)
  const badge = read('src/AssistantEmotionBadge.tsx')
  assert.match(badge, /等一缕新心情/)
  assert.match(badge, /qj-mood-card/)
  assert.doesNotMatch(badge, /梦境|巡检|起心动念|未完线头|labelVisible/)
  assert.match(read('src/HomeShade.tsx'), /aria-label="工作流"/)
})

// 231 CI重触发：单测CI偶发失败，本地Node22/24+UTC+干净检出均1588全过
