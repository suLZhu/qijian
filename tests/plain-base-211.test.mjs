import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(path, 'utf8')

test('211 Base/Skin 分离：皮肤冻结开关与素胚变量', () => {
  const plain = read('src/plainBase.ts')
  assert.match(plain, /export const ENABLE_THEME_SKINS = false/)
  for (const hex of ['#F7F7F5', '#FFFFFF', '#EFEFED', '#1F1F1F', '#595959', '#2C2C2C', '#2F7D4A', '#C24136', '#D9D9D5', '#D4D4CF', '#C8C8C2', '#E5E5E0'])
    assert.ok(plain.includes(hex), 'plainBase 缺少素胚色 ' + hex)
  const skin = read('src/skin-plain.css')
  for (const token of ['--skin-bg-page:#F7F7F5', '--skin-bg-surface:#FFFFFF', '--skin-text-primary:#1F1F1F',
    '--skin-accent:#2C2C2C', '--skin-success:#2F7D4A', '--skin-danger:#C24136',
    '--skin-switch-off-bg:#D9D9D5', '--skin-switch-on-bg:#2C2C2C', '--skin-slider-track:#D4D4CF',
    '--skin-line-color:#C8C8C2', '--skin-line-active:#2C2C2C', '--skin-line-divider:#E5E5E0',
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
  assert.match(layout, /setToolsOpen\(!toolsOpen\)/)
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
  assert.match(read('src/WorldbookEditor.tsx'), /world-switch-row qj-switch-row[\s\S]*?className="qj-switch"/)
})
