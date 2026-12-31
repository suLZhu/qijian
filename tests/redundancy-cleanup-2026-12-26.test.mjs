import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,existsSync} from 'node:fs'
import {createSubscriptionUsage,mergeSubscriptionUsage,finalizeSubscriptionUsage} from '../src/subscriptionUsage.mjs'
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8')
test('两端 Token 回执共用同一归并：分段 usage 不丢缓存值、不串另一轮',()=>{
  const a=createSubscriptionUsage(),b=createSubscriptionUsage()
  mergeSubscriptionUsage(a,{prompt_tokens:100,cached_tokens:24})
  mergeSubscriptionUsage(a,{completion_tokens:7})
  const finA=finalizeSubscriptionUsage(a)
  assert.deepEqual([finA.prompt_tokens,finA.completion_tokens,finA.total_tokens,finA.prompt_tokens_details.cached_tokens],[100,7,107,24])
  mergeSubscriptionUsage(a,{cache_read_input_tokens:32,cache_creation_input_tokens:8,total_tokens:111})
  const finA2=finalizeSubscriptionUsage(a)
  assert.deepEqual([finA2.total_tokens,finA2.prompt_tokens_details.cached_tokens,finA2.cache_creation_input_tokens],[111,32,8])
  // 没拿到 usage 不发零帧冒充 0（修40）
  assert.equal(finalizeSubscriptionUsage(b),null)
  for(const p of ['src/subscriptionChatResponse.mjs','src/server/subscriptionChat.mjs']){
    assert.match(read(p),/setUsage\(value\) \{ mergeSubscriptionUsage\(usage,value\) \}/)
  }
})
test('旧导航和资源池 UI 退役，存量快照字段仍保留',()=>{
  const app=read('src/App.tsx')
  assert.doesNotMatch(app,/setActiveTool|activeToolRef|toolReturnToSettings|tab==='model'|togglePool\(/)
  assert.match(app,/setChatPool\(normalizePool\(data\.chatPool \?\? null\)\)/)
  assert.match(app,/renderBinding=\{\(\)=><WorldMcpMatrix/)
  assert.match(app,/const visibleMcp=mcp\.connections\.filter\(c=>serverMcpIds\.includes\(c\.id\)\)/)
})
test('独占快捷面板，旧云端 SSE 不再接线',()=>{
  const layout=read('src/AppLayout.tsx'),composer=read('src/ChatComposer.tsx'),dashboard=read('src/ToolDashboard.tsx'),runs=read('src/agentRuns.ts')
  assert.match(layout,/\[chatPanel,setChatPanel\]=useState/)
  assert.doesNotMatch(layout,/setToolsOpen|setEmojiOpen|setTokensOpen|setBindingPanel|setSearchOpen/)
  assert.match(layout,/notebookHost\.current\?\.querySelector\('\.qj-notebook textarea'\)/)
  assert.equal((composer.match(/aria-label="搜历史"/g)||[]).length,1)
  assert.doesNotMatch(composer,/kind="search"/)
  assert.doesNotMatch(runs,/new EventSource|\/api\/agent\/events/)
  assert.match(dashboard,/localRuns&&<details className="tool-dash-runs"/)
  assert.equal((dashboard.match(/subscribeAgentEvents\(event/g)||[]).length,1)
})
test('退役 CSS 文件和重复 MCP 图标声明不再保留',()=>{
  for(const p of ['src/mist.css','src/uiSystem.css','src/brandAssets.ts'])assert.equal(existsSync(new URL('../'+p,import.meta.url)),false)
  const css=read('src/McpSettings.css')
  assert.equal((css.match(/\.qj-preview \.mcp-card-row :is\(\.mcp-card-edit,\.mcp-card-delete\) \.ui-icon-image\{/g)||[]).length,1)
})
