import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('215 聚合页签：模型管理供应商在前，生图/语音/听觉各自成页，没有模型功能', () => {
  const sections = read('src/layout/sections.ts')
  assert.match(sections, /'模型管理':\['供应商','生图','语音','听觉'\]/)
  assert.doesNotMatch(sections, /模型功能/)
  const layout = read('src/AppLayout.tsx')
  assert.doesNotMatch(layout, /tab==='模型功能'/)
  assert.match(layout, /setSubsection\('听觉'\)/)
  assert.match(sections, /'生活日常','权限',\n  '备份','诊断',\n  '工具看板','说明',/)
  assert.doesNotMatch(sections, /安卓原生设置/)
  assert.match(layout, /name==='权限'\) return <div[^>]*>\{props\.renderSystem\?\.\(settingsPerson\)\}/)
})

test('220 供应商行高走变量删 8mm 写死且文字垂直居中；聊天拉条数值居中下方', () => {
  const css = ['AppGlobal','ChatComposerLegacy','AppSettingsLegacy','ChatSidebarLegacy','AppLegacyLayers'].map(name=>read('src/'+name+'.css')).join('')
  assert.match(css, /供应商页行高走 --ui-row-height 变量（220 删 8mm 写死/)
  assert.match(css, /vendor-kelivo-list-head.*vendor-kelivo-provider-row.*\{min-height:var\(--ui-row-height\);padding-block:0!important;box-sizing:border-box;align-items:center/)
  assert.doesNotMatch(css, /(?:min-)?height:8mm/)
  assert.match(read('src/ProviderManagement.css'), /\.vendor-kelivo-provider-list \.vendor-kelivo-provider-row\{min-height:var\(--ui-row-height,44px\)\}/)
  assert.doesNotMatch(css, /min-height:1cm/)
  assert.match(read('src/uiTokens.css'), /\.qj-range\{display:grid;grid-template-columns:max-content minmax\(0,1fr\) max-content/)
  assert.doesNotMatch(css, /chat-display-font\{grid-template-areas/)
})

test('189 聊天展示打钩在一起下拉在一起：定位/工具挂载/时区行/预览大框', () => {
  const display = read('src/ChatDisplay.tsx')
  const checks = display.slice(display.indexOf('chat-display-checks'), display.indexOf('chat-display-divider'))
  const checkOrder = ['助手头像','用户头像','流式输出',"slot('timeCheck')","slot('gapCheck')","slot('placeCheck')",'label="工具"','显示思考过程']
  let at = -1
  for (const label of checkOrder) { const i = checks.indexOf(label); assert.ok(i > at, label); at = i }
  assert.doesNotMatch(checks, /SoftSelect|最大轮数|聊天历史|工具挂载/)
  const selects = display.slice(display.indexOf('chat-display-selects'), display.indexOf('chat-display-stepper-row'))
  const selectOrder = ["slot('city')",'工具挂载','最大轮数','聊天历史']
  at = -1
  for (const label of selectOrder) { const i = selects.indexOf(label); assert.ok(i > at, label); at = i }
  assert.doesNotMatch(selects, /type="checkbox"|label="工具"/)
  assert.ok(selects.indexOf("slot('zone')") > selects.indexOf('聊天历史'), '时区通栏在下拉网格末行')
  assert.doesNotMatch(display, /聊天工具|文字显示/)
  assert.doesNotMatch(display, /显示思考过程更多/)
  assert.ok(checks.indexOf('显示思考耗时') > checks.indexOf('显示思考过程') && checks.indexOf('自动翻译英文思考') > checks.indexOf('显示思考耗时'), '思考耗时/自动翻译并入打钩组')
  const injection = read('src/SettingsInjection.tsx')
  for (const label of ['注入时间','聊天间隔时长','定位','时区','城市','当前位置'])
    assert.ok(injection.includes(label), label)
  assert.match(injection, /aria-label="定位"[\s\S]*void locate\(\)/)
  assert.doesNotMatch(injection, /aria-label="地点"|注入当前时间|注入距上次聊天的时长|天气城市/)
  assert.match(injection, /preview\.date\+' '\+preview\.time\+' \('\+preview\.utcOffset\+'\)'/)
  const css = ['AppGlobal','ChatComposerLegacy','AppSettingsLegacy','ChatSidebarLegacy','AppLegacyLayers'].map(name=>read('src/'+name+'.css')).join('')
  assert.match(css, /\.chat-display-checks,\.chat-display-selects\{display:grid;grid-template-columns:repeat\(2/)
  assert.match(css, /\.chat-display-settings \.chat-display-preview\{[^}]*min-height:150px/)
  // 底部无信息注入段/地点详情/Token总计卡，注入自动保存
  assert.doesNotMatch(display, /usageCard|信息注入<\/h3>/)
  assert.doesNotMatch(injection, /地点详情|读取当前位置<\/button>|settings-injection-save|同时注入地址/)
  assert.match(injection, /saveChatInjection\(assistantId/)
  const layout = read('src/AppLayout.tsx')
  assert.doesNotMatch(layout, /TokenUsageTotalCard|usageCard/)
})

test('182 备份页按预览重排：状态卡→大按钮→自动备份卡→表格→收行', () => {
  const center = read('src/BackupCenter.tsx')
  const order = ['最近已验证完整', '备份一份', '<b>恢复</b>', '自动备份', '分类备份表',
    '旧快照与本机备份', '分项备份', '从 Operit 导入']
  let at = -1
  for (const text of order) {
    const next = center.indexOf(text, at + 1)
    assert.ok(next > at, text + ' 顺序不对')
    at = next
  }
  assert.match(center, /backup-status/)
  assert.match(center, /backup-big-main/)
  assert.match(center, /restoreBundle\(entry, c\.id\)/)
  assert.match(center, /restoreBundle\(entry, ''\)/)
  assert.doesNotMatch(center, /每周全量压缩一份；每日只存有变化的分类（聊天 \/ 记忆 \/ 设置主题 \/ 世界书工具，没变化不存）。每日留 7 天/)
  const layout = read('src/AppLayout.tsx')
  assert.match(layout, /label="云同步" sub=/)
})

test('182 夜梦：无模板短句，失败排队，同模型人格接线', () => {
  const dream = read('src/nightDream.mjs')
  assert.doesNotMatch(dream, /浅碟|纸船在窗边|薄册/)
  assert.match(dream, /不会用模板冒充/)
  const app = read('src/App.tsx')
  assert.match(app, /runNightDream/)
  assert.match(app, /夜梦回响 · 做梦/)
  assert.match(app, /takeDreamTrace\(allowedDreams/)
  assert.doesNotMatch(app, /runLocalDream/)
})

test('187 联网搜索不限制：常驻挂载、无确认、带来源', () => {
  const app = read('src/App.tsx')
  assert.doesNotMatch(app, /explicitWebSearch/)
  assert.match(app, /联网搜索，不限制：想查什么随时自己搜/)
  assert.doesNotMatch(app, /仅搜索用户要求的公开信息|仅当用户在群聊明确要求查资料/)
  assert.match(app, /await authorizeChatTool\(\{person:target,tool:mcp\?\.routes\.get\(name\)\?\.name\?\?name,serviceId:mcp\?\.routes\.get\(name\)\?\.id,requiredTools:bridgeSchema\?TOOL_BRIDGE_NAMES:undefined,signal:timed/) // 带服务键 deny 真拦
  assert.doesNotMatch(app, /群聊工具确认/)
  const local = read('src/localBackend.mjs')
  assert.match(local, /runWebSearch\(query, directModelFetch\)/)
  const search = read('src/webSearch.mjs')
  assert.match(search, /bing\.com\/search/)
  assert.match(search, /html\.duckduckgo\.com/)
})

test('210 工具面板：已挂载总览分组、断角行全名状态点快捷开关、标题管理单关闭', () => {
  const app = read('src/App.tsx')
  assert.match(app, /binding-tag ui-broken-box/)
  assert.match(app, /wm-group-title">世界书</)
  assert.match(app, /wm-group-title">MCP 服务</)
  assert.match(app, /wm-group-title">自主技能 \(Skill\)</)
  assert.match(app, /visibleMcp=mcp\.connections\.filter\(c=>serverMcpIds\.includes\(c\.id\)\)/)
  assert.doesNotMatch(app, /wm-manage-dot/)
  const layout2 = read('src/AppLayout.tsx')
  assert.match(layout2, /qj-binding-title">工具<\/strong>/)
  assert.match(layout2, /qj-binding-gear[\s\S]*?<IconGear size=\{18\}\/><\/button>/)
  const css = read('src/base-layout.css')
  assert.match(css, /world-mcp-matrix\.is-tools-panel\{[^}]*grid-template-columns:minmax\(0,1fr\)/)
  assert.match(css, /\.binding-tag \.binding-label\{[^}]*overflow-wrap:anywhere/)
})

test('189 MCP页三组折叠公用，编辑下拉无给谁用，工具面板含公用', () => {
  const app = read('src/App.tsx')
  assert.match(app, /mcpGroups=\[\.\.\.people\.map/)
  assert.match(app, /\{key:'all',label:'公用'/)
  assert.match(app, /mcp-group-head" aria-expanded/)
  assert.doesNotMatch(app, /给谁用：|通用（全部助手）/)
  assert.match(app, /ariaLabel="MCP 分组"[\s\S]*?\{value:'all',label:'公用'\}/)
  assert.match(app, /visibleMcp=mcp\.connections\.filter\(c=>serverMcpIds\.includes\(c\.id\)\)/)
})

test('220 Notion/Gmail/抖音像普通MCP：行内无下拉，编辑里只选给谁用，不默认公用', () => {
  const app = read('src/App.tsx')
  assert.doesNotMatch(app, /Notion 已连接|Gmail 已连接/)
  assert.doesNotMatch(app, /mcpDefaultPublic/)
  assert.doesNotMatch(app, /mcp-card-owner/)
  // 行上统一编辑入口；内置三家进 owner-only 编辑（服务名只读 + 给谁用 + 重新授权）
  assert.match(app, /className="mcp-card-edit" aria-label=\{'编辑 '\+service\.name\}/)
  assert.match(app, /service\.provider==='notion'\|\|service\.provider==='gmail'\|\|service\.provider==='douyin'[\s\S]*?setMcpOwnerEdit/)
  assert.match(app, /mcpOwnerEdit\.name\} readOnly/)
  assert.match(app, /mcp-owner-field"><span>给谁用<\/span><SoftSelect ariaLabel="MCP 分组" value=\{mcpOwnerEdit\.owner\}[\s\S]*?\{value:'all',label:'公用'\}/)
  // 未绑定/多人不静默改公用：原样保留 owner，未绑定显式可选
  assert.match(app, /setMcpOwnerEdit\(\{id:service\.id,name:service\.name,provider:service\.provider,owner\}\)/)
  assert.match(app, /\{value:'none',label:'未绑定'\}/)
  assert.match(app, /if\(!target\.owner\)return/)
  assert.match(app, /status==='unbound'\?'未绑定'/, '未绑定如实标，不冒充未挂载')
})
