import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const read = path => readFileSync(path, 'utf8')

test('210 全站 UI tokens：尺寸红线与主题变量映射，无写死 hex', () => {
  const css = read('src/base-layout.css')
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'base-layout.css 不得写死 hex 色值')
  for (const token of [
    '--ui-page-gutter:16px', '--ui-card-pad:14px 16px', '--ui-card-pad-compact:10px 12px',
    '--ui-section-gap:15px', '--ui-row-gap:7px', '--ui-title-gap:5px', '--ui-tab-gap:10px',
    '--ui-control-height:32px', '--ui-row-height:37px', '--ui-switch-w:40px', '--ui-switch-h:22px',
    '--ui-check-size:18px', '--ui-icon-size:18px', '--ui-icon-inline:16px',
  ]) assert.ok(css.includes(token), '缺少 token ' + token)
  assert.match(css, /--ui-border-line:var\(--skin-line-color\)/)
  assert.match(css, /--ui-accent-color:var\(--skin-accent\)/)
  assert.match(css, /\.ui-broken-box::before/)
  assert.match(css, /--bc-gap:10px/)
  assert.match(css, /input\[type=checkbox\]\.ui-switch/)
  assert.match(css, /border-radius:4px!important/)
  assert.match(read('src/App.tsx'), /import '\.\/base-layout\.css'/)
  assert.match(read('src/App.tsx'), /import '\.\/skin-plain\.css'/)
  assert.doesNotMatch(read('src/App.tsx'), /import '\.\/uiSystem\.css'/)
})

test('210 表单/筛选胶囊退役：999px 仅剩装饰例外', () => {
  const allowed = [
    'chat-scroll-indicator', 'msg-tool-badge', 'life-workflow-switch',
    '--radius-pill:999px', 'ui-switch',
  ]
  for (const name of readdirSync('src')) {
    if (!name.endsWith('.css')) continue
    for (const line of read('src/' + name).split('\n')) {
      if (!line.includes('999px')) continue
      assert.ok(name === 'base-layout.css' || name === 'uiSystem.css' || allowed.some(key => line.includes(key)), name + ' 残留胶囊: ' + line.slice(0, 140))
    }
  }
})

test('210 工作流卡：频次微标、真实节点链、成功率与下次、无数据显示 —', () => {
  const panel = read('src/WorkflowPanel.tsx')
  assert.match(panel, /life-workflow-freq/)
  assert.match(panel, /life-workflow-chain/)
  assert.match(panel, /成功率 \{rate===null\?'—':rate\+'%'\}/)
  assert.match(panel, /workflow-create/)
  assert.match(panel, /新建工作流/)
  assert.doesNotMatch(panel, /workflow-fab/)
  const css = read('src/WorkflowPanel.css')
  assert.match(css, /\.life-workflow-switch\{[^}]*inline-size:40px;block-size:22px/)
})

test('211 小猪把手默认 bottom:18% 且不覆盖保存位置', () => {
  const layout = read('src/AppLayout.tsx')
  assert.match(layout, /shadeAvoidsTopRight/)
  assert.match(layout, /--qj-rail-y':'calc\(82% - 24px\)'/)
  assert.match(layout, /shadeAvoidsTabs/)
})

test('210 聊天展示步进器与双列开关，MCP 未拉取文案', () => {
  const display = read('src/ChatDisplay.tsx')
  assert.match(display, /UiStepper ariaLabel="聊天字号"/)
  assert.match(display, /UiStepper ariaLabel="头像大小"/)
  const css = read('src/base-layout.css')
  assert.match(css, /\.chat-display-checks\{[^}]*grid-template-columns:1fr 1fr/)
  assert.match(css, /\.chat-display-selects\{[^}]*grid-template-columns:1fr 1fr;gap:var\(--ui-row-gap\)/)
  const app = read('src/App.tsx')
  assert.match(app, /'未拉取'/)
  assert.doesNotMatch(app, /mcp\.loading\?'读取中'/)
})

test('210 续修：工作流卡头开关固定右上、长标题省略不换行', () => {
  const css = read('src/base-layout.css')
  assert.match(css, /\.life-workflow-card>header\{flex-wrap:nowrap/)
  assert.match(css, /\.life-workflow-title\{flex:1 1 auto;min-inline-size:0\}/)
  assert.match(css, /\.life-workflow-title b\{white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/)
  assert.doesNotMatch(css, /life-workflow-card>header\{flex-wrap:wrap\}/)
  assert.doesNotMatch(css, /min-inline-size:150px/)
})

test('210 续修：聊天展示 slot 撑满列宽、城市微标在标题行', () => {
  const css = read('src/base-layout.css')
  assert.match(css, /\.chat-display-slot>\.chat-display-option\{flex:1 1 auto;inline-size:100%\}/)
  assert.match(css, /\.chat-display-select>small\{grid-column:2;grid-row:1/)
  assert.match(css, /\.chat-display-select>:is\(\.soft-select,input\)\{grid-column:1\/-1;grid-row:2/)
  const injection = read('src/SettingsInjection.tsx')
  assert.match(injection, /<span>城市<\/span><small>\{weatherStatus\}<\/small>\s*<input/)
})

test('210 续修：确认弹窗取消断角/确认实心、导入美化包断角次按钮', () => {
  const css = read('src/base-layout.css')
  assert.match(css, /\.qj-dialog-actions>\.qj-dialog-primary\{[^}]*background:var\(--skin-accent\)|\.qj-dialog-actions>\.qj-dialog-primary\{[^}]*background:var\(--ui-accent-color\)/)
  assert.match(css, /\.qj-dialog-actions>\.qj-dialog-primary\.danger\{[^}]*background:var\(--ui-danger-color\)/)
  assert.doesNotMatch(css, /qj-pill:not\(\.theme-pack-import\)/)
  assert.match(read('src/ThemeSettings.tsx'), /theme-pack-import qj-btn-secondary qj-broken-box/)
})

test('210 续修：节点图断角无写死绿、状态点语义绿', () => {
  const wf = read('src/WorkflowPanel.css')
  assert.doesNotMatch(wf, /#8fbf8a|#4c7a45/)
  assert.match(wf, /\.workflow-node\.is-trigger::before\{--bc-color:var\(--ui-ok-color\)\}/)
  assert.match(wf, /\.workflow-alarm-actions>button\{flex:1;block-size:var\(--ui-control-height,32px\)/)
  const panel = read('src/WorkflowPanel.tsx')
  assert.match(panel, /workflow-node ui-broken-box/)
  assert.match(panel, /className="ui-btn-danger" onClick=\{onDelete\}/)
  const css = read('src/base-layout.css')
  assert.match(css, /--ui-ok-color:var\(--skin-success\)/)
  assert.match(css, /\.binding-light\.is-ok\{background:var\(--ui-ok-color\)\}/)
})
