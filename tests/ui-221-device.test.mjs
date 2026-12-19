import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

const read=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8')

// 221 真机 UI 组：顶栏融合 / 小猪把手 / 夜梦 / 供应商头栏 / MCP 线条紧凑。
test('chat topbar phone/switch buttons carry no background block',()=>{
  const base=read('base-layout.css')
  assert.match(base,/\.qj-chat-quick-bar\{background:transparent!important;background-image:none!important/)
  assert.doesNotMatch(base,/\.qj-chat-quick-bar\{background:var\(--skin-bg-overlay\)/)
  assert.match(base,/\.qj-chat-quick-btn::before\{content:none!important/)
})

test('pig-claw shade close handle is the pig, not the generic flower square',()=>{
  const shade=read('HomeShade.tsx')
  assert.match(shade,/qj-shade-close"[^>]*>\{sceneTheme==='pig-claw'\?<span className="qj-shade-pig-trigger"/)
  assert.doesNotMatch(readFileSync(new URL('../theme-packs/pig/theme.css',import.meta.url),'utf8'),/\.qj-shade-flower/)
  // 把手图标 12px 规则豁免小猪美术
  assert.match(read('base-layout.css'),/:not\(\.qj-shade-pig-trigger svg\)\{inline-size:12px!important/)
})

test('dream switch button is bare in the topbar and ** renders bold',()=>{
  const top=read('AppTopBar.css')
  assert.match(top,/\.qj-topbar button\.qj-settings-switch-assistant\{[^}]*background:transparent;[^}]*border:0;/)
  const dream=read('DreamJournal.tsx')
  assert.match(dream,/function DreamText/)
  assert.match(dream,/<strong key=\{index\}>\{part\.slice\(2,-2\)\}<\/strong>/)
  assert.match(dream,/<DreamText text=\{note\.monologue/)
})

test('provider list head follows layout row height with compact actions',()=>{
  const css=read('ProviderManagement.css')
  assert.match(css,/\.vendor-kelivo-list-head\{\s*min-block-size:var\(--ui-row-height\);margin:0!important;padding:0!important/)
  assert.match(css,/\.vendor-kelivo-head-actions\{\s*--qj-utility-target:var\(--ui-control-height\);[^}]*gap:2px!important/)
})

test('mcp rows use worldbook broken-corner lines, compact tail, one-line status',()=>{
  const css=read('McpSettings.css')
  assert.match(css,/\.mcp-tool-picker \.mcp-card-row\{\s*--mcp-action-size:28px;--qj-utility-target:28px;/)
  assert.match(css,/grid-template-columns:24px minmax\(0,1fr\) 40px 28px 28px;/)
  assert.match(css,/\.mcp-card-row\{[^}]*background-image:linear-gradient\(to right,var\(--bc-color\)/)
  assert.match(css,/\.mcp-card-main small\{[^}]*white-space:nowrap;overflow:hidden;text-overflow:ellipsis\}/)
})
