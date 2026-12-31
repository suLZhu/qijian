import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,readdirSync} from 'node:fs'
import {loadChatInjection,configuredTimeZone,saveChatInjection} from '../src/chatInjectionPrefs.mjs'
import {startLocalAgentRun,registerLocalAgentExecutor} from '../src/localAgentRuns.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'

const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8')
const storeOf=init=>{const m=new Map(Object.entries(init));return{
  getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),_m:m}}

test('全局时区影子退役：旧键迁移读，助手自己的优先，存量键不删',()=>{
  const store=storeOf({'ai-home.timeZone':JSON.stringify('America/New_York')})
  assert.equal(loadChatInjection('a',undefined,store).timeZone,'America/New_York','没存过注入的助手沿用旧全局值')
  saveChatInjection('a',{...loadChatInjection('a',undefined,store),timeZone:'Asia/Tokyo'},store)
  assert.equal(configuredTimeZone('a',store),'Asia/Tokyo','存过以助手自己的为准')
  assert.equal(configuredTimeZone('b',store),'America/New_York','另一位没存过仍沿用旧值')
  assert.equal(store.getItem('ai-home.timeZone'),JSON.stringify('America/New_York'),'旧键保留不删')
  const empty=storeOf({})
  assert.equal(loadChatInjection('a',undefined,empty).timeZone,'Asia/Shanghai','全无配置回默认')
})

test('听觉主动回合无生产者：hearing 来源被拒，门与键读取已删',()=>{
  const off=registerLocalAgentExecutor(async()=>({answer:'ok'}),()=>false)
  try{
    assert.throws(()=>startLocalAgentRun({person:'a',prompt:'x',source:'hearing',internal:true}),/不支持此运行来源/)
  }finally{off?.()}
  const app=read('src/App.tsx')
  assert.ok(!app.includes('ai-home.hearing.enabled.'),'无入口的听觉门已删')
  assert.ok(!app.includes("run.source==='hearing'"),'听觉回合分支已删')
})

test('孤儿删整套零引用：contextLimits/projects 状态/view theme/每助手外观图标槽',()=>{
  const app=read('src/App.tsx'),layout=read('src/AppLayout.tsx')
  assert.ok(!app.includes('contextLimits')&&!app.includes('readContextLimits'),'contextLimits 只读压上限已删')
  assert.match(app,/planCompaction\(visibleHistory, CONTEXT_LIMITS\)/,'压缩上限走常量单源')
  assert.ok(!/setProjects|ProjectRecord|ai-home\.projects/.test(app),'projects 状态链已删（本机数据键不动、云端走未知字段保留）')
  assert.ok(!/view==='theme'|view!=='theme'|'theme' \|/.test(layout+app),'view=theme 无入口已删')
  const srcFiles=readdirSync(new URL('../src',import.meta.url)).filter(f=>/\.(tsx|ts)$/.test(f))
  for(const f of srcFiles){
    const s=read('src/'+f)
    assert.ok(!/assistantAppearanceStyle|assistantIcons|AssistantIconsContext|assistantStitchLayout/.test(s),f+' 每助手外观/图标槽零引用')
  }
})

test('说明书：旧速查与 Latent 整节删、诊断口径统一、在哪找索引在',()=>{
  const guide=read('docs/USER_GUIDE.md')
  for(const gone of ['6.31-test 验收速查','6.30-test 验收速查','5.84-test 验收速查','Latent 长期记忆（双助手','问题诊断'])
    assert.ok(!guide.includes(gone),gone+' 已删/已统一')
  assert.match(guide,/## 在哪找/)
  for(const item of ['身份卡','应用锁','deny','应用更新','聚合线路'])
    assert.ok(guide.split('## 在哪找')[1].split('## ')[0].includes(item),'在哪找含 '+item)
})

test('诊断格：夜梦面板只留记忆格、旧分组名删、占用估算跳备份',()=>{
  const diag=read('src/RequestDiagnostics.tsx')
  assert.ok(!diag.includes('DreamPanel'),'诊断格不再重复夜梦面板')
  assert.ok(read('src/MemoryPanel.tsx').includes('DreamPanel'),'记忆格保留夜梦面板')
  assert.ok(!diag.includes('记忆整理与潜规则')&&!diag.includes('记忆潜规则'),'旧分组名已删')
  assert.match(diag,/本机占用/)
  assert.match(diag,/qijian:open-settings-section.*备份/)
  assert.match(read('src/AppLayout.tsx'),/qijian:open-settings-section/,'跳格信号有监听')
})

test('双字号改名、混排明示、过期文案改真、自备折叠一般不用',()=>{
  assert.match(read('src/ThemeSettings.tsx'),/label="全 app 字号"/)
  assert.match(read('src/ChatDisplay.tsx'),/聊天字号<small> · 只管聊天正文，全 app 字号/)
  assert.match(read('src/ChatDisplay.tsx'),/本页大半是全局设置（两位共用）/)
  assert.match(read('src/AndroidSystemSettings.tsx'),/本页大半是全局设置（两位共用）/)
  assert.match(read('src/AndroidSystemSettings.tsx'),/开启后助手读写直接生效，不逐次请求确认/)
  assert.match(read('src/AutonomyAppLockSettings.tsx'),/互动式锁定玩法（两位共用；.*\{lockerName\}可锁定，\{unlockerName\}仅解锁/)
  const app=read('src/App.tsx')
  assert.match(app,/每日聊天文字\+记忆、每周完整一份/)
  assert.ok(!app.includes('每日增量/每周全量'),'更新页旧备份口径已删')
  assert.match(app,/高级更新配置（自备清单，一般不用）/)
  assert.match(app,/只管上面自备清单，官方更新不受此开关影响/)
  assert.ok(!app.includes('上限可调：本机 ai-home.mcpToolTimeoutMs'),'MCP 超时报错不再教改不了的键')
  assert.match(read('android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java'),/更新前不自动备份/)
})

test('中转账本日期框自绘、capabilities 沙盒 confirm 语义、内联失败进诊断',()=>{
  const relay=read('src/RelayBalanceWidget.tsx')
  assert.ok(!relay.includes('type="date"'),'原生日期框已删')
  assert.match(relay,/<DateSelect label="开始日期"/)
  assert.match(relay,/<DateSelect label="结束日期"/)
  const caps=JSON.stringify(buildCapabilities({toolNames:[],scene:'private'}))
  assert.match(caps,/window\.confirm\(\) 永远返回 false/)
  assert.match(caps,/await qijian\.confirm/)
  const hook=read('src/useFailureNotice.ts')
  assert.match(hook,/recordUserNotice\(value,'短暂提示 · '\+source\)/)
  // 失败专用 setter 接钩子的组件数（主题导入类不在内，属禁区）
  const hooked=['AssistantVoiceSettings','DreamPanel','MemoryPanel','BackupCenter','PhotoAlbum','PhoneDesktop','SafeModePage','ToolDashboard']
  for(const f of hooked)assert.match(read('src/'+f+'.tsx'),/useFailureNotice\(/,f+' 失败提示进诊断')
  assert.ok(!read('src/ThemeSettings.tsx').includes('useFailureNotice'),'主题导入类未碰')
})
