import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('182 页签：供应商在前，生图/语音/听觉各自成页，没有模型功能', () => {
  const sections = read('src/layout/sections.ts')
  assert.match(sections, /'供应商与订阅':\['供应商','生图','语音','听觉'\]/)
  assert.doesNotMatch(sections, /模型功能/)
  const layout = read('src/AppLayout.tsx')
  assert.doesNotMatch(layout, /tab==='模型功能'/)
  assert.match(layout, /setSubsection\('听觉'\)/)
  assert.match(sections, /maintenanceSettingsSection = '工具箱'/)
  assert.match(sections, /\[maintenanceSettingsSection\]:\['权限','备份','诊断','工具','说明'\]/)
  assert.doesNotMatch(sections, /安卓原生设置/)
  assert.match(layout, /tab==='权限'\) return props\.renderSystem/)
})

test('183 供应商一整页行高 8mm 且文字垂直居中；聊天拉条数值居中下方', () => {
  const css = read('src/App.css')
  assert.match(css, /供应商页一整页行高 8mm/)
  assert.match(css, /vendor-kelivo-list-head.*vendor-main-links.*vendor-kelivo-provider-row.*\{min-height:8mm;height:8mm;padding-block:0!important;box-sizing:border-box;align-items:center/)
  assert.doesNotMatch(css, /min-height:1cm/)
  assert.match(css, /\.chat-display-settings \.chat-display-font output\{text-align:center\}/)
  assert.doesNotMatch(css, /chat-display-font\{grid-template-areas/)
})

test('183 聊天展示按顾惟行目逐字：名称顺序类型', () => {
  const display = read('src/ChatDisplay.tsx')
  const grid = display.slice(display.indexOf('chat-display-grid'), display.indexOf('显示思考过程更多'))
  const order = ['助手头像','用户头像','流式输出',"slot('timeCheck')","slot('zone')","slot('value')",
    "slot('gapCheck')","slot('city')","slot('placeCheck')",'label="工具"','聊天工具','最大轮数','显示思考过程','聊天历史']
  let at = -1
  for (const label of order) { const i = grid.indexOf(label); assert.ok(i > at, label); at = i }
  assert.doesNotMatch(grid, /流式显示回复|label="工具调用"|显示思考耗时|自动翻译英文思考/)
  assert.match(display, /显示思考过程更多[\s\S]*显示思考耗时[\s\S]*自动翻译英文思考/)
  const injection = read('src/SettingsInjection.tsx')
  for (const label of ['注入时间','聊天间隔时长','地点','时区','城市','同时注入地址'])
    assert.ok(injection.includes(label), label)
  assert.doesNotMatch(injection, /注入当前时间|注入距上次聊天的时长|开启地点注入|天气城市/)
  assert.match(injection, /preview\.date\+' '\+preview\.time\+' \('\+preview\.utcOffset\+'\)'/)
})

test('182 备份页按预览重排：状态卡→大按钮→自动备份卡→表格→收行', () => {
  const center = read('src/BackupCenter.tsx')
  const order = ['数据已保护', '备份一份', '恢复备份', '自动备份', '分类备份表',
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
  assert.match(app, /dreamTraceContext\(allowedDreams\)/)
  assert.doesNotMatch(app, /runLocalDream/)
})

test('187 联网搜索不限制：常驻挂载、无确认、带来源', () => {
  const app = read('src/App.tsx')
  assert.doesNotMatch(app, /explicitWebSearch/)
  assert.match(app, /联网搜索，不限制：想查什么随时自己搜/)
  assert.doesNotMatch(app, /仅搜索用户要求的公开信息|仅当用户在群聊明确要求查资料/)
  assert.match(app, /if\(name!=='web_search'\)\{\s+let approved=false/)
  const local = read('src/localBackend.mjs')
  assert.match(local, /html\.duckduckgo\.com/)
})
