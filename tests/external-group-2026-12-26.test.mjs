// 对外能力 C 路模拟测试：群聊失败原因 / deny 真拦 / submitted 真值 / 参数长文。
// 群聊执行在 App.tsx 闭包里，这里用同源纯函数 + 源码接线断言验契约，
// 不冒充真机/真账号验证。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {createChatToolMountPlan,TOOL_LOOKUP} from '../src/chatToolMountPlan.mjs'
import {authorizeChatTool,deniedToolNames,isToolDenied,qualifiedToolKey} from '../src/chatToolPolicy.mjs'
import {loadChatMcpMount,formatChatMcpMount,clearChatMcpCatalogCache} from '../src/chatMcpMount.mjs'
import {collectBackupLocal,dropLatentRows} from '../src/backups.mjs'

const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
const tool=name=>({type:'function',function:{name,description:name,parameters:{type:'object',properties:{}}}})
const reply=rows=>async()=>new Response(JSON.stringify({policies:rows}),{headers:{'Content-Type':'application/json'}})

test('群聊 submitted 真值：只报本轮真提交的，未提交不冒充',()=>{
  const caps=buildCapabilities({scene:'group',toolNames:['web_search','web_read','chat_send_voice','qijian_capabilities'],
    submittedNames:['web_search','qijian_capabilities'],lookupAvailable:true})
  const web=caps.categories.find(c=>c.id==='web')
  assert.equal(web.tools.find(t=>t.name==='web_search').submitted,true)
  assert.equal(web.tools.find(t=>t.name==='web_read').submitted,false)
  assert.equal(web.tools.find(t=>t.name==='web_read').available,true)
  const voice=caps.categories.find(c=>c.id==='voice-image')
  assert.equal(voice.tools.find(t=>t.name==='chat_send_voice').available,true)
  assert.equal(voice.tools.find(t=>t.name==='chat_send_voice').submitted,false)
  // 群聊源码：submitted 取 plan 本轮 schemas，不再传全部工具
  assert.match(app,/submittedNames,mcpRoutes:mcp\?\.routes,mcpServices/) // submitted 取 execute 本轮真提交名单（circleTools 传入），不传全部工具
})

test('deny 真拦：裸名、带服务键、lookup 禁止、自主挂载过滤接线',async()=>{
  const denied=deniedToolNames([{tool:'web_search',mode:'deny'},{tool:qualifiedToolKey('svc1','send_message'),mode:'deny'},{tool:'x',mode:'ask'}])
  assert.equal(isToolDenied(denied,'web_search'),true)
  assert.equal(isToolDenied(denied,'send_message',{id:'svc1',name:'send_message'}),true)
  assert.equal(isToolDenied(denied,'send_message',{id:'svc2',name:'send_message'}),false,'同名不同服务不误伤')
  await assert.rejects(authorizeChatTool({person:'a',tool:'send_message',serviceId:'svc1',
    fetchPolicy:reply([{tool:qualifiedToolKey('svc1','send_message'),mode:'deny'}])}),/禁止/)
  await authorizeChatTool({person:'a',tool:'send_message',serviceId:'svc2',
    fetchPolicy:reply([{tool:qualifiedToolKey('svc1','send_message'),mode:'deny'}])})
  // ask 存量按自动放行，不再弹窗
  await authorizeChatTool({person:'a',tool:'send_message',fetchPolicy:reply([{tool:'send_message',mode:'ask'}])})
  // deny lookup：plan 不再提交查找工具
  const plan=createChatToolMountPlan([tool('qijian_capabilities'),tool('web_search'),tool('memory_search')],
    {text:'查一下',deniedNames:new Set([TOOL_LOOKUP])})
  assert.ok(!plan.schemas(true).some(t=>t.function.name===TOOL_LOOKUP))
  assert.match(plan.lookup('联网').message,/禁止/)
  // 自主回合预检接线（不再排除 agent）
  assert.match(app,/const preflightToolPolicy=chatPrefs\.toolsEnabled&&!privateTurn&&options\.agent\?\.allowTools!==false&&!options\.onAnswer/)
  assert.doesNotMatch(app,/preflightToolPolicy=chatPrefs\.toolsEnabled&&!privateTurn&&!options\.agent/)
})

test('群聊失败真报原因：HTTP 错误体与 isError 都抛真原因不记成功',()=>{
  assert.match(app,/if\(!response\.ok\)throw Error\(data\?\.error\|\|data\?\.message/)
  assert.match(app,/result\?\.isError===true/)
  assert.doesNotMatch(app,/throw Error\('工具请求失败'\)/)
  // 语音/生图群聊接线复用私聊本体
  assert.match(app,/name==='chat_send_voice'\|\|name==='chat_send_image'/)
  assert.match(app,/synthesizeForAssistant\(target,spoken,timed\)/)
  assert.match(app,/generateConfiguredImage\(description,\{vendors,subscriptions,aggregates:routeState\.aggregates\},timed/)
})

test('群聊参数长文：上限放开到 20000，论坛长帖/长邮件不再被 300 字拦',()=>{
  assert.match(app,/preview\.length>20000/)
  assert.doesNotMatch(app,/preview\.length>300\)throw Error\('群聊工具参数太长/)
  const longPost='帖'.repeat(5000)
  assert.ok(JSON.stringify({content:longPost}).length<20000)
})

test('抖音能力不误标：任意 MCP _web_search 后缀不点亮内置联网',()=>{
  const caps=buildCapabilities({toolNames:['mcp_abcd1234_web_search','mcp_abcd1234_douyin_my_videos'],submittedNames:[]})
  const web=caps.categories.find(c=>c.id==='web')
  assert.equal(web.tools.find(t=>t.name==='web_search').available,false)
  const dy=caps.categories.find(c=>c.id==='douyin')
  assert.equal(dy.tools.find(t=>t.name==='douyin_my_videos').available,true)
})

test('MCP 冷启动超时明示 + Latent 退役不挂载',async()=>{
  clearChatMcpCatalogCache()
  const fetcher=async path=>{
    if(path.startsWith('/api/mcp/bindings'))return Response.json({connectionIds:['id-slow','id-latent']})
    if(path==='/api/mcp')return Response.json({connections:[
      {id:'id-slow',name:'论坛',url:'https://x.example/mcp',enabled:true},
      {id:'id-latent',name:'Latent',url:'https://y.example/mcp',enabled:true,provider:'latent'}]})
    return new Promise(()=>{}) // 目录拉取挂死 -> 超时
  }
  const mount=await loadChatMcpMount(fetcher,'a',undefined,{catalogTimeoutMs:50,toolTimeoutMs:50,context:'group'})
  assert.deepEqual(mount.stats.retiredServices,['Latent'])
  assert.ok(mount.stats.timedOutServices.includes('论坛'))
  const note=formatChatMcpMount(mount.stats)
  assert.match(note,/目录拉取超时/)
  assert.match(note,/已退役/)
  clearChatMcpCatalogCache()
})

test('密钥不进备份：MCP token/headers 剥除，死绑定键不收',()=>{
  const rows=JSON.stringify([{id:'1',name:'论坛',url:'https://x.example',token:'SECRET',headers:{'X-Key':'SECRET2'}},
    {id:'2',name:'Latent',provider:'latent',token:'SECRET3'}])
  const out=dropLatentRows(rows)
  assert.ok(!out.includes('SECRET'))
  assert.equal(JSON.parse(out).length,1)
  const store=new Map([['ai-home.local.mcp',rows],['ai-home.mcpConnections','[{"token":"SECRET4"}]'],
    ['ai-home.chatPool',JSON.stringify({worldIds:['w'],mcpIds:['1']})],
    ['ai-home.bindings',JSON.stringify({a:{modelProfileId:'m',mcpIds:['1'],keyId:''}})]])
  const storage={get length(){return store.size},key:i=>[...store.keys()][i],getItem:k=>store.get(k)??null}
  const backup=collectBackupLocal(storage,'full')
  assert.ok(!JSON.stringify(backup).includes('SECRET'))
  assert.ok(!('ai-home.mcpConnections' in backup))
  assert.ok(!('ai-home.chatPool' in backup),'设置类不进瘦包')
  assert.ok(!('ai-home.bindings' in backup),'模型绑定不进瘦包')
  assert.ok(!('ai-home.local.mcp' in backup),'MCP 不进瘦包')
})

test('语音/生图常驻可达：闲聊轮次也在手边，不被意图词卡',()=>{
  const plan=createChatToolMountPlan(
    [tool('qijian_capabilities'),tool('set_alarm'),tool('chat_send_voice'),tool('chat_send_image'),tool('memory_search')],
    {text:'今天好累啊'})
  const names=plan.schemas(true).map(t=>t.function.name)
  assert.ok(names.includes('chat_send_voice'))
  assert.ok(names.includes('chat_send_image'))
})
