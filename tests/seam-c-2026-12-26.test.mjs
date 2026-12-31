// 接缝 P1 C域（聊天/沙盒 15–24）回归：每条至少一条行为断言，
// 表面接线用源码断言（与既有测试同风格），存量/空形态一并覆盖。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {makeQuote,planFavoriteCards,withQuoteContext} from '../src/chatQuote.mjs'
import {searchChatHistory} from '../src/chatSearch.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {buildSandboxDocument,createSandboxFloodGate,planCommandFlush,sandboxStateKey} from '../src/sandboxCard.mjs'
import {handleWidgetRequest,readWidgetInitialState,widgetStorageKey} from '../src/widgetContext.mjs'
import {readUserFavorites,saveUserFavorite} from '../src/sugarJar.mjs'

const src=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8')
const store=()=>{const rows=new Map();return{rows,getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v),removeItem:k=>rows.delete(k)}}

test('15 群聊照片查看/存相册复用源解析，不裸 fetch 相对路径',()=>{
  const viewer=src('ChatPhotoViewer.tsx'),circle=src('CompanionCircle.tsx'),layout=src('AppLayout.tsx')
  assert.match(viewer,/photo\.localOnly\?localAttachmentUrl\(raw\):assetUrl\(raw\)/)
  assert.match(viewer,/aihome:attachments-warm/,'本地附件就绪后占位换真图')
  assert.match(circle,/sources:\[chatMediaPath\(a\.assetId!\)\],localOnly:true/)
  assert.match(circle,/localHandle\(src,\{method:'GET'\}\)/,'存手机相册读本机原件')
  assert.doesNotMatch(circle,/const response=await fetch\(src\)/)
  assert.doesNotMatch(layout,/\.filter\(Boolean\)\.map\(url=>assetUrl\(url\)\)\)/,'私聊源存原始引用交查看器解析')
})

test('16 群聊无 4000 字输入上限，记事本整条插入不截断',()=>{
  const circle=src('CompanionCircle.tsx')
  assert.doesNotMatch(circle,/maxLength=\{4000\}|\.slice\(0,4000\)|length>4000/)
  assert.match(circle,/insert=\{\(text,inline\)=>\{setGroupDraft\(current=>inline\?current\+text/)
})

test('17 聊天 HTML 卡 qijian.context() 接通，与微件同口径',async()=>{
  const preview=src('ChatHtmlPreview.tsx')
  assert.match(preview,/approved:!!owner/)
  assert.doesNotMatch(preview,/approved:false/)
  const read=async()=>({emotion:null,memories:['摘要'],dream:null})
  assert.deepEqual(
    await handleWidgetRequest({op:'context'},{person:'yan',id:'card',approved:true,read,storage:store()}),
    {emotion:null,memories:['摘要'],dream:null})
  await assert.rejects(
    handleWidgetRequest({op:'context'},{person:'shared-preview',id:'card',approved:false,read,storage:store()}),/未授权/)
})

test('18 realtime 指令游标边界：重载/更新重发最新状态，边界内不重不丢',()=>{
  const commands=[
    {type:'widget_update',key:'message',value:'旧'},
    {type:'widget_update',key:'score',value:'1'},
    {type:'widget_update',key:'message',value:'新'},
  ]
  // 边界内：已发 2 条只补第 3 条
  assert.deepEqual(planCommandFlush(commands,2,false),{send:[commands[2]],sentCount:3})
  assert.deepEqual(planCommandFlush(commands,3,false),{send:[],sentCount:3})
  // 跨边界（generation/contentKey 变）：每键只重发最新一条
  const resent=planCommandFlush(commands,3,true)
  assert.deepEqual(resent.send.map(c=>c.value),['1','新'])
  assert.equal(resent.sentCount,3)
  assert.deepEqual(planCommandFlush([],0,true),{send:[],sentCount:0})
  assert.match(src('SandboxCard.tsx'),/commandBoundaryRef\.current!==boundary/)
})

test('19 群聊 capabilities 只宣称实际挂载，lookup 真挂才标可用',()=>{
  const groupTools=['web_search','web_read','qijian_capabilities','memory_search','study_room','candy_collect','private_album']
  const group=buildCapabilities({toolNames:groupTools,scene:'group',lookupAvailable:false})
  const ids=group.categories.map(row=>row.id)
  for(const absent of ['workflow','worldbook','voice-image','theme-widget','files','sugar','douyin','followup'])
    assert(!ids.includes(absent),'群聊不应宣称 '+absent)
  for(const present of ['web','memory','study','candy','album','cards','explore'])
    assert(ids.includes(present),'群聊应宣称 '+present)
  const explore=group.categories.find(row=>row.id==='explore')
  assert.equal(explore.tools.find(t=>t.name==='qijian_tool_lookup').available,false)
  assert.equal(explore.tools.find(t=>t.name==='qijian_capabilities').available,true)
  assert.doesNotMatch(group.intro,/用 qijian_tool_lookup 按用途查找加载/)
  const withLookup=buildCapabilities({toolNames:groupTools,scene:'group',lookupAvailable:true})
  assert.equal(withLookup.categories.find(r=>r.id==='explore')
    .tools.find(t=>t.name==='qijian_tool_lookup').available,true)
  // 私聊全类别保留，未挂载标 false
  const priv=buildCapabilities({toolNames:['web_search'],scene:'private'})
  assert(priv.categories.some(row=>row.id==='workflow'))
  assert.equal(priv.categories.find(r=>r.id==='workflow').tools[0].available,false)
  const app=src('App.tsx')
  assert.doesNotMatch(app,/群聊调用外部工具需用户确认/)
  assert.match(app,/scene:'group',lookupAvailable:submittedNames\.includes\(TOOL_LOOKUP\)/)
  assert.match(app,/scene:options\.agent\?'autonomous':'private',lookupAvailable:submittedTools\.has\(TOOL_LOOKUP\)/)
})

test('20 卡状态桶同一身份：旧分叉桶兼容读、首次写入折叠迁移',async()=>{
  const storage=store()
  const source='<main>卡</main>'
  const id=sandboxStateKey('yan',source)
  const legacy={person:'shared-preview',id:sandboxStateKey(null,source)}
  // 存量：流式/L3 时代写进 shared-preview 桶的状态
  storage.setItem(widgetStorageKey(legacy.person,legacy.id),
    JSON.stringify({qijianState:{count:3,onlyLegacy:'旧'}}))
  assert.deepEqual(readWidgetInitialState(storage,'yan',id,legacy),{count:3,onlyLegacy:'旧'})
  // 当前桶已有更新值时当前为准，旧桶只垫底
  storage.setItem(widgetStorageKey('yan',id),JSON.stringify({qijianState:{count:5}}))
  assert.deepEqual(readWidgetInitialState(storage,'yan',id,legacy),{count:5,onlyLegacy:'旧'})
  // 首次写入折叠旧桶并删除，之后只剩当前桶一份
  await handleWidgetRequest({op:'set',key:'count',value:6},{person:'yan',id,storage,legacy})
  assert.equal(storage.getItem(widgetStorageKey(legacy.person,legacy.id)),null)
  assert.deepEqual(readWidgetInitialState(storage,'yan',id,legacy),{count:6,onlyLegacy:'旧'})
  // 空形态
  assert.deepEqual(readWidgetInitialState(store(),'yan',id,legacy),{})
  // 表面身份解耦：流式/L3/糖罐都带 assistantId，只关收藏
  assert.match(src('ChatMessageList.tsx'),/canFavorite:!!m\.id&&m\.id!==props\.generatingMessageId,private:isPrivateMemory\(m\)/)
  assert.match(src('CompanionCircle.tsx'),/assistantId:live\.member\.id.*canFavorite:false/)
  assert.match(src('SugarJar.tsx'),/assistantId:card\.anchor\?\.assistantId\|\|selected.*canFavorite:false/)
})

test('21 qijian.state/setState 与 get/set 单一状态源混用互通',async()=>{
  const storage=store(),options={person:'yan',id:'card',storage}
  await handleWidgetRequest({op:'set',key:'note',value:'便签'},options)
  assert.deepEqual(await handleWidgetRequest({op:'get',key:'qijianState'},options),{note:'便签'})
  await handleWidgetRequest({op:'set',key:'qijianState',value:{note:'改后',count:2}},options)
  assert.equal(await handleWidgetRequest({op:'get',key:'note'},options),'改后')
  assert.equal(await handleWidgetRequest({op:'get',key:'count'},options),2)
  // 存量旧桶顶层键兼容读，下一次写入并入快照、整桶只留快照
  const legacyKey=widgetStorageKey('yan','old')
  storage.setItem(legacyKey,JSON.stringify({balance:35}))
  const old={person:'yan',id:'old',storage}
  assert.equal(await handleWidgetRequest({op:'get',key:'balance'},old),35)
  await handleWidgetRequest({op:'set',key:'entries',value:[1]},old)
  assert.deepEqual(JSON.parse(storage.getItem(legacyKey)),{qijianState:{balance:35,entries:[1]}})
  // 桥内 get/set 与 state 同步
  const doc=buildSandboxDocument({prepared:{html:'<main>x</main>',styles:[],scripts:[],links:[]},token:'t',initialState:{a:1}})
  assert.match(doc,/hasOwnProperty\.call\(state,key\)/)
  assert.match(doc,/state\[key\]=value/)
})

test('22 整条收藏正文+代码都存并明示，三入口同口径',()=>{
  const plain='看这个写法\n```ts\nconst n=1\n```\n就这样'
  const plan=planFavoriteCards({plain,authorName:'晏未晞',anchor:{conversationId:'c',messageId:'m'}})
  assert.deepEqual(plan.cards.map(c=>c.kind),['text','code'])
  assert.equal(plan.cards[0].source,plain,'正文整条不丢')
  assert.equal(plan.cards[1].source,'const n=1')
  assert.match(plan.notice,/正文和 1 段代码/)
  // 只有代码没有正文：只存代码不重复
  const codeOnly=planFavoriteCards({plain:'```html\n<main>卡</main>\n```'})
  assert.deepEqual(codeOnly.cards.map(c=>c.kind),['html'])
  // 选中部分只存选中的一句
  const picked=planFavoriteCards({plain,selectedText:'看这个写法'})
  assert.deepEqual(picked.cards.map(c=>[c.kind,c.partial]),[['text',true]])
  // 正文超单卡上限：明示只收藏代码，不静默截断
  const long=planFavoriteCards({plain:'字'.repeat(40001)+'\n```\nx\n```'})
  assert.deepEqual(long.cards.map(c=>c.kind),['code'])
  assert.match(long.notice,/正文太长/)
  assert.deepEqual(planFavoriteCards({plain:'  '}),{cards:[],notice:''})
  for(const file of ['AppLayout.tsx','CompanionCircle.tsx'])
    assert.match(src(file),/planFavoriteCards\(\{plain/)
})

test('23 L3 口径统一：搜索不命中、收藏标 private、引用不跨普通回合',()=>{
  const result=searchChatHistory({
    conversationsByAssistant:{yan:[
      {id:'c1',title:'日常',messages:[
        {id:'m1',role:'user',content:'外套在玄关'},
        {id:'m2',role:'assistant',content:'外套的秘密',privacyLevel:'L3_intimate'},
        {id:'m3',role:'user',content:'好',quote:{text:'外套私密快照',private:true}},
      ]},
      {id:'c2',title:'私密窗',privacyLevel:'L3_intimate',messages:[
        {id:'m4',role:'user',content:'外套私密窗'}]},
    ]},
    favorites:[
      {id:'f1',kind:'text',source:'外套收藏',savedAt:1},
      {id:'f2',kind:'text',source:'外套私密收藏',savedAt:2,private:true},
    ],
    query:'外套',
  })
  assert.deepEqual(result.hits.map(h=>h.messageId||h.favoriteId).sort(),['f1','m1'])
  // 引用：本回合带入，历史重放不带
  const quote=makeQuote({conversationId:'c1',messageId:'m2',authorName:'晏未晞',text:'私密一句',private:true})
  assert.equal(quote.private,true)
  assert.match(withQuoteContext('接着说',quote,{current:true}),/私密一句/)
  assert.equal(withQuoteContext('接着说',quote),'接着说')
  assert.equal(withQuoteContext('接着说',quote,{current:false}),'接着说')
  // 收藏 private 标记落盘往返，气泡与卡同口径
  const storage=store()
  saveUserFavorite(storage,{kind:'text',source:'私密收藏',private:true})
  assert.equal(readUserFavorites(storage)[0].private,true)
  assert.match(src('ChatHtmlPreview.tsx'),/scope\?\.private\?\{private:true\}/)
  assert.match(src('App.tsx'),/userQuote,\{current:true\}/)
})

test('24 沙盒洪泛限流不误杀心跳，height 限频',()=>{
  const gate=createSandboxFloodGate({limit:3,windowMs:10000,heightIntervalMs:100})
  assert.equal(gate.admit('request',0),'accept')
  assert.equal(gate.admit('request',1),'accept')
  assert.equal(gate.admit('request',2),'accept')
  assert.equal(gate.admit('request',3),'drop')
  // 洪泛已满，心跳/ready 仍放行——活跃动画卡不被误判死循环
  assert.equal(gate.admit('heartbeat',4),'accept')
  assert.equal(gate.admit('ready',5),'accept')
  // height 不计洪泛、只限频
  assert.equal(gate.admit('height',1000),'accept')
  assert.equal(gate.admit('height',1050),'height-throttled')
  assert.equal(gate.admit('height',1100),'accept')
  assert.equal(gate.admit('heartbeat',1101),'accept')
  assert.match(src('SandboxCard.tsx'),/createSandboxFloodGate\(\)/)
})

test('23b RichText 代码块收藏同 L3 口径：标 private、canFavorite 守卫',()=>{
  const rich=src('RichText.tsx')
  assert.match(rich,/scope\?\.canFavorite!==false/)
  assert.match(rich,/\.\.\.\(scope\?\.private\?\{private:true\}:\{\}\)/)
  // 全部 saveUserFavorite 表面都带 private 口径（气泡经 planFavoriteCards）
  for(const f of ['RichText.tsx','ChatHtmlPreview.tsx'])assert.match(src(f),/private:true/)
})
