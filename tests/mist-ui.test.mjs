// 薄雾 Mist 第一版：设计变量、Typography、字体缩放与 UI 收尾的结构性回归测试。
// 不替代 390×844 视觉探针，但能防止「又把字号散落回页面 / 又全局禁止字体缩放」这类回退。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import ts from 'typescript'

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const themeTs = read('src/theme.ts')
const js = ts.transpileModule(themeTs, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const theme = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'))

const REQUIRED_TOKENS = [
  '--page-bg', '--surface', '--surface-elevated', '--primary', '--primary-soft',
  '--text-primary', '--text-secondary', '--divider', '--border-subtle', '--danger',
  '--bubble-assistant', '--bubble-user',
  '--radius-sm', '--radius-md', '--radius-lg', '--shadow-sm', '--shadow-md',
  '--space-1', '--space-2', '--space-3', '--space-4', '--space-5', '--space-6',
  '--type-display', '--type-title', '--type-body', '--type-body-line',
  '--type-item', '--type-button', '--type-caption', '--type-meta',
]

test('Typography tokens 按 Android sp 视觉比例分档，且随 App 字体设置缩放', () => {
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-body'], /16px/)
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-body-line'], /^1\.5$/, '行高用无单位倍数，跟随字号缩放')
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-title'], /16px/)
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-display'], /21px/)
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-item'], /14\.5px/)
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-button'], /14px/)
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-caption'], /12\.5px/)
  assert.match(theme.TYPOGRAPHY_TOKENS['--type-meta'], /11px/)
  for (const [key, value] of Object.entries(theme.TYPOGRAPHY_TOKENS)) {
    // 行高用无单位倍数，跟随字号（含原生 textZoom）一起走，不写死 px。
    if (key === '--type-body-line') continue
    assert.match(value, /var\(--font-scale,1\)/, key + ' 必须跟随字体缩放')
  }
})

test('默认花笺与其余主题都提供完整语义变量（未来换主题只替换 tokens）', () => {
  const mist = theme.themeStyle(theme.DEFAULT_THEME)
  for (const key of REQUIRED_TOKENS) assert.equal(typeof mist[key], 'string', '缺少 ' + key)
  assert.equal(mist['--ink'], '#34251d')
  assert.notEqual(mist['--ink'].toLowerCase(), '#000000', '文字不用纯黑')
  assert.equal(mist['--primary'], '#7d5940')
  assert.equal(mist['--accent-soft'], '#ebe2d6')
  assert.equal(mist['--page-bg'], '#f7f3ec')
  for (const t of theme.THEMES) {
    const s = theme.themeStyle({ ...theme.DEFAULT_THEME, theme: t.id })
    for (const key of REQUIRED_TOKENS) assert.equal(typeof s[key], 'string', t.id + ' 缺少 ' + key)
  }
})

test('App 内字体大小写进 --font-scale，形状/间距 tokens 与颜色解耦', () => {
  const big = theme.themeStyle({ ...theme.DEFAULT_THEME, scale: 125 })
  assert.equal(big['--font-scale'], '1.25')
  assert.equal(big['--radius'], '16px')
  assert.equal(theme.SHAPE_TOKENS['--radius-lg'], '20px')
  assert.equal(theme.SHAPE_TOKENS['--radius-sheet'], '24px')
  assert.match(theme.SHAPE_TOKENS['--shadow-sm'], /rgba/)
  assert.equal(theme.themeStyle({ ...theme.DEFAULT_THEME, font: 'sans' })['--font-family'],
    'system-ui,"Noto Sans SC",sans-serif')
})

test('聊天技术信息与正式输入栏保留功能', () => {
  const app = read('src/App.tsx')
  const layout = read('src/AppLayout.tsx') + read('src/ChatComposer.tsx') + read('src/ChatMessageList.tsx')
  assert.match(layout, /showInfo\s*&&\s*<div className="qj-message-info"/)
  assert.match(layout, /<TokenUsageDetails usage=\{bubbleUsage\}/)
  assert.match(layout, /className="qj-compose-input"/)
  assert.match(layout, /rows=\{1\}/)
  assert.match(layout, /props\.onDraftChange/)
  assert.match(layout, /props\.onStop/)
})

test('默认不再套像素黑白硬边皮肤，Mist 是开箱基础主题', () => {
  const app = read('src/App.tsx')
  assert.doesNotMatch(app, /beautifyPack|pixel\.css/)
  // 225：App 只在真 idle 且无交互时逐包预载内置包（夜白），不默认套任何皮肤
  assert.match(app, /waitForQuietIdle[\s\S]{0,300}BUILTIN_THEME_PACKS|BUILTIN_THEME_PACKS[\s\S]{0,300}waitForQuietIdle/)
  assert.match(read('src/ThemeSettings.tsx'), /loadThemePacks/ )
  const mist = read('src/mist.css')
  assert.match(mist, /\.shell \.fullscreen-chat \.compose-box \.send-button/, '发送按钮规则需压过旧的 4 类选择器')
})

test('聊天顶栏头像 + 助手名靠左上，不再三等分居中', () => {
  const css = read('src/mist.css')
  assert.match(css, /\.shell \.fullscreen-chat \.chat-header \{[\s\S]*?display:flex;align-items:center;justify-content:space-between/)
  assert.match(css, /\.shell \.fullscreen-chat \.chat-header-spacer \{ display:none; \}/)
  assert.match(css, /\.shell \.fullscreen-chat \.chat-header-title \{[\s\S]*?justify-content:flex-start/)
  assert.match(css, /\.shell \.fullscreen-chat \.chat-header-title>b \{ flex:0 1 auto;text-align:left; \}/)
  assert.match(css, /\.shell \.fullscreen-chat \.chat-header-actions \{ flex:0 0 auto/)
  assert.match(css, /\.shell \.fullscreen-chat \.chat-header-subline \{ text-align:left!important; \}/)
})

test('Android 不再全局禁止系统字体缩放，改为 WebView textZoom 承载', () => {
  const main = read('android/app/src/main/java/com/sulzhu/aihome/MainActivity.java')
  assert.doesNotMatch(main, /config\.fontScale\s*=\s*1\.0f/, '不应再把 fontScale 固定为 1')
  assert.doesNotMatch(main, /public Resources getResources\(\)/, '不应再覆盖 Activity Resources')
  assert.match(main, /setTextZoom\(zoom\)/)
  assert.match(main, /onConfigurationChanged\(Configuration/)
  assert.match(main, /scale > 1\.90f/, '极端放大有上限，但不是禁止缩放')
  const manifest = read('android/app/src/main/AndroidManifest.xml')
  assert.match(manifest, /configChanges="[^"]*fontScale/)
  const indexCss = read('src/index.css')
  assert.doesNotMatch(indexCss, /-webkit-text-size-adjust:100%\s*[;}]/, '不应残留禁用字体缩放的声明（注释里提到不算）')
  assert.match(indexCss, /-webkit-text-size-adjust:auto/)
  const mist = read('src/mist.css')
  assert.match(mist, /溢出|overflow-wrap:anywhere/)
  assert.match(mist, /min-height:36px/)
})

test('Mist 顶栏保留 Android 状态栏安全区与可点击热区', () => {
  const mist = read('src/mist.css')
  assert.match(mist, /\.shell \.chat-header \{[^}]*padding-top:max\(8px,calc\(var\(--app-safe-top\) \+ 6px\)\)!important/)
  assert.match(mist, /\.shell \.fullscreen-chat \.chat-header \{[\s\S]*?padding-top:max\(8px,calc\(var\(--app-safe-top\) \+ 6px\)\)!important/)
  assert.match(mist, /\.shell \.chat-header-actions button::after \{[^}]*inset:-5px/)
  const appCss = read('src/AppGlobal.css')
  assert.match(appCss, /--app-safe-top:max\(env\(safe-area-inset-top/)
})

test('供应商多 Key 新建与详情共用紧凑输入区', () => {
  const app = read('src/ProviderManagement.tsx')
  assert.match(app, /newMultiKey&&/)
  assert.match(app, /newMultiKey&&<div className="vendor-inline-keys">/)
  assert.match(app, /vendor-key-manager-row/)
  assert.match(app, /添加一把 Key/)
})

test('供应商列表与新增和密钥管理页面分离', () => {
  const app = read('src/ProviderManagement.tsx')
  assert.match(app, /onSection\('vendor:add'\)/)
  assert.match(app, /aria-label="添加供应商"/)
  assert.match(app, /vendor:sub:/)
  assert.match(app, /vendor:subadd:/)
  assert.match(app, /vendor-key-manager-row/)
})

test('订阅账号直接作为设置页内容渲染，不再从底部弹半屏面板', () => {
  const sub = read('src/SubscriptionAccounts.tsx')
  const css = read('src/App.css')
  assert.match(sub, /<section id="subscription-accounts" className="qj-subscriptions"/)
  assert.match(sub, /className="sub-channel-head"/)
  assert.doesNotMatch(sub, /account-login-layer|account-login-sheet/, '不应再有全屏遮罩 + 底部面板')
  assert.match(read('src/SubscriptionAccounts.css'), /\.qj-subscriptions\{/)
  assert.doesNotMatch(css, /#subscription-accounts\b/)
  assert.doesNotMatch(css, /account-login-layer|account-login-sheet/)
  // 渠道使用同一列表，不再保留额外分类筛选条。
  assert.doesNotMatch(sub, /account-tabs|account-tab\b/)
  assert.doesNotMatch(css, /account-tabs|account-tab\b/)
  // 订阅页里的历史折叠入口（按助手填旧 API Key / 重复的用量面板）已清理，只留账号登录。
  assert.doesNotMatch(read('src/App.tsx'), /settings-legacy-fold|按助手填默认 API Key/)
  assert.doesNotMatch(css, /settings-legacy-fold/)
})

test('主题美化底部有微信式字体大小拉条，跟随系统字号并可再放大', () => {
  const ts = read('src/ThemeSettings.tsx')
  const app = read('src/App.tsx')
  const main = read('android/app/src/main/java/com/sulzhu/aihome/MainActivity.java')
  assert.match(ts, /className="theme-fontctl"/)
  assert.match(ts, /<UiRange label="字体大小" min=\{80\} max=\{160\}/)
  assert.match(ts, /跟随系统/)
  assert.match(ts, /100% = 系统字号/)
  // 原生：系统字号 × App 倍数；Web：退回 CSS 变量，避免双重缩放。
  assert.match(app, /setAppTextZoom\(themePrefs\.scale\)/)
  assert.match(app, /nativeTextZoomAvailable\(\)\?\{'--font-scale':'1'\}/)
  assert.match(main, /setAppFontFactor/)
  assert.match(main, /scale = scale \* appFontFactor\(\)/)
})

test('世界书与 MCP 合并为聊天工具入口', () => {
  const layout = read('src/AppLayout.tsx') + read('src/ChatComposer.tsx')
  assert.match(layout, /<ChatQuickToolTile kind="tools" label="工具"/)
  assert.doesNotMatch(layout, /<ChatQuickToolTile kind="world"|<ChatQuickToolTile kind="mcp"/)
  assert.match(layout, /props\.renderBinding\?\.\(\)/)
  assert.match(layout, /setBindingPanel\('tools'\)/)
})

test('正式输入栏附件入口可选择图片文件与拍照', () => {
  const layout = read('src/AppLayout.tsx') + read('src/ChatComposer.tsx')
  assert.match(layout, /aria-label="聊天工具"/)
  assert.match(layout, /imagePicker\.current\?\.click\(\)/)
  assert.match(layout, /filePicker\.current\?\.click\(\)/)
  assert.match(layout, /cameraPicker\.current\?\.click\(\)/)
})

test('世界书 / MCP 页面保留完整的新增与编辑入口', () => {
  const app = read('src/App.tsx')
  // 两栏勾选清单之外，必须继续渲染资源库（世界书 / MCP 两个 tab），否则没地方添加。
  assert.match(app, /renderResource=\{\(kind,worldAssistant\)=> <ResourceLibrary key=\{kind\} only=\{kind\} worldAssistant=\{worldAssistant\}/)
  assert.match(app, /function ResourceLibrary/)
  assert.match(app, /tabs\?: Array<'model'\|'world'\|'mcp'>/)
  assert.match(app, /\.filter\(\(\[key\]\)=>allowedTabs\.includes\(key\)\)/)
})

test('世界书编辑器：去掉粘滞/冷却/延迟，数字可清空，绑定角色改下拉', () => {
  const wb = read('src/WorldbookEditor.tsx')
  assert.doesNotMatch(wb, /粘滞（消息数）|冷却（消息数）|延迟（消息数）/)
  assert.match(wb, /function NumberField/)
  assert.match(wb, /onBlur=\{\(\)=>\{if\(text\.trim\(\)===''\|\|text==='-'\)/)
  assert.match(wb, /通用（全部助手）/)
  assert.doesNotMatch(wb, /不绑定（到聊天里再选）|放哪组/)
  assert.match(wb, /<SoftSelect ariaLabel="绑定角色"/)
  // 设置页只保留资源库，不再渲染两列勾选
  const app = read('src/App.tsx')
  assert.match(app, /<ResourceLibrary key=\{kind\} only=\{kind\}/)
  assert.doesNotMatch(app, /section==='bind'&&<><WorldMcpMatrix mode="pool"/)
  // 世界书复用全局方形勾选框，旧胶囊不得给这个页面单独加宽。
  assert.doesNotMatch(read('src/WorldbookEditor.css'), /\.world-switch-row input/)
  const shared = read('src/uiTokens.css')
  assert.match(shared, /input\[type=checkbox\]:checked[^{}]*\{\s*border-color:var\(--qj-check-fg,var\(--text-primary\)\);background:var\(--qj-check-bg,var\(--bg-surface\)\)/)
  assert.match(shared, /input\[type=checkbox\]:checked::after\{[^}]*var\(--qj-check-fg,var\(--text-primary\)\)/)
  assert.match(wb, /className="world-switch-row qj-switch-row"[^]*?<input className="qj-switch" type="checkbox"/)
  // 筛选条整行去掉；给谁用必须选通用或具体助手。
  assert.doesNotMatch(wb, /library-filter-tabs/)
  assert.match(wb, /useState<'always'\|'keywords'\|null>\(null\)/)
  assert.match(wb, /if\(!canSave\)\s*return\b/)
  assert.doesNotMatch(wb, /高级注入设置/)
  // 扫描深度仅显示在卡片摘要里；正文只在编辑页显示。
  assert.doesNotMatch(wb, /扫描深度/)
  assert.match(wb, /className="worldbook-card-title"/)
  assert.match(wb, /worldbook-card-meta/)
  assert.doesNotMatch(wb, /worldbook-card-preview|worldbook-card-detail|已添加的条目/)
  // 世界书页简化：无自主管理标题/授权下拉/显示已归档/锁定按钮与锁定归档标识，默认可用
  assert.doesNotMatch(wb, /世界书自主管理|授权范围|AI 世界书权限|显示已归档|worldbook-ai-permission|showArchived|aiPermMode/)
  assert.doesNotMatch(wb, /已锁定|已归档|AI 自主管理|解锁「|锁定「/)
  assert.match(wb, /aria-label=\{'编辑「'\+e\.title\+'」'\}/)
  assert.match(wb, /aria-label=\{'复制「'\+e\.title\+'」'\}/)
  assert.match(wb, /aria-label=\{'删除「'\+e\.title\+'」'\}/)
  // 已归档条目默认正常显示（visible 不再按 archivedAt 过滤），重新启用清归档
  assert.doesNotMatch(wb, /showArchived\|\|!e\.archivedAt/)
  assert.match(wb, /archivedAt:event\.target\.checked\?undefined:x\.archivedAt/)
})

test('MCP 服务紧凑显示状态和开关，编辑保留服务绑定', () => {
  const app = read('src/App.tsx')
  assert.match(app, /className="mcp-card mcp-card-row"/)
  assert.match(app, /mcp-card-main/)
  assert.match(app, /mcp-card-status/)
  assert.match(app, /className="mcp-card-enable"><input type="checkbox"/)
  assert.match(app, /className="mcp-card-edit"/)
  assert.match(app, /startEditMcp\(service\)/)
  assert.match(app, /className="mcp-card-delete"/)
  assert.doesNotMatch(app, /mcp-card-toggle/)
  assert.doesNotMatch(app, /mcp-enable-row/)
  assert.match(app, /'编辑 MCP 服务' : '新增 MCP 服务'/)
  assert.match(app, /method: 'PUT'/)
  assert.doesNotMatch(app, /Bearer Token/)
  assert.doesNotMatch(app, /连接类型<SoftSelect/)
  // 后端补了 PUT，编辑不会换 id、不会丢聊天绑定
  const local = read('src/localBackend.mjs')
  const server = read('src/server.mjs')
  assert.match(local, /method === 'PUT' && !mcpMatch\[2\]/)
  assert.match(server, /req.method === 'PUT' && !mcpMatch\[2\]/)
  // 添加不再选归属助手；卡片按全局服务 ID 独立操作，显示工具数与连通状态，并有测试链接
  assert.doesNotMatch(app, /归属助手<SoftSelect value=\{mcpDraft\.owner\}/)
  assert.match(app, /mcp-card mcp-card-row" key=\{service\.id\}/)
  assert.match(app, /mcp-card-status/)
  assert.match(app, /'已连通'/)
  assert.match(app, /'测试链接'/)
  assert.match(app, /\/api\/mcp\/test/)
  assert.match(server, /url\.pathname === '\/api\/mcp\/test'/)
  assert.match(local, /p === '\/api\/mcp\/test'/)
})

test('世界书与 MCP 新增表单分离', () => {
  const wb = read('src/WorldbookEditor.tsx')
  const app = read('src/App.tsx')
  assert.match(wb, /worldbook-list-page/)
  assert.match(wb, /worldbook-form-page/)
  assert.match(wb, /aria-label="添加世界书"/)
  assert.match(app, /mcpFormOpen/)
  assert.match(app, /添加 MCP 服务/)
})

test('本地模式真连远程 MCP：原生 HTTP 桥 + JSON-RPC 客户端', () => {
  const local = read('src/localBackend.mjs')
  const java = read('android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java')
  assert.match(local, /function mcpHttp\(/)
  // abort 透传走 linkAbortSignals（老 WebView 无 AbortSignal.any）
  assert.match(local, /linkAbortSignals\(\[controller\.signal, signal\]\)/)
  assert.match(read('src/nativeSystem.mjs'), /fetchThroughBridge\('direct', url, options\)/)
  assert.match(local, /async function mcpTools\(/)
  assert.match(local, /client\.rpc\('tools\/list'/)
  assert.match(local, /client\.rpc\('tools\/call'/)
  assert.doesNotMatch(local, /本地模式暂不支持连接\/执行 MCP/)
  assert.match(java, /public void modelHttp\(String id, String policy, String method, String url, String headersJson, String body\)/)
  assert.match(java, /conn.setRequestProperty\(key, headers.getString\(key\)\)/)
  assert.match(local, /Accept: 'application\/json, text\/event-stream'/)
})

test('自主生活只剩工作流，助手自定与用户同卡', () => {
  const app = read('src/App.tsx')
  const layout = read('src/AppLayout.tsx')
  const sections = read('src/layout/sections.ts')
  assert.match(sections, /'生活日常':\['工作流','自主生活'\]/)
  assert.match(sections, /'全局主题','聊天展示',\n  '表情包','Token量',/)
  assert.doesNotMatch(sections, /\['自主与工具'/)
  assert.doesNotMatch(sections, /\['主动任务'|\['工具与扩展'/)
  assert.doesNotMatch(layout, /SettingsTools/)
  assert.doesNotMatch(sections, /\['应用锁',/)
  assert.match(read('src/AndroidSystemSettings.tsx'), /<summary><span className=\"qj-disclosure-label\">应用锁<\/span><QjChevron\/>/)
  assert.match(read('src/AndroidSystemSettings.tsx'), /<AppLockSettings\/>/)
  assert.match(layout, /aggregateSettingTabs\[section\]/)
  assert.match(app, /if\(section==='自主生活'\) return <div[^]*?<AutonomyAppLockSettings[^]*?<MoodPulseControls/)
  assert.match(sections, /'记忆记录','记忆维护',/)
  assert.match(app, /renderWorkflow=\{\(scope,defaultAssistant\)=><WorkflowPanel/) // 202 lazy 分包
  assert.doesNotMatch(app, /LegacyWorkflowPanel|renderLegacy=/)
  assert.doesNotMatch(app, /scheduled_task_(?:list|create|manage)|\/api\/tasks\/run/)
  assert.match(read('docs/USER_GUIDE.md'), /自主生活：工作流/)
  assert.match(read('docs/USER_GUIDE.md'), /点卡片进节点图/)
})

test('工具面板：世界书与 MCP 合并入口、分组总览、标题管理、MCP 公用分组', () => {
  const layout = read('src/AppLayout.tsx')
  assert.match(layout, /label="工具"/)
  assert.doesNotMatch(layout, /label="世界书" onClick|label="MCP" onClick/)
  const app = read('src/App.tsx')
  assert.match(layout, /打开世界书和 MCP 管理/)
  assert.match(layout, /qj-binding-gear/)
  assert.match(app, /wm-col-world/)
  assert.match(app, /wm-col-mcp/)
  assert.match(app, /wm-col-skill/)
  assert.match(app, /binding-light/)
  assert.doesNotMatch(app, /wm-manage-dot/)
  assert.doesNotMatch(app, /给谁用：|MCP 给谁用/)
  assert.match(app, /label:'公用'/)
  assert.match(app, /mcp-group-head/)
  assert.match(app, /连接 Notion|linkNotion/)
  assert.match(app, /连接 Gmail|linkGmail/)
  assert.match(app, />Latent 长期记忆</)
  assert.match(read('src/McpSettings.css'), /--mcp-action-size:36px/)
})
